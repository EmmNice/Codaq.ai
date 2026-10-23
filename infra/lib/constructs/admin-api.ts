import {
  Duration,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_authorizers as authorizers,
  aws_apigatewayv2_integrations as integrations,
  aws_iam as iam,
  type aws_cognito as cognito,
  type aws_dynamodb as dynamodb,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName, ServiceFunction } from "../shared.js";

export interface AdminApiProps {
  config: StageConfig;
  table: dynamodb.ITableV2;
  staffPool: cognito.IUserPool;
  staffClient: cognito.IUserPoolClient;
  /** Customer pool: the Admin API disables/enables customer sign-in. */
  customerPool: cognito.IUserPool;
  allowedOrigins: string[];
}

const ROUTES: [string, apigw.HttpMethod][] = [
  ["/v1/me", apigw.HttpMethod.GET],
  ["/v1/stats", apigw.HttpMethod.GET],
  ["/v1/health", apigw.HttpMethod.GET],
  ["/v1/users", apigw.HttpMethod.GET],
  ["/v1/users/{sub}", apigw.HttpMethod.GET],
  ["/v1/users/{sub}/actions", apigw.HttpMethod.POST],
  ["/v1/fraud", apigw.HttpMethod.GET],
  ["/v1/fraud/{alertId}/resolve", apigw.HttpMethod.POST],
  ["/v1/audit", apigw.HttpMethod.GET],
];

/**
 * The Admin API: a separate API Gateway that only accepts tokens from the STAFF pool.
 * The staff console (wherever it is hosted) talks to the platform exclusively through it.
 */
export class AdminApi extends Construct {
  readonly url: string;

  constructor(scope: Construct, id: string, props: AdminApiProps) {
    super(scope, id);
    const { config } = props;

    const api = new apigw.HttpApi(this, "Api", {
      apiName: resourceName(config, "admin"),
      description: "Codaq Admin API for the staff console",
      corsPreflight: {
        allowOrigins: props.allowedOrigins,
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST],
        allowHeaders: ["authorization", "content-type", "idempotency-key"],
        maxAge: Duration.hours(1),
      },
    });
    (api.defaultStage!.node.defaultChild as apigw.CfnStage).defaultRouteSettings = { throttlingRateLimit: 20, throttlingBurstLimit: 40 };

    const handler = new ServiceFunction(this, "AdminApi", {
      config,
      table: props.table,
      entry: "admin/handler.ts",
      handler: "main",
      environment: { USER_POOL_ID: props.customerPool.userPoolId },
    });
    handler.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cognito-idp:AdminDisableUser", "cognito-idp:AdminEnableUser", "cognito-idp:AdminUserGlobalSignOut"],
        resources: [props.customerPool.userPoolArn],
      }),
    );

    const authorizer = new authorizers.HttpUserPoolAuthorizer("StaffJwt", props.staffPool, { userPoolClients: [props.staffClient] });
    const integration = new integrations.HttpLambdaIntegration("AdminInt", handler);
    for (const [path, method] of ROUTES) api.addRoutes({ path, methods: [method], integration, authorizer });

    this.url = api.apiEndpoint;
  }
}
