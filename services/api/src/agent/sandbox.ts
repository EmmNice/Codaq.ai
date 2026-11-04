/**
 * Agent workspaces: one isolated Fargate container per agent task, running the sandbox daemon
 * (services/sandbox/daemon.mjs). The worker (outside the VPC) reaches it through the relay
 * Lambda (inside the VPC), which only forwards to registered workspace IPs on port 7070.
 *
 * Isolation: no task IAM role (no AWS credentials), all Linux capabilities dropped, own VPC
 * with no route to Codaq resources, inbound only from the relay. Each workspace has a random
 * bearer token; the container is destroyed at the end of the task.
 */
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DescribeTasksCommand, ECSClient, RunTaskCommand, StopTaskCommand } from "@aws-sdk/client-ecs";
import { randomBytes } from "node:crypto";
import { env } from "../lib/env.js";

const ecs = new ECSClient({});
const lambda = new LambdaClient({});
const s3 = new S3Client({});
const START_TIMEOUT_MS = 120_000;

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export class SandboxError extends Error {
  constructor(
    message: string,
    public readonly status = 500,
  ) {
    super(message);
  }
}

/** The relay request: forward one call to a workspace daemon. */
export interface RelayRequest {
  ip: string;
  token: string;
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  timeoutMs: number;
}

export class Workspace {
  private constructor(
    readonly taskArn: string,
    readonly ip: string,
    private readonly token: string,
    readonly language: "node" | "python" | "go",
  ) {}

  /** Starts a workspace container and waits until the daemon answers. */
  static async start(opts: { language: "node" | "python" | "go"; tag: string; generationId?: string }): Promise<Workspace> {
    const token = randomBytes(24).toString("base64url");
    const defs = JSON.parse(env.required("AGENT_TASK_DEFINITIONS")) as Record<string, string>;
    // The container has no AWS credentials, so it downloads the daemon via a short-lived presigned URL.
    const daemonUrl = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: env.bucketName, Key: env.required("AGENT_DAEMON_KEY") }),
      { expiresIn: 300 },
    );
    const started = await ecs.send(
      new RunTaskCommand({
        cluster: env.runnerCluster,
        taskDefinition: defs[opts.language] ?? defs.node,
        launchType: "FARGATE",
        count: 1,
        networkConfiguration: {
          awsvpcConfiguration: { subnets: env.runnerSubnets, securityGroups: [env.required("AGENT_SECURITY_GROUP")], assignPublicIp: env.runnerAssignPublicIp },
        },
        overrides: { containerOverrides: [{ name: "workspace", environment: [{ name: "SANDBOX_TOKEN", value: token }, { name: "CODAQ_DAEMON_URL", value: daemonUrl }, ...env.egressProxyEnv()] }] },
        tags: [{ key: "codaq:agent", value: opts.tag.slice(0, 200) }, ...(opts.generationId ? [{ key: "codaq:generation", value: opts.generationId }] : [])],
      }),
    );
    const taskArn = started.tasks?.[0]?.taskArn;
    if (!taskArn) throw new SandboxError(`Workspace failed to start: ${JSON.stringify(started.failures ?? [])}`, 503);

    const deadline = Date.now() + START_TIMEOUT_MS;
    let ip: string | undefined;
    while (Date.now() < deadline) {
      const d = await ecs.send(new DescribeTasksCommand({ cluster: env.runnerCluster, tasks: [taskArn] }));
      const task = d.tasks?.[0];
      if (task?.lastStatus === "STOPPED") throw new SandboxError(`Workspace stopped while starting: ${task.stoppedReason ?? "unknown"}`, 503);
      ip = task?.attachments?.flatMap((a) => a.details ?? []).find((x) => x.name === "privateIPv4Address")?.value;
      if (ip && task?.lastStatus === "RUNNING") {
        const ws = new Workspace(taskArn, ip, token, opts.language);
        try {
          await ws.call("GET", "/health", undefined, 5_000);
          return ws;
        } catch {
          // daemon still booting
        }
      }
      await new Promise((r) => setTimeout(r, 2_000));
    }
    await ecs.send(new StopTaskCommand({ cluster: env.runnerCluster, task: taskArn, reason: "codaq: workspace start timeout" })).catch(() => undefined);
    throw new SandboxError("Workspace didn't become ready in time", 504);
  }

  async call<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 60_000): Promise<T> {
    const req: RelayRequest = { ip: this.ip, token: this.token, method, path, body, timeoutMs };
    const res = await lambda.send(new InvokeCommand({ FunctionName: env.required("AGENT_RELAY_FUNCTION"), Payload: Buffer.from(JSON.stringify(req)) }));
    if (res.FunctionError) throw new SandboxError(`Relay failed: ${Buffer.from(res.Payload ?? []).toString().slice(0, 300)}`);
    const out = JSON.parse(Buffer.from(res.Payload ?? []).toString() || "{}") as { status: number; body: T & { error?: string } };
    if (out.status >= 400) throw new SandboxError(out.body?.error ?? `sandbox error ${out.status}`, out.status);
    return out.body;
  }

  writeFiles(files: Record<string, string>, deletes: string[] = []) {
    return this.call<{ written: number }>("POST", "/files/write", { files, deletes });
  }
  readFile(path: string) {
    return this.call<{ content: string }>("POST", "/files/read", { path });
  }
  /** Sets project environment variables for later commands (memory only, never on disk). */
  setEnv(vars: Record<string, string>) {
    return this.call<{ set: string[] }>("POST", "/env/set", { vars });
  }
  snapshot() {
    return this.call<{ files: Record<string, string> }>("POST", "/files/snapshot", {}, 60_000);
  }
  exec(command: string, opts: { cwd?: string; timeoutSec?: number } = {}) {
    const timeoutSec = Math.min(opts.timeoutSec ?? 120, 300);
    return this.call<ExecResult>("POST", "/exec", { command, cwd: opts.cwd ?? ".", timeoutSec }, (timeoutSec + 20) * 1000);
  }
  startBackground(name: string, command: string, cwd = ".") {
    return this.call<{ pid: number }>("POST", "/bg/start", { name, command, cwd });
  }
  backgroundLogs(name: string) {
    return this.call<{ running: boolean; exitCode: number | null; uptimeSec: number; output: string }>("POST", "/bg/logs", { name });
  }
  stopBackground(name: string) {
    return this.call<{ stopped: boolean }>("POST", "/bg/stop", { name });
  }
  http(req: { port?: number; path: string; method?: string; body?: unknown }) {
    return this.call<{ status: number; body?: string; error?: string; headers?: Record<string, string> }>("POST", "/http", { port: 8080, ...req }, 30_000);
  }

  async stop(reason = "task finished") {
    await ecs.send(new StopTaskCommand({ cluster: env.runnerCluster, task: this.taskArn, reason: `codaq: ${reason}` })).catch((e) => console.warn("stop workspace failed", e));
  }
}
