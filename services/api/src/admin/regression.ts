/** Console → AI operations: start, follow and stop regression runs (src/jobs/regression.ts). */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

const lambda = new LambdaClient({});

export const RunRegressionBody = z.object({ suite: z.enum(["quick", "full"]) });
export const StopRegressionBody = z.object({ runId: z.string().min(10).max(80) });

/** The run in progress, as the Console shows it (no test-account details). */
export async function activeRegression() {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :p AND SK BETWEEN :a AND :b",
      ExpressionAttributeValues: { ":p": `EVALRUN#${env.stage}`, ":a": "2", ":b": "3" },
      ScanIndexForward: false,
      Limit: 5,
    }),
  );
  const run = (r.Items ?? []).find((x) => x.status === "running");
  if (!run) return null;
  const results = (run.results ?? []) as { passed: boolean }[];
  return {
    runId: String(run.runId),
    trigger: String(run.trigger),
    suite: String(run.suite),
    startedAt: String(run.startedAt),
    updatedAt: String(run.updatedAt),
    done: results.length,
    passed: results.filter((x) => x.passed).length,
    total: results.length + ((run.remaining as string[] | undefined)?.length ?? 0),
    current: (run.inflight as string | undefined) ?? null,
    chargedMicro: Number(run.chargedMicro ?? 0),
    stopRequested: run.stopRequested === true,
  };
}

export async function startRegression(staff: Staff, body: z.infer<typeof RunRegressionBody>) {
  const fn = process.env.REGRESSION_FUNCTION;
  if (!fn) throw new HttpError(503, "NOT_CONFIGURED", "Regression runs aren't set up on this stage.");
  if (await activeRegression()) throw new HttpError(409, "RUN_IN_PROGRESS", "A regression run is already in progress. Stop it first or wait for it to finish.");
  await lambda.send(new InvokeCommand({ FunctionName: fn, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ source: "manual", suite: body.suite, by: staff.email })) }));
  await staffAudit(staff, "START_REGRESSION_RUN", env.stage, { suite: body.suite });
  return { started: true, suite: body.suite };
}

export async function stopRegression(staff: Staff, body: z.infer<typeof StopRegressionBody>) {
  const key = { PK: `EVALRUN#${env.stage}`, SK: body.runId };
  const run = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key }))).Item;
  if (!run || run.status !== "running") throw new HttpError(404, "NOT_RUNNING", "That run isn't in progress.");
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key, UpdateExpression: "SET stopRequested = :t", ExpressionAttributeValues: { ":t": true } }));
  await staffAudit(staff, "STOP_REGRESSION_RUN", env.stage, { runId: body.runId });
  return { stopping: true };
}
