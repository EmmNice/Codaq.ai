import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  Duration,
  Fn,
  aws_ec2 as ec2,
  aws_ecr as ecr,
  aws_ecs as ecs,
  aws_iam as iam,
  aws_logs as logs,
  aws_servicediscovery as sd,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { AwsManagedPrefixList, REPO_ROOT, resourceName } from "../shared.js";

export interface EgressProps {
  config: StageConfig;
  vpc: ec2.Vpc;
  cluster: ecs.Cluster;
  logGroup: logs.LogGroup;
  /** Codaq's own hosts untrusted code may call through the proxy (the app-database token broker on the HTTP API). */
  extraAllowedHosts?: string[];
  /** The only S3 bucket untrusted tasks may read through the gateway endpoint (daemon + project downloads). */
  projectsBucketArn: string;
}

/**
 * Infrastructure-enforced egress control for untrusted code (C1).
 *
 * Untrusted agent workspaces and Console runs move to isolated subnets with no internet route.
 * Their only way out is this allowlisting forward proxy; AWS is reached through VPC endpoints.
 * So a container can't exfiltrate to the open internet, reach cloud metadata, or touch internal
 * infrastructure even if it ignores the proxy env vars, because there is no route.
 *
 *   taskSg   attach to untrusted tasks: egress only to the proxy, the endpoints, S3 and VPC DNS
 *   proxyUrl HTTP(S)_PROXY value for those tasks
 *   image()  rewrites a public.ecr.aws image to the pull-through cache (reachable without internet)
 */
/** Aurora DSQL connection endpoint services (see services/api/src/lib/app-db.ts). */
export const DSQL_CONNECTION_SERVICES = ["dsql-fnh4"];

export class Egress extends Construct {
  readonly taskSg: ec2.SecurityGroup;
  readonly proxyUrl: string;
  readonly noProxy: string;
  private readonly account: string;
  private readonly region: string;
  /** Pull-through cache rules are per account+region, so each stage needs its own prefix (dev keeps the original). */
  private readonly cachePrefix: string;

