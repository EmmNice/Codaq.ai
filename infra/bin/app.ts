import { App } from "aws-cdk-lib";
import { CodaqStack } from "../lib/codaq-stack.js";

const app = new App();
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" };
const alertEmail = app.node.tryGetContext("alertEmail") as string | undefined;

new CodaqStack(app, "CodaqDev", {
  env,
  stage: "dev",
  alertEmail,
  monthlyBudgetUsd: 50,
  // Hard daily caps on raw Bedrock spend (USD). Generations stop when reached.
  globalDailyRawCapUsd: 10,
  freeDailyRawCapUsd: 3,
  extraOrigins: ["http://localhost:3000"],
});

new CodaqStack(app, "CodaqProd", {
  env,
  stage: "prod",
  alertEmail,
  monthlyBudgetUsd: 100,
  globalDailyRawCapUsd: 50,
  freeDailyRawCapUsd: 10,
  extraOrigins: [],
});
