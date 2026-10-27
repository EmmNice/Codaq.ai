import {
  Duration,
  Fn,
  NestedStack,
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

/** Unprivileged user the customer's code runs as in a Console run (any uid works; images need no passwd entry). */
const RUN_USER = "1000:1000";
/** Writable task-storage volumes; everything else in the container is read-only. */
const RUN_VOLUMES = { tmp: "/tmp", app: "/app", home: "/home/codaq" } as const;
import { Egress } from "./egress.js";
import type { ApiRoutes } from "./api-routes.js";

/**
 * us-east-1 AZs beyond the VPC's first two (a, b), on free /22s after the VPC's own subnets.
 * Not us-east-1e (use1-az3): Fargate has no ARM64 (Graviton) capacity there, and every Codaq task
 * is ARM64 (tested 2026-10-26: "Capacity is unavailable" there, tasks start fine in a-d and f).
 * 10.0.24.0/22 stays free for it.
 */
const EXTRA_ISOLATED_SUBNETS = [["c", "10.0.16.0/22"], ["d", "10.0.20.0/22"], ["f", "10.0.28.0/22"]] as const;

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
  /** Where the customer API's routes live (PlatformApi.routes). */
  routes: ApiRoutes;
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
    // Untrusted tasks launch across every us-east-1 Availability Zone with ARM64 Fargate (five of six) (Fargate's requirement for
    // sustained launch-rate increases, and capacity during launch bursts). The VPC's own subnets
    // cover the first two AZs; the other three isolated subnets are added in a nested stack with
    // fixed CIDRs (raising maxAzs would renumber and replace the existing subnets). They share the
    // first isolated subnet's route table, so they get the same S3/DynamoDB gateway routes and no
    // internet route.
    const base = vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED });
    const extra = new NestedStack(this, "ExtraAzs");
    const routeTableId = base.subnets[0]!.routeTable.routeTableId;
    const extraSubnets = EXTRA_ISOLATED_SUBNETS.map(([az, cidr]) => {
      const sn = new ec2.CfnSubnet(extra, `Isolated-${az}`, { vpcId: vpc.vpcId, availabilityZone: `${Stack.of(this).region}${az}`, cidrBlock: cidr, mapPublicIpOnLaunch: false, tags: [{ key: "Name", value: resourceName(config, `runner-isolated-${az}`) }, { key: "aws-cdk:subnet-name", value: "isolated" }] });
      new ec2.CfnSubnetRouteTableAssociation(extra, `Isolated-${az}-Rt`, { subnetId: sn.attrSubnetId, routeTableId });
      return sn.attrSubnetId;
    });
    this.isolatedSubnets = [...base.subnetIds, ...extraSubnets];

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
    const egress = (this.egress = config.egressLockdown
      ? new Egress(this, "Egress", {
          config,
          vpc,
          cluster,
          logGroup,
          projectsBucketArn: props.projectsBucket.bucketArn,
          // "https://<id>.execute-api.<region>.amazonaws.com" → host (the app-database token broker).
          extraAllowedHosts: [Fn.select(2, Fn.split("/", props.httpApi.apiEndpoint))],
        })
      : null);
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
        for (const name of Object.keys(RUN_VOLUMES)) def.addVolume({ name });
        const mounts = Object.entries(RUN_VOLUMES).map(([sourceVolume, containerPath]) => ({ sourceVolume, containerPath, readOnly: false }));
        // The customer's code runs as an unprivileged user on a read-only root filesystem; only
        // /tmp, /app (the project) and its home directory are writable. Installs go to the user
        // (pip falls back to ~/.local, npm/go caches live in $HOME). Verified on Fargate for npm,
        // pip and go module installs (docs/security/README.md).
        const app = def.addContainer("app", {
          containerName: "app",
          image: ecs.ContainerImage.fromRegistry(runnerImage(IMAGES[language])),
          portMappings: [{ containerPort: 8080 }],
          logging: ecs.LogDrivers.awsLogs({ streamPrefix: language, logGroup }),
          linuxParameters: new ecs.LinuxParameters(this, `Linux-${language}`, { initProcessEnabled: true }),
          stopTimeout: Duration.seconds(10),
          user: RUN_USER,
          readonlyRootFilesystem: true,
          environment: {
            PYTHONUNBUFFERED: "1",
            PIP_DISABLE_PIP_VERSION_CHECK: "1",
            NPM_CONFIG_UPDATE_NOTIFIER: "false",
            HOME: RUN_VOLUMES.home,
            PYTHONUSERBASE: `${RUN_VOLUMES.home}/.local`,
            GOPATH: `${RUN_VOLUMES.home}/go`,
            GOCACHE: "/tmp/go-build",
            GOFLAGS: "-modcacherw",
            PATH: `${RUN_VOLUMES.home}/.local/bin:${RUN_VOLUMES.home}/go/bin:/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
          },
        });
        app.addMountPoints(...mounts);
        // Fresh task-storage volumes are root-owned 0755: a one-shot init container (also read-only,
        // no capabilities) opens them up for the unprivileged user before the app starts.
        const init = def.addContainer("init", {
          containerName: "init",
          image: ecs.ContainerImage.fromRegistry(runnerImage(IMAGES[language])),
          essential: false,
          user: "0:0",
          readonlyRootFilesystem: true,
          command: ["sh", "-c", `chmod 1777 ${Object.values(RUN_VOLUMES).join(" ")}`],
          logging: ecs.LogDrivers.awsLogs({ streamPrefix: `${language}-init`, logGroup }),
        });
        init.addMountPoints(...mounts);
        app.addContainerDependencies({ container: init, condition: ecs.ContainerDependencyCondition.SUCCESS });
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

    const integration = props.routes.lambda("RunnerInt", apiFn);
    const route = (path: string, method: apigw.HttpMethod) => props.routes.route(path, method, integration);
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
      for (const i of [0, 1]) {
        cfn.addPropertyOverride(`ContainerDefinitions.${i}.LinuxParameters.Capabilities`, { Drop: ["ALL"] });
        cfn.addPropertyOverride(`ContainerDefinitions.${i}.Privileged`, false);
      }
      // CDK always creates a task role; remove it so user code has no AWS identity at all
      // (no credentials endpoint is exposed inside the container).
      cfn.addPropertyDeletionOverride("TaskRoleArn");
      def.taskRole.node.tryRemoveChild("DefaultPolicy");
    }
  }
}
