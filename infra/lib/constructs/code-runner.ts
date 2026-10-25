import {
  Duration,
  RemovalPolicy,
  Stack,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_ec2 as ec2,
  aws_ecs as ecs,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  type aws_apigatewayv2_authorizers as authorizers,
  type aws_dynamodb as dynamodb,
  type aws_kms as kms,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName, ServiceFunction } from "../shared.js";
import { Egress } from "./egress.js";

/** Base images from the AWS-hosted mirror of Docker Official Images (no Docker Hub rate limits). */
const IMAGES = {
  python: "public.ecr.aws/docker/library/python:3.12-slim",
  node: "public.ecr.aws/docker/library/node:22-slim",
  go: "public.ecr.aws/docker/library/golang:1.23",
} as const;

export interface CodeRunnerProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  projectsBucket: s3.IBucket;
  userSecretsKey: kms.IKey;
  httpApi: apigw.HttpApi;
  authorizer: authorizers.HttpUserPoolAuthorizer;
}

/**
 * Server-side code execution.
 *
 *   Isolation: own VPC (no route to Codaq resources), no task IAM role, all Linux
 *   capabilities dropped, containers can't reach each other — only the preview proxy can
 *   reach them, on port 8080. Each run is a fresh Fargate microVM that's destroyed after.
 *   Cost: no NAT gateway or load balancer; containers use a public IP for outbound package
 *   installs (inbound is blocked by the security group). Fixed cost ≈ $0.
 */
export class CodeRunner extends Construct {
  readonly proxyUrl: string;
  /** Exposed so the Admin API can stop runs and read their logs. */
  readonly cluster: ecs.Cluster;
  readonly logGroup: logs.LogGroup;
  /** Exposed so the agent workspace can reuse the same isolated VPC. */
  readonly vpc: ec2.Vpc;
  /** Isolated (no-internet) subnets for untrusted tasks under egress lockdown. */
  readonly isolatedSubnets: string[];
  /** Egress control (proxy + endpoints), or null when lockdown is off. Reused by the agent workspace. */
  readonly egress: Egress | null;
  /** For alarms. */
  readonly functions: { api: ServiceFunction; reaper: ServiceFunction; proxy: ServiceFunction };

