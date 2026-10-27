import { Aspects, CfnOutput, Lazy, NestedStack, Names, Stack, aws_apigatewayv2 as apigw, aws_apigatewayv2_integrations as integrations, aws_lambda as lambda, type aws_apigatewayv2_authorizers as authorizers } from "aws-cdk-lib";
import type { Construct, IConstruct } from "constructs";

/**
 * The customer HTTP API's routes, integrations and invoke permissions, in their own nested stack.
 * The API itself, its stage and its JWT authorizer stay in the parent with their identities (URL,
 * ids) unchanged. The API surface changes with almost every feature, and CloudFormation allows 500
 * resources per stack (not adjustable), so it lives where it has room to grow.
 *
 * Migration (docs/audit/STACK_LIMIT_PLAN.md), per stage:
 *   1. `-c apiRoutesPhase=prepare`: routes stay in the parent; their invoke permissions move here
 *      (one per function, scoped to this API), and the parameters the routes will need exist.
 *   2. CloudFormation stack refactor moves the routes and integrations here unchanged
 *      (infra/scripts/refactor-api-routes.mjs).
 *   3. Normal deploy (phase "final", the default): nothing left to change.
 */
export type ApiRoutesPhase = "prepare" | "final";

/** A Lambda integration that doesn't add its own invoke permission (ApiRoutes adds one per function). */
class PermissionlessLambdaIntegration extends integrations.HttpLambdaIntegration {
  protected override completeBind(): void {}
}

export class ApiRoutes extends NestedStack {
  readonly phase: ApiRoutesPhase;
  private readonly permitted = new Set<string>();

  constructor(scope: Construct, id: string, private readonly props: { httpApi: apigw.HttpApi; authorizer: authorizers.HttpUserPoolAuthorizer }) {
    super(scope, id);
    const phase = this.node.tryGetContext("apiRoutesPhase") ?? "final";
    if (phase !== "prepare" && phase !== "final") throw new Error(`apiRoutesPhase must be "prepare" or "final", not ${phase}`);
    this.phase = phase;
    // The routes reference the authorizer; this makes its parameter exist in both phases, so the
    // refactor (step 2) doesn't have to add one (CloudFormation doesn't allow that).
    new CfnOutput(this, "AuthorizerId", { value: Lazy.string({ produce: () => props.authorizer.authorizerId }) });
    // Every integration of this API gets a description (in both phases, so the refactor moves them
    // unchanged; on CodaqDev it was set while diagnosing the refactor).
    Aspects.of(Stack.of(scope)).add({
      visit: (n: IConstruct) => {
        if (n instanceof apigw.CfnIntegration && (n.node.path.includes("/Platform/Http/") || n.node.path.includes("/Platform/ApiRoutes/"))) {
          n.description = `Codaq customer API: ${n.node.scope?.node.id ?? "integration"}`;
        }
      },
    });
  }

  /** A Lambda integration for `fn`, with one invoke permission per function for this API. */
  lambda(id: string, fn: lambda.IFunction): apigw.HttpRouteIntegration {
    const key = Names.nodeUniqueId(fn.node);
    if (!this.permitted.has(key)) {
      this.permitted.add(key);
      new lambda.CfnPermission(this, `Invoke${key}`, {
        action: "lambda:InvokeFunction",
        functionName: fn.functionArn,
        principal: "apigateway.amazonaws.com",
        sourceArn: Stack.of(this).formatArn({ service: "execute-api", resource: this.props.httpApi.apiId, resourceName: "*/*/*" }),
      });
    }
    return new PermissionlessLambdaIntegration(id, fn);
  }

  /** Adds a route (here in the final phase; on the API itself while preparing). */
  route(path: string, method: apigw.HttpMethod, integration: apigw.HttpRouteIntegration, isPublic = false) {
    const authorizer = isPublic ? undefined : this.props.authorizer;
    if (this.phase === "prepare") return this.props.httpApi.addRoutes({ path, methods: [method], integration, authorizer });
    return [new apigw.HttpRoute(this, `${method}${path}`, { httpApi: this.props.httpApi, routeKey: apigw.HttpRouteKey.with(path, method), integration, authorizer })];
  }
}
