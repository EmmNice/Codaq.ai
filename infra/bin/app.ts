import { execFileSync } from "node:child_process";
import { App } from "aws-cdk-lib";
import { resolveStage } from "../config/stages.js";
import { CodaqStack } from "../lib/codaq-stack.js";

const app = new App();
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? "us-east-1" };
const context = (key: string) => app.node.tryGetContext(key);
const on = (key: string) => context(key) === "true" || context(key) === true;

/** Production is only deployed from the release branch (or code already merged into it). */
const PROD_BRANCH = "origin/feat/platform-foundation";

/**
 * Production guard (docs/COORDINATION.md): CodaqProd exists only with -c prod=true (npm run
 * deploy:prod), and then only when the code being deployed is on the release branch, with no
 * uncommitted changes. A deploy from a feature branch (phased build, an unmerged PR) would replace
 * production with code that hasn't been released, so it fails here instead. CI synthesizes it
 * (CI=true) for checks only; CI never deploys.
 */
function prodAllowed(): boolean {
  if (process.env.CI === "true" && !on("prod")) return true;
  if (!on("prod")) return false;
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  try {
    git("fetch", "-q", "origin", PROD_BRANCH.replace(/^origin\//, ""));
  } catch {
    /* offline: check against the last fetched copy */
  }
  const dirty = git("status", "--porcelain", "--untracked-files=no");
  let onBranch = true;
  try {
    git("merge-base", "--is-ancestor", "HEAD", PROD_BRANCH);
  } catch {
    onBranch = false;
  }
  if (dirty || !onBranch) {
    throw new Error(
      `CodaqProd can only be deployed from ${PROD_BRANCH}: ${!onBranch ? `HEAD (${git("rev-parse", "--short", "HEAD")}) isn't on it` : "there are uncommitted changes"}. Merge the change into the release branch first.`,
    );
  }
  return true;
}

new CodaqStack(app, "CodaqDev", { env, config: resolveStage("dev", context) });
if (prodAllowed()) new CodaqStack(app, "CodaqProd", { env, config: resolveStage("prod", context), terminationProtection: true });
// Opt-in isolated stage (docs/COORDINATION.md): npx cdk deploy CodaqLab -c lab=true
if (on("lab")) new CodaqStack(app, "CodaqLab", { env, config: resolveStage("lab", context) });