  constructor(scope: Construct, id: string, props: CodeRunnerProps) {
    super(scope, id);
    const { config, table } = props;

    const vpc = (this.vpc = new ec2.Vpc(this, "Vpc", {
      vpcName: resourceName(config, "runner"),
      maxAzs: 2,
      natGateways: 0,
      // "public": the egress proxy (trusted) and, until lockdown, the untrusted tasks.
      // "isolated": no internet route at all — where untrusted tasks run once lockdown is on; the
      // only way out is the egress proxy, and AWS is reached via the interface/gateway endpoints.
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 22 },
        { name: "isolated", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 22 },
      ],
      gatewayEndpoints: {
        dynamodb: { service: ec2.GatewayVpcEndpointAwsService.DYNAMODB },
        // Lets isolated tasks reach S3 (daemon/project downloads, ECR image layers) without internet.
        s3: { service: ec2.GatewayVpcEndpointAwsService.S3 },
      },
    }));
    this.isolatedSubnets = vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds;
    // The gateway endpoints only reach Codaq's own buckets and tables (plus the AWS-owned bucket
    // ECR serves image layers from). Without this, code in the isolated subnets could use
    // credentials it brought along to copy data to someone else's bucket, around the egress proxy.
    const ownAccount = { StringEquals: { "aws:ResourceAccount": Stack.of(this).account } };
    const s3Endpoint = vpc.node.findChild("s3") as ec2.GatewayVpcEndpoint;
    s3Endpoint.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["s3:*"], resources: ["*"], conditions: ownAccount }));
    s3Endpoint.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["s3:GetObject"], resources: [`arn:aws:s3:::prod-${Stack.of(this).region}-starport-layer-bucket/*`] }));
    const ddbEndpoint = vpc.node.findChild("dynamodb") as ec2.GatewayVpcEndpoint;
    ddbEndpoint.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["dynamodb:*"], resources: ["*"], conditions: ownAccount }));

    // Flow logs: a record of everything untrusted code (agent workspaces and Console runs) connects
    // to. The audit found none; they're the detection layer under the egress controls still to come.
    const flowLogs = new s3.Bucket(this, "FlowLogs", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !config.retainData,
      lifecycleRules: [{ expiration: Duration.days(config.retainData ? 90 : 30), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });
    vpc.addFlowLog("FlowLogsS3", { destination: ec2.FlowLogDestination.toS3(flowLogs), trafficType: ec2.FlowLogTrafficType.ALL });

    const proxySg = new ec2.SecurityGroup(this, "ProxySg", { vpc, description: "Codaq run preview proxy", allowAllOutbound: true });
    const taskSg = new ec2.SecurityGroup(this, "TaskSg", { vpc, description: "Codaq user containers", allowAllOutbound: true });
    taskSg.addIngressRule(proxySg, ec2.Port.tcp(8080), "Preview proxy only");

    const cluster = (this.cluster = new ecs.Cluster(this, "Cluster", { clusterName: resourceName(config, "runner"), vpc, containerInsightsV2: ecs.ContainerInsights.DISABLED }));
    const logGroup = (this.logGroup = new logs.LogGroup(this, "Logs", {
      logGroupName: `/codaq/${config.stage}/runner`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    }));

    // Egress lockdown (C1): when on, untrusted tasks run in isolated subnets and reach the outside
    // world only through the allowlisting proxy. Off → tasks keep their public-subnet behaviour.
    const egress = (this.egress = config.egressLockdown ? new Egress(this, "Egress", { config, vpc, cluster, logGroup }) : null);
    if (egress) egress.taskSg.addIngressRule(proxySg, ec2.Port.tcp(8080), "preview proxy");
    const runnerImage = (ref: string) => (egress ? egress.image(ref) : ref);

    const taskDefinitions = Object.fromEntries(
      (Object.keys(IMAGES) as (keyof typeof IMAGES)[]).map((language) => {
        const def = new ecs.FargateTaskDefinition(this, `Task-${language}`, {
          family: resourceName(config, `run-${language}`),
          cpu: 256,
          memoryLimitMiB: 512,
          runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
          // No taskRole: user code gets no AWS credentials at all.
        });
        def.addContainer("app", {
          containerName: "app",
          image: ecs.ContainerImage.fromRegistry(runnerImage(IMAGES[language])),
          portMappings: [{ containerPort: 8080 }],
          logging: ecs.LogDrivers.awsLogs({ streamPrefix: language, logGroup }),
          linuxParameters: new ecs.LinuxParameters(this, `Linux-${language}`, { initProcessEnabled: true }),
          stopTimeout: Duration.seconds(10),
          // Untrusted code runs as an unprivileged user (uid 1000), not root: everything it writes
          // (the app, dependencies, caches) lives under /tmp, which that user owns.
          user: "1000:1000",
          environment: {
            PYTHONUNBUFFERED: "1",
            PIP_DISABLE_PIP_VERSION_CHECK: "1",
            NPM_CONFIG_UPDATE_NOTIFIER: "false",
            HOME: "/tmp/home",
            PIP_USER: "1",
            PYTHONUSERBASE: "/tmp/home/.local",
            npm_config_cache: "/tmp/home/.npm",
            GOPATH: "/tmp/go",
            GOCACHE: "/tmp/go-cache",
            GOFLAGS: "-modcacherw",
            PATH: "/tmp/home/.local/bin:/usr/local/go/bin:/tmp/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          },
        });
        return [language, def] as const;
      }),
    );

    // ── API handler (start / status / stop) ─────────────────────────────────
    const apiFn = new ServiceFunction(this, "RunnerApi", {
      config,
      table,
      entry: "runner/handler.ts",
      handler: "main",
      timeout: Duration.seconds(29),
      memorySize: 1024,
    });
    // ── Reaper (idle / time-limit shutdowns) ────────────────────────────────
    const reaper = new ServiceFunction(this, "RunnerReaper", { config, table, entry: "runner/reaper.ts", handler: "main", timeout: Duration.minutes(2) });
    // ── Preview proxy (in the VPC so it can reach containers) ───────────────
    const proxy = new ServiceFunction(this, "RunnerProxy", { config, table, entry: "runner/proxy.ts", handler: "main", timeout: Duration.seconds(30), memorySize: 512 });
    const cfnProxy = proxy.node.defaultChild as lambda.CfnFunction;
    cfnProxy.vpcConfig = { subnetIds: vpc.publicSubnets.map((s) => s.subnetId), securityGroupIds: [proxySg.securityGroupId] };
    proxy.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces", "ec2:DeleteNetworkInterface", "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"],
        resources: ["*"],
      }),
    );
    this.functions = { api: apiFn, reaper, proxy };
    const proxyUrl = proxy.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });
    this.proxyUrl = proxyUrl.url.replace(/\/$/, "");

    const runnerEnv = {
      RUNNER_CLUSTER: cluster.clusterName,
      RUNNER_TASK_DEFINITIONS: Stack.of(this).toJsonString(Object.fromEntries(Object.entries(taskDefinitions).map(([k, d]) => [k, d.taskDefinitionArn]))),
      // Under lockdown, runs go in the isolated subnets with the restricted SG and no public IP.
      RUNNER_SUBNETS: (egress ? this.isolatedSubnets : vpc.publicSubnets.map((s) => s.subnetId)).join(","),
      RUNNER_SECURITY_GROUP: (egress ? egress.taskSg : taskSg).securityGroupId,
      RUNNER_ASSIGN_PUBLIC_IP: egress ? "DISABLED" : "ENABLED",
      RUNNER_EGRESS_PROXY: egress ? egress.proxyUrl : "",
      RUNNER_EGRESS_NO_PROXY: egress ? egress.noProxy : "",
      RUNNER_LOG_GROUP: logGroup.logGroupName,
      RUNNER_PROXY_URL: this.proxyUrl,
      BUCKET_NAME: props.projectsBucket.bucketName,
      SECRETS_KEY_ID: props.userSecretsKey.keyArn,
    };
    // Isolated tasks pull base images through the ECR pull-through cache, so grant the execution roles.
    if (egress) for (const def of Object.values(taskDefinitions)) egress.grantPullThrough(def.obtainExecutionRole());
    for (const f of [apiFn, reaper]) f.addEnvironments(runnerEnv);
    // The proxy only needs the table (already set). Giving it its own URL would be circular.

    const taskArns = Object.values(taskDefinitions).map((d) => d.taskDefinitionArn);
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:RunTask"], resources: taskArns.map((a) => a.replace(/:\d+$/, ":*")) }));
    for (const f of [apiFn, reaper]) {
      f.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ecs:DescribeTasks", "ecs:StopTask"],
          resources: ["*"],
          conditions: { ArnEquals: { "ecs:cluster": cluster.clusterArn } },
        }),
      );
    }
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:TagResource"], resources: ["*"], conditions: { StringEquals: { "ecs:CreateAction": "RunTask" } } }));
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["iam:PassRole"], resources: Object.values(taskDefinitions).map((d) => d.obtainExecutionRole().roleArn) }));
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["logs:GetLogEvents"], resources: [`${logGroup.logGroupArn}:*`] }));
    props.projectsBucket.grantReadWrite(apiFn, "runs/*");
    props.projectsBucket.grantRead(apiFn);
    props.userSecretsKey.grantDecrypt(apiFn);

    const integration = new integrations.HttpLambdaIntegration("RunnerInt", apiFn);
    const route = (path: string, method: apigw.HttpMethod) => props.httpApi.addRoutes({ path, methods: [method], integration, authorizer: props.authorizer });
    route("/projects/{projectId}/runs", apigw.HttpMethod.GET);
    route("/projects/{projectId}/runs", apigw.HttpMethod.POST);
    route("/projects/{projectId}/runs/{runId}", apigw.HttpMethod.GET);
    route("/projects/{projectId}/runs/{runId}/stop", apigw.HttpMethod.POST);

    new events.Rule(this, "ReaperSchedule", {
      schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(reaper, { retryAttempts: 0 })],
    });

    // Drop every Linux capability from user containers (the escape hatch CDK doesn't expose).
    for (const def of Object.values(taskDefinitions)) {
      const cfn = def.node.defaultChild as ecs.CfnTaskDefinition;
      cfn.addPropertyOverride("ContainerDefinitions.0.LinuxParameters.Capabilities", { Drop: ["ALL"] });
      cfn.addPropertyOverride("ContainerDefinitions.0.Privileged", false);
      // CDK always creates a task role; remove it so user code has no AWS identity at all
      // (no credentials endpoint is exposed inside the container).
      cfn.addPropertyDeletionOverride("TaskRoleArn");
      def.taskRole.node.tryRemoveChild("DefaultPolicy");
    }
  }
}
