/**
 * Code runner API.
 *
 *   GET  /projects/{projectId}/runs                     the project's active run, if any
 *   POST /projects/{projectId}/runs                     start a run
 *   GET  /projects/{projectId}/runs/{runId}?logToken=   status + new log lines (also a heartbeat)
 *   POST /projects/{projectId}/runs/{runId}/stop
 *
 * Each run is a single-use Fargate container (0.25 vCPU / 512 MB) with no AWS permissions,
 * in an isolated network that only the preview proxy can reach.
 */
import { projectWith } from "../lib/workspaces.js";
import { GetLogEventsCommand, CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { ECSClient, RunTaskCommand } from "@aws-sdk/client-ecs";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { MIN_BALANCE_TO_GENERATE, rateForPlan, RUNNER_LIMITS, runnerChargeMicro, type RunLanguage } from "@codaq/core";
import { randomBytes } from "node:crypto";
import { audit } from "../lib/audit.js";
import { decryptSecret } from "../lib/crypto.js";
import { sandboxDbVars } from "../lib/app-db.js";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, liveCaller, handler, HttpError, json, type AuthedEvent } from "../lib/http.js";
import { AccountBlockedError, getProfile, InsufficientBalanceError, reserve, SpendingCapError, SpendPausedError, TooManyConcurrentError } from "../lib/ledger.js";
import { getFiles, getProject } from "../lib/projects.js";
import { DAY, hit, MINUTE } from "../lib/rate.js";
import { bootstrapCommand } from "./bootstrap.js";
import { detectRunPlan, RUN_PORT } from "./detect.js";
import { addStats } from "../lib/ledger.js";
import { ACTIVE_RUNS, describeTask, finishRun, getRun, privateIpOf, RUNNER_MODEL_ID, runKey, tokenKey, touch, type RunRecord, appContainer } from "./runs.js";
import { tarGz } from "./tar.js";
import { platformConfig, requireFeature } from "../lib/platform-config.js";
import { sharded } from "../lib/shards.js";

const ecs = new ECSClient({});
const s3 = new S3Client({});
const logs = new CloudWatchLogsClient({});

/** Fields the browser may see. The proxy token is only included as part of previewUrl. */
function view(run: RunRecord) {
  return {
    runId: run.runId,
    status: run.status,
    language: run.language,
    startedAt: run.startedAt,
    maxEndsAt: run.maxEndsAt,
    stoppedAt: run.stoppedAt,
    stopReason: run.stopReason,
    minutes: run.minutes,
    chargedMicro: run.chargedMicro,
    previewUrl: run.status === "RUNNING" ? `${env.runnerProxyUrl}/__codaq/open?token=${run.token}` : undefined,
  };
}

