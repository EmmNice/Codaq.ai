import type { RunLanguage } from "@codaq/core";
import type { RunPlan } from "./detect.js";

/**
 * The shell command a runner container executes:
 *   1. download the project archive from a short-lived presigned S3 URL,
 *   2. unpack it into /tmp/app (the container runs as an unprivileged user that owns /tmp),
 *   3. install dependencies and start the app on $PORT.
 * Each base image has a different HTTP client available, so the download step varies.
 */
const DOWNLOAD: Record<RunLanguage, string> = {
  python: `python -c "import urllib.request,os;urllib.request.urlretrieve(os.environ['CODAQ_FILES_URL'],'/tmp/p.tgz')"`,
  node: `node -e "fetch(process.env.CODAQ_FILES_URL).then(r=>{if(!r.ok)throw new Error(r.status);return r.arrayBuffer()}).then(b=>require('fs').writeFileSync('/tmp/p.tgz',Buffer.from(b)))"`,
  go: `curl -fsSL "$CODAQ_FILES_URL" -o /tmp/p.tgz`,
};

/** Wraps a value in single quotes for sh, escaping embedded single quotes. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function bootstrapCommand(plan: RunPlan): string {
  const workdir = plan.workdir ? `/tmp/app/${plan.workdir}` : "/tmp/app";
  return [
    "set -e",
    'echo "▶ Downloading project"',
    DOWNLOAD[plan.language],
    "mkdir -p /tmp/app /tmp/home && tar xzf /tmp/p.tgz -C /tmp/app && rm /tmp/p.tgz",
    `cd ${shellQuote(workdir)}`,
    `echo ${shellQuote(`▶ Installing dependencies: ${plan.install}`)}`,
    plan.install,
    `echo ${shellQuote(`▶ Starting: ${plan.start}`)}`,
    `exec ${plan.start}`,
  ].join("\n");
}
