import * as path from "node:path";
import {
  Duration,
  RemovalPolicy,
  Size,
  Stack,
  aws_ec2 as ec2,
  aws_ecs as ecs,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  type aws_dynamodb as dynamodb,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { ALL_CAPABILITIES, REPO_ROOT, RETENTION, resourceName, ServiceFunction, STRIP_SETUID } from "../shared.js";
import type { Egress } from "./egress.js";

export interface AgentWorkspaceProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  projectsBucket: s3.IBucket;
  vpc: ec2.Vpc;
  cluster: ecs.Cluster;
  /** Egress control shared with the code runner (null when lockdown is off). */
  egress: Egress | null;
  /** Isolated subnets for workspaces under lockdown. */
  isolatedSubnets: string[];
}

const DAEMON_KEY = "_codaq/daemon.mjs";

/**
 * The coding agent's execution environment.
 *
 *  - Agent workspace: a fresh Fargate container (node:22-slim, 1 vCPU / 2 GB) that runs the
 *    sandbox daemon and executes the agent's commands. Same isolation as the code runner:
 *    no task IAM role, all Linux capabilities dropped, own VPC, reachable only from the relay.
 *  - Relay Lambda (in the VPC): the only thing that can reach a workspace's daemon (port 7070).
 *    The worker invokes it; it forwards to a private workspace IP and nothing else.
 *  - Browser-check Lambda (x86_64): renders a web app in headless Chromium and reports real
 *    runtime/console/network errors. Needs no VPC.
 */
export class AgentWorkspace extends Construct {
  readonly workerEnvironment: Record<string, string>;
  private readonly agentExecRole: iam.Role;
  readonly taskDefinitionArn: string;
  readonly relay: lambda.Function;
  readonly browserCheck: lambda.Function;
  private readonly cluster: ecs.Cluster;