async function projectEnv(sub: string, projectId: string): Promise<Record<string, string>> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } }))).Item;
  if (!item?.data) return {};
  const vars = JSON.parse(await decryptSecret(String(item.data), { sub, projectId })) as Record<string, string>;
  // Locked-down runs reach the project database over PrivateLink (no internet route).
  return sandboxDbVars(vars, projectId);
}

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  if ((await hit("RUNAPI", me.sub, MINUTE)) > 120) throw new HttpError(429, "RATE_LIMITED");
  const { projectId, runId } = event.pathParameters ?? {};
  // Owner, admin or developer. The run is the caller's (their minutes and credits); the code and
  // the project's keys are the owner's.
  const { ownerSub } = await projectWith(me.sub, projectId!, "edit");

  switch (event.routeKey) {
    case "GET /projects/{projectId}/runs": {
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :r)",
          FilterExpression: "projectId = :p AND #s IN (:a, :b)",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":pk": `USER#${me.sub}`, ":r": "RUN#", ":p": projectId, ":a": "STARTING", ":b": "RUNNING" },
        }),
      );
      const run = (res.Items as RunRecord[] | undefined)?.[0];
      return json(200, { run: run ? view(run) : null, dailyMinutes: await minutesToday(me.sub) });
    }

    case "POST /projects/{projectId}/runs":
      return json(201, { run: view(await startRun(me.sub, projectId!, ownerSub)) });

    case "GET /projects/{projectId}/runs/{runId}": {
      let run = await getRun(me.sub, runId!);
      if (!run || run.projectId !== projectId) throw new HttpError(404, "RUN_NOT_FOUND");
      const task = run.status === "STARTING" || run.status === "RUNNING" ? await describeTask(run.taskArn) : undefined;
      if (task) {
        if (task.lastStatus === "STOPPED") {
          run = await finishRun(run, appContainer(task)?.exitCode === 0 ? "exited" : "crashed", task);
        } else if (task.lastStatus === "RUNNING" && run.status === "STARTING") {
          const ip = privateIpOf(task);
          await ddb.send(
            new UpdateCommand({
              TableName: env.tableName,
              Key: runKey(me.sub, run.runId),
              UpdateExpression: "SET #s = :running, privateIp = :ip, lastActivityAt = :now",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":running": "RUNNING", ":ip": ip, ":now": nowIso() },
            }),
          );
          await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: tokenKey(run.token), UpdateExpression: "SET privateIp = :ip", ExpressionAttributeValues: { ":ip": ip } }));
          run = { ...run, status: "RUNNING", privateIp: ip };
        } else {
          await touch(run); // the editor is open and watching: counts as activity
        }
      }
      const logPage = await readLogs(run, event.queryStringParameters?.logToken);
      return json(200, { run: view(run), ...logPage });
    }

    case "POST /projects/{projectId}/runs/{runId}/stop": {
      const run = await getRun(me.sub, runId!);
      if (!run || run.projectId !== projectId) throw new HttpError(404, "RUN_NOT_FOUND");
      const done = run.status === "STOPPED" || run.status === "FAILED" ? run : await finishRun(run, "stopped by user");
      return json(200, { run: view(done) });
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

async function minutesToday(sub: string) {
  const profile = await getProfile(sub);
  const limit = RUNNER_LIMITS.dailyMinutes[profile?.plan ?? "FREE"];
  return { used: await hit("RUNMIN", sub, DAY, 0), limit };
}

async function startRun(sub: string, projectId: string, ownerSub = sub): Promise<RunRecord> {
  const profile = await getProfile(sub);
  if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED", "Your account is paused.");
  await requireFeature("runner");

  const { used, limit } = await minutesToday(sub);
  const allowed = Math.min(RUNNER_LIMITS.maxSessionMinutes, limit - used);
  if (allowed < 1) {
    throw new HttpError(403, "RUN_LIMIT", `You've used today's ${limit} minutes of running time. ${profile.plan === "FREE" ? "Upgrade for more." : "It resets at 00:00 UTC."}`);
  }

  const files = await getFiles(ownerSub, projectId);
  const plan = detectRunPlan(files);
  if ("error" in plan) throw new HttpError(400, "NOTHING_TO_RUN", plan.error);

  const runId = newId();
  // Capture the platform markup once, at reservation. The final charge (in the reaper, possibly
  // a different Lambda invocation long after a rate change) reads this exact rate off the run.
  const rate = rateForPlan(await platformConfig(), profile.plan);
  const reservedMicro = runnerChargeMicro(allowed, rate).chargeMicro;
  try {
    await reserve({ sub, plan: profile.plan, amountMicro: reservedMicro, minBalanceMicro: MIN_BALANCE_TO_GENERATE, generationId: runId, projectId, modelId: RUNNER_MODEL_ID, rate });
  } catch (e) {
    if (e instanceof InsufficientBalanceError) throw new HttpError(402, "INSUFFICIENT_BALANCE", "You're out of credit. Upgrade your plan to run code.");
    if (e instanceof TooManyConcurrentError) throw new HttpError(409, "TOO_MANY_CONCURRENT", "Something else is still running. Stop it first.");
    if (e instanceof AccountBlockedError) throw new HttpError(403, "ACCOUNT_BLOCKED");
    if (e instanceof SpendingCapError) throw new HttpError(429, "SPENDING_CAP", e.message);
    if (e instanceof SpendPausedError) throw new HttpError(e.code === "RESTRICTED" ? 403 : 429, e.code, e.userMessage);
    throw e;
  }

  try {
    // Ship the project to the container via a short-lived, single-object download URL.
    const objectKey = `runs/${sub}/${runId}.tgz`;
    await s3.send(new PutObjectCommand({ Bucket: env.bucketName, Key: objectKey, Body: tarGz(files), ServerSideEncryption: "AES256" }));
    const filesUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: env.bucketName, Key: objectKey }), { expiresIn: 600 });

    const userEnv = await projectEnv(ownerSub, projectId);
    const proxied = env.egressProxyEnv().length > 0;
    const taskDefinition = env.runnerTaskDefinitions[plan.language];
    const started = await ecs.send(
      new RunTaskCommand({
        cluster: env.runnerCluster,
        taskDefinition,
        launchType: "FARGATE",
        count: 1,
        networkConfiguration: {
          awsvpcConfiguration: { subnets: env.runnerSubnets, securityGroups: [env.runnerSecurityGroup], assignPublicIp: env.runnerAssignPublicIp },
        },
        overrides: {
          containerOverrides: [
            {
              name: "app",
              command: ["sh", "-c", bootstrapCommand(plan)],
              environment: [
                ...Object.entries(userEnv).filter(([name]) => !(proxied && name === "NODE_OPTIONS")).map(([name, value]) => ({ name, value })),
                { name: "PORT", value: String(RUN_PORT) },
                { name: "HOST", value: "0.0.0.0" },
                { name: "CODAQ_FILES_URL", value: filesUrl },
                ...env.egressProxyEnv(),
                // Node prints "[UNDICI-EHPA] EnvHttpProxyAgent is experimental" for every node
                // process that uses the proxy (npm, the app...), which buried the app's own output in
                // the Console. The project's own NODE_OPTIONS are kept.
                ...(proxied ? [{ name: "NODE_OPTIONS", value: [userEnv.NODE_OPTIONS, "--disable-warning=UNDICI-EHPA"].filter(Boolean).join(" ") }] : []),
              ],
            },
          ],
        },
        tags: [
          { key: "codaq:user", value: sub },
          { key: "codaq:run", value: runId },
        ],
      }),
    );
    const taskArn = started.tasks?.[0]?.taskArn;
    if (!taskArn) throw new Error(`RunTask failed: ${JSON.stringify(started.failures ?? [])}`);

    const iso = nowIso();
    const token = randomBytes(24).toString("base64url");
    const run: RunRecord = {
      ...runKey(sub, runId),
      runId,
      sub,
      projectId,
      language: plan.language,
      status: "STARTING",
      taskArn,
      token,
      reservedMicro,
      rateNum: rate.numerator,
      rateDen: rate.denominator,
      startedAt: iso,
      lastActivityAt: iso,
      maxEndsAt: new Date(Date.now() + allowed * 60_000).toISOString(),
    };
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...run, type: "RUN", GSI1PK: sharded(ACTIVE_RUNS, runId), GSI1SK: iso, GSI2PK: sharded("RUNS", runId), GSI2SK: `${iso}#${runId}`, ttl: ttlIn(30 * 86400) } }));
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...tokenKey(token), sub, runId, ttl: ttlIn(RUNNER_LIMITS.maxSessionMinutes * 60 + 3600) } }));
    await audit({ actor: sub, action: "RUN_START", target: projectId, details: { runId, language: plan.language, allowedMinutes: allowed } });
    return run;
  } catch (e) {
    // Release the reservation if the container never started.
    const { settle } = await import("../lib/ledger.js");
    await settle({
      sub, generationId: runId, reservedMicro, chargeMicro: 0, rawCostMicro: 0, modelId: RUNNER_MODEL_ID,
      projectId, inputTokens: 0, outputTokens: 0, plan: profile.plan, reason: "run:failed-to-start",
    }).catch((err) => console.error("failed to release run reservation", err));
    console.error("run start failed", e);
    await addStats({ runs_start_failed: 1 });
    throw new HttpError(502, "RUN_START_FAILED", "Couldn't start the container. Please try again.");
  }
}

async function readLogs(run: RunRecord, nextToken?: string) {
  const taskId = run.taskArn.split("/").pop();
  try {
    const r = await logs.send(
      new GetLogEventsCommand({
        logGroupName: env.runnerLogGroup,
        logStreamName: `${run.language}/app/${taskId}`,
        startFromHead: true,
        nextToken: nextToken || undefined,
        limit: 500,
      }),
    );
    return { logs: (r.events ?? []).map((e) => e.message ?? ""), logToken: r.nextForwardToken };
  } catch {
    return { logs: [], logToken: nextToken }; // stream not created yet
  }
}
