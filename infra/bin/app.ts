import { App } from "aws-cdk-lib";
import { resolveStage } from "../config/stages.js";
import { CodaqStack } from "../lib/codaq-stack.js";

const app = new App();
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? "us-east-1" };
const context = (key: string) => app.node.tryGetContext(key);

new CodaqStack(app, "CodaqDev", { env, config: resolveStage("dev", context) });
new CodaqStack(app, "CodaqProd", { env, config: resolveStage("prod", context), terminationProtection: true });
// Opt-in isolated stage (docs/COORDINATION.md): npx cdk deploy CodaqLab -c lab=true
if (context("lab") === "true" || context("lab") === true) new CodaqStack(app, "CodaqLab", { env, config: resolveStage("lab", context) });