  constructor(scope: Construct, id: string, props: AgentWorkspaceProps) {
    super(scope, id);
    const { config, vpc, cluster, egress } = props;
    this.cluster = cluster;

    // The daemon (a single zero-dependency file) is stored in the projects bucket; the worker
    // hands each workspace a short-lived presigned URL to download it (the container has no creds).
    new s3deploy.BucketDeployment(this, "Daemon", {
      sources: [s3deploy.Source.asset(path.join(REPO_ROOT, "services/sandbox"))],
      destinationBucket: props.projectsBucket,
      destinationKeyPrefix: "_codaq",
      prune: false,
      retainOnDelete: false,
      extract: true,
    });

    const workspaceSg = new ec2.SecurityGroup(this, "WorkspaceSg", { vpc, description: "Codaq agent workspaces", allowAllOutbound: true });
    const relaySg = new ec2.SecurityGroup(this, "RelaySg", { vpc, description: "Codaq agent relay", allowAllOutbound: true });
    workspaceSg.addIngressRule(relaySg, ec2.Port.tcp(7070), "Agent relay only");
    // Under lockdown, workspaces run on the shared egress SG in an isolated subnet; the relay still reaches them.
    if (egress) egress.taskSg.addIngressRule(relaySg, ec2.Port.tcp(7070), "agent relay");

    const logGroup = new logs.LogGroup(this, "Logs", { logGroupName: `/codaq/${config.stage}/agent`, retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY });

    const task = new ecs.FargateTaskDefinition(this, "Task", {
      family: resourceName(config, "agent"),
      cpu: 1024,
      memoryLimitMiB: 2048,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    this.agentExecRole = task.obtainExecutionRole() as iam.Role;
    task.addContainer("workspace", {
      containerName: "workspace",
      image: ecs.ContainerImage.fromRegistry(egress ? egress.image("public.ecr.aws/docker/library/node:22-slim") : "public.ecr.aws/docker/library/node:22-slim"),
      // Download the daemon from the presigned URL the worker passes, then run it. node 22 has fetch.
      // Strip setuid bits first (the daemon drops agent commands to an unprivileged user).
      command: [
        "sh",
        "-c",
        `${STRIP_SETUID}; ` +
        'mkdir -p /workspace && node -e "fetch(process.env.CODAQ_DAEMON_URL).then(r=>{if(!r.ok)throw new Error(r.status);return r.arrayBuffer()}).then(b=>require(\'fs\').writeFileSync(\'/daemon.mjs\',Buffer.from(b)))" && exec node /daemon.mjs',
      ],
      portMappings: [{ containerPort: 7070 }],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "agent", logGroup }),
      linuxParameters: new ecs.LinuxParameters(this, "Linux", { initProcessEnabled: true }),
      stopTimeout: Duration.seconds(10),
      // SANDBOX_UID: every agent command runs as this unprivileged user (services/sandbox/daemon.mjs).
      environment: { WORKSPACE_DIR: "/workspace", DAEMON_PORT: "7070", IDLE_EXIT_SEC: "600", MAX_LIFETIME_SEC: "1500", SANDBOX_UID: "1000" },
    });
    this.taskDefinitionArn = task.taskDefinitionArn;
    if (egress) egress.grantPullThrough(this.agentExecRole);

    // No task identity. Every capability is dropped except the three the daemon (root) needs to
    // run agent commands as an unprivileged user and stop them: SETUID/SETGID to switch to it,
    // KILL to signal its processes. Those processes start with no capabilities at all, and no
    // setuid binary is left to regain them. Verified on Fargate (docs/security/README.md).
    const cfn = task.node.defaultChild as ecs.CfnTaskDefinition;
    cfn.addPropertyOverride("ContainerDefinitions.0.LinuxParameters.Capabilities", { Drop: ALL_CAPABILITIES.filter((c) => c !== "SETUID" && c !== "SETGID" && c !== "KILL") });
    cfn.addPropertyOverride("ContainerDefinitions.0.Privileged", false);
    cfn.addPropertyDeletionOverride("TaskRoleArn");
    task.taskRole.node.tryRemoveChild("DefaultPolicy");

    // Relay: in the VPC, forwards one call to a workspace daemon. No table or other access.
    this.relay = new nodejs.NodejsFunction(this, "Relay", {
      functionName: resourceName(config, "agent-relay"),
      entry: path.join(REPO_ROOT, "services/api/src/agent/relay.ts"),
      handler: "main",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(330),
      memorySize: 256,
      logGroup: new logs.LogGroup(this, "RelayLogs", { logGroupName: `/aws/lambda/${resourceName(config, "agent-relay")}`, retention: RETENTION[config.logRetentionDays], removalPolicy: RemovalPolicy.DESTROY }),
      bundling: { format: nodejs.OutputFormat.ESM, target: "node22", minify: true, mainFields: ["module", "main"], banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
      vpc,
      vpcSubnets: { subnets: vpc.publicSubnets },
      securityGroups: [relaySg],
      allowPublicSubnet: true,
    });

    // Browser check: headless Chromium (x86_64; the npm chromium binary is x64 only).
    this.browserCheck = new nodejs.NodejsFunction(this, "BrowserCheck", {
      functionName: resourceName(config, "browser-check"),
      entry: path.join(REPO_ROOT, "services/api/src/agent/browser-check.ts"),
      handler: "main",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.X86_64,
      timeout: Duration.seconds(60),
      memorySize: 2048,
      ephemeralStorageSize: Size.mebibytes(1024),
      logGroup: new logs.LogGroup(this, "BrowserLogs", { logGroupName: `/aws/lambda/${resourceName(config, "browser-check")}`, retention: RETENTION[config.logRetentionDays], removalPolicy: RemovalPolicy.DESTROY }),
      bundling: {
        format: nodejs.OutputFormat.ESM,
        target: "node22",
        minify: true,
        // Chromium + puppeteer-core resolve a binary by relative path, so they can't be esbuild-bundled.
        nodeModules: ["@sparticuz/chromium", "puppeteer-core"],
        mainFields: ["module", "main"],
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
    });

    this.workerEnvironment = {
      AGENT_TASK_DEFINITIONS: Stack.of(this).toJsonString({ node: task.taskDefinitionArn, python: task.taskDefinitionArn, go: task.taskDefinitionArn }),
      AGENT_SECURITY_GROUP: (egress ? egress.taskSg : workspaceSg).securityGroupId,
      AGENT_RELAY_FUNCTION: this.relay.functionName,
      BROWSER_CHECK_FUNCTION: this.browserCheck.functionName,
      AGENT_DAEMON_KEY: DAEMON_KEY,
      RUNNER_CLUSTER: cluster.clusterName,
      RUNNER_SUBNETS: (egress ? props.isolatedSubnets : vpc.publicSubnets.map((s) => s.subnetId)).join(","),
      RUNNER_ASSIGN_PUBLIC_IP: egress ? "DISABLED" : "ENABLED",
      RUNNER_EGRESS_PROXY: egress ? egress.proxyUrl : "",
      RUNNER_EGRESS_NO_PROXY: egress ? egress.noProxy : "",
    };
  }

  /** Lets a function stop orphaned workspaces (worker failure handler, sweeper). */
  grantStopWorkspaces(fn: ServiceFunction) {
    fn.addEnvironment("RUNNER_CLUSTER", this.cluster.clusterName);
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:StopTask"], resources: ["*"], conditions: { ArnEquals: { "ecs:cluster": this.cluster.clusterArn } } }));
  }

  /** Grants the worker everything it needs to start workspaces and invoke the helper Lambdas. */
  grantWorker(worker: ServiceFunction) {
    worker.addEnvironments(this.workerEnvironment);
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:RunTask"], resources: [this.taskDefinitionArn.replace(/:\d+$/, ":*")] }));
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:DescribeTasks", "ecs:StopTask"], resources: ["*"], conditions: { ArnEquals: { "ecs:cluster": this.cluster.clusterArn } } }));
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecs:TagResource"], resources: ["*"], conditions: { StringEquals: { "ecs:CreateAction": "RunTask" } } }));
    worker.addToRolePolicy(new iam.PolicyStatement({ actions: ["iam:PassRole"], resources: [this.agentExecRole.roleArn] }));
    this.relay.grantInvoke(worker);
    this.browserCheck.grantInvoke(worker);
  }
}