  constructor(scope: Construct, id: string, props: EgressProps) {
    super(scope, id);
    const { config, vpc, cluster } = props;
    const stack = this.node.root;
    this.account = cluster.env.account;
    this.region = cluster.env.region;
    this.cachePrefix = config.stage === "dev" ? "ecr-public" : `ecr-public-${config.stage}`;

    // ── Security groups ─────────────────────────────────────────────────────
    const proxySg = new ec2.SecurityGroup(this, "ProxySg", { vpc, description: "Codaq egress proxy", allowAllOutbound: true });
    const endpointSg = new ec2.SecurityGroup(this, "EndpointSg", { vpc, description: "Codaq VPC endpoints", allowAllOutbound: false });
    // Untrusted tasks: no default egress. Only the proxy, the endpoints, S3, and VPC DNS.
    const taskSg = (this.taskSg = new ec2.SecurityGroup(this, "TaskSg", { vpc, description: "Codaq untrusted tasks (locked egress)", allowAllOutbound: false }));
    taskSg.addEgressRule(proxySg, ec2.Port.tcp(3128), "egress proxy only");
    taskSg.addEgressRule(endpointSg, ec2.Port.tcp(443), "ECR/logs interface endpoints");
    const s3PrefixList = new AwsManagedPrefixList(this, "S3PrefixList", `com.amazonaws.${this.region}.s3`).prefixListId;
    taskSg.addEgressRule(ec2.Peer.prefixList(s3PrefixList), ec2.Port.tcp(443), "S3 gateway endpoint");
    taskSg.addEgressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.udp(53), "VPC DNS");
    taskSg.addEgressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.tcp(53), "VPC DNS");
    proxySg.addIngressRule(taskSg, ec2.Port.tcp(3128), "untrusted tasks");
    endpointSg.addIngressRule(taskSg, ec2.Port.tcp(443), "untrusted tasks");

    // ── VPC endpoints (so isolated tasks can pull images, log, and reach S3) ──
    // One AZ keeps the hourly cost to ~$22/mo for the three interface endpoints.
    const oneAz = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED, availabilityZones: [vpc.availabilityZones[0]!] };
    for (const [id, svc] of [
      ["EcrApi", ec2.InterfaceVpcEndpointAwsService.ECR],
      ["EcrDkr", ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER],
      ["Logs", ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS],
    ] as const) {
      const ep = vpc.addInterfaceEndpoint(id, { service: svc, subnets: oneAz, securityGroups: [endpointSg], privateDnsEnabled: true });
      // Only identities of THIS account (the task execution roles pulling images / shipping logs).
      // Without it, code in a task could use an attacker's own AWS keys through the endpoint (e.g.
      // PutLogEvents or an image push to the attacker's account) to move data out.
      ep.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["*"], resources: ["*"], conditions: { StringEquals: { "aws:PrincipalAccount": this.account } } }));
    }

    // ── Gateway endpoint policies (S3, DynamoDB) ─────────────────────────────
    // Same reason: by default a gateway endpoint lets anyone's credentials reach any bucket/table.
    //  - S3: Codaq's projects bucket (presigned daemon/project downloads, signed by Codaq roles)
    //    and the regional ECR layer bucket (image layers for Fargate pulls). Nothing else.
    //  - DynamoDB: this account only (the preview proxy Lambda in this VPC reads run records).
    const s3Endpoint = vpc.node.tryFindChild("s3") as ec2.GatewayVpcEndpoint | undefined;
    if (s3Endpoint) {
      s3Endpoint.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["s3:GetObject"], resources: [`${props.projectsBucketArn}/*`], conditions: { StringEquals: { "aws:PrincipalAccount": this.account } } }));
      s3Endpoint.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["s3:GetObject"], resources: [`arn:aws:s3:::prod-${this.region}-starport-layer-bucket/*`] }));
    }
    const ddbEndpoint = vpc.node.tryFindChild("dynamodb") as ec2.GatewayVpcEndpoint | undefined;
    ddbEndpoint?.addToPolicy(new iam.PolicyStatement({ principals: [new iam.AnyPrincipal()], actions: ["dynamodb:*"], resources: ["*"], conditions: { StringEquals: { "aws:PrincipalAccount": this.account } } }));

    // ── App databases (capability "appDatabases") ─────────────────────────────
    // Aurora DSQL clusters are reached over PrivateLink: the cluster connection endpoint
    // (*.<service-id>.<region>.on.aws, Postgres on 5432) resolves privately inside the VPC, so
    // untrusted code can talk to its own database without any internet route. The service id is
    // per cluster family; provisioning checks the cluster's id is one of these.
    if (config.capabilities?.appDatabases) {
      for (const svc of DSQL_CONNECTION_SERVICES) {
        vpc.addInterfaceEndpoint(`Dsql-${svc}`, {
          service: new ec2.InterfaceVpcEndpointService(`com.amazonaws.${this.region}.${svc}`, 5432),
          subnets: oneAz,
          securityGroups: [endpointSg],
          privateDnsEnabled: true,
        });
      }
      taskSg.addEgressRule(endpointSg, ec2.Port.tcp(5432), "app databases (Aurora DSQL over PrivateLink)");
      endpointSg.addIngressRule(taskSg, ec2.Port.tcp(5432), "untrusted tasks to their app database");
    }

    // ── ECR pull-through cache of public.ecr.aws ──────────────────────────────
    // Isolated tasks can't reach public.ecr.aws, so base images are pulled through a cache in the
    // account's private ECR (served by the ECR endpoints). First pull of each image fills the cache.
    new ecr.CfnPullThroughCacheRule(this, "PublicEcr", { ecrRepositoryPrefix: this.cachePrefix, upstreamRegistryUrl: "public.ecr.aws" });

    // ── Egress proxy service (public subnet, the only internet path) ──────────
    const namespace = new sd.PrivateDnsNamespace(this, "Ns", { name: `codaq-${config.stage}.internal`, vpc });
    const proxySource = readFileSync(path.join(REPO_ROOT, "services/egress-proxy/proxy.mjs"), "utf8");
    const proxyB64 = Buffer.from(proxySource).toString("base64");
    const taskDef = new ecs.FargateTaskDefinition(this, "ProxyTask", {
      family: resourceName(config, "egress-proxy"),
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    taskDef.addContainer("proxy", {
      containerName: "proxy",
      image: ecs.ContainerImage.fromRegistry("public.ecr.aws/docker/library/node:22-slim"),
      // The source is embedded (base64, no shell-special chars) so no image build or S3 fetch is needed.
      command: ["sh", "-c", `echo ${proxyB64} | base64 -d > /proxy.mjs && exec node /proxy.mjs`],
      environment: { PROXY_PORT: "3128", ...(props.extraAllowedHosts?.length ? { EXTRA_ALLOWED_HOSTS: Fn.join(",", props.extraAllowedHosts) } : {}) },
      portMappings: [{ containerPort: 3128 }],
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "egress-proxy", logGroup: props.logGroup }),
      healthCheck: { command: ["CMD-SHELL", "node -e \"require('http').get('http://127.0.0.1:3128/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))\""], interval: Duration.seconds(30), timeout: Duration.seconds(5), retries: 3, startPeriod: Duration.seconds(20) },
    });
    const service = new ecs.FargateService(this, "ProxyService", {
      cluster,
      taskDefinition: taskDef,
      // Production runs two proxies so one task failing (or being replaced) never stops builds.
      desiredCount: config.stage === "prod" ? 2 : 1,
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [proxySg],
      cloudMapOptions: { name: "egress-proxy", cloudMapNamespace: namespace, dnsRecordType: sd.DnsRecordType.A, dnsTtl: Duration.seconds(10) },
      minHealthyPercent: 0,
      circuitBreaker: { rollback: true },
    });
    service.node.addDependency(namespace);

    this.proxyUrl = `http://egress-proxy.codaq-${config.stage}.internal:3128`;
    // AWS endpoints and the metadata/loopback ranges bypass the proxy (they go direct to the
    // endpoints / are blocked at the SG); everything else is proxied.
    // Only S3 (gateway endpoint: daemon and project downloads) and app databases (PrivateLink) go
    // direct. Everything else, including Codaq's own API (the database token broker), goes through
    // the proxy: there is no other route out of the isolated subnets.
    this.noProxy = `localhost,127.0.0.1,169.254.169.254,169.254.170.2,.s3.amazonaws.com,.s3.${this.region}.amazonaws.com,s3.${this.region}.amazonaws.com,.on.aws,.internal,${vpc.vpcCidrBlock}`;
    void stack;
  }

  /** The execution role of an untrusted task needs ECR pull-through permissions for base images. */
  grantPullThrough(role: iam.IRole) {
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ecr:GetAuthorizationToken", "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:BatchImportUpstreamImage", "ecr:CreateRepository", "ecr:TagResource"],
        resources: ["*"],
      }),
    );
  }

  /** Rewrites a public.ecr.aws image reference to the pull-through cache repo in private ECR. */
  image(publicRef: string): string {
    const repo = publicRef.replace(/^public\.ecr\.aws\//, "");
    return `${this.account}.dkr.ecr.${this.region}.amazonaws.com/${this.cachePrefix}/${repo}`;
  }
}
