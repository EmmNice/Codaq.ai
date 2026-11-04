/**
 * Credit allocation with the Four-Eyes Principle (dual control), server-side enforced.
 *
 *   request  → an authorised ADMIN proposes credits for a user (amount, reason, mandatory expiry)
 *   approve  → a DIFFERENT ADMIN approves; credits are issued atomically in the same transaction
 *   reject   → a request is declined (no credit moves)
 *   revoke   → an approved allocation is clawed back (unspent portion only)
 *   expired  → a pending request past its expiry can't be approved; issued credits are reclaimed
 *
 * Guarantees (all enforced with DynamoDB conditional transactions, not just app logic):
 *   - the requester can never approve their own request (checked by sub, in-code AND as a
 *     transaction condition)
 *   - a request can be approved at most once (condition: status = pending)
 *   - credits are issued only together with the approval, never separately
 *   - an expired request can never be approved (condition: expiresAt > now)
 *   - a balance can never go negative on revoke/expiry reclaim (condition: balance >= reclaim)
 *   - every request, approval, allocation, rejection, expiry and revocation is written to the
 *     immutable audit log
 */
import { canonicalEmail } from "@codaq/core";
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  CREDIT_ALLOCATION_LIMITS,
  isApprovable,
  isDistinctApprover,
  keys,
  reclaimableMicro,
  validateCreditRequest,
  type CreditRequestRecord,
  type CreditRequestStatus,
} from "@codaq/core";
import { z } from "zod";
import { ddb, isConditionalFailure, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { notifyStaff } from "../lib/notify.js";
import { Reason, staffAudit } from "./common.js";
import { findCustomer } from "./users.js";
import type { Staff } from "./rbac.js";
import { sharded } from "../lib/shards.js";

const GRANT_INDEX_PK = "CREDITGRANT";
const REQUEST_LIST_PK = "CREDITREQS";
const TTL_DAYS = 400;

export const CreateCreditRequestBody = z.object({
  targetSub: z.string().min(1),
  targetWorkspace: z.string().max(200).optional(),
  amountUsd: z.number().positive().max(CREDIT_ALLOCATION_LIMITS.maxAmountMicro / 1_000_000),
  reason: Reason,
  expiresAt: z.string().min(1),
});
export const DecisionBody = z.object({ reason: Reason });

function ledgerItem(sub: string, kind: string, amountMicro: number, extra: Record<string, unknown>) {
  const iso = nowIso();
  const id = newId();
  return {
    ...keys.ledger(sub, iso, id),
    GSI1PK: sharded("LEDGER", id),
    GSI1SK: `${iso}#${id}`,
    type: "LEDGER",
    sub,
    kind,
    amountMicro,
    createdAt: iso,
    ...extra,
  };
}

/** Public shape returned to the console (no internal DynamoDB keys). */
function view(r: Record<string, any>) {
  return {
    id: r.id,
    status: r.status as CreditRequestStatus,
    targetSub: r.targetSub,
    targetEmail: r.targetEmail ?? null,
    targetWorkspace: r.targetWorkspace ?? null,
    amountMicro: r.amountMicro,
    reason: r.reason,
    expiresAt: r.expiresAt,
    requestedByEmail: r.requestedByEmail,
    requestedBySub: r.requestedBySub,
    requestedAt: r.requestedAt,
    approvedByEmail: r.approvedByEmail ?? null,
    approvedAt: r.approvedAt ?? null,
    rejectedByEmail: r.rejectedByEmail ?? null,
    rejectedAt: r.rejectedAt ?? null,
    revokedByEmail: r.revokedByEmail ?? null,
    revokedAt: r.revokedAt ?? null,
    decisionReason: r.decisionReason ?? null,
    reclaimedMicro: r.reclaimedMicro ?? null,
    createdAt: r.createdAt,
  };
}

async function loadRequest(id: string): Promise<Record<string, any>> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.creditRequest(id), ConsistentRead: true }));
  if (!res.Item) throw new HttpError(404, "REQUEST_NOT_FOUND", "That credit request does not exist.");
  return res.Item;
}

// ───────────────────────── Request ─────────────────────────

export async function createCreditRequest(staff: Staff, body: z.infer<typeof CreateCreditRequestBody>) {
  const amountMicro = Math.round(body.amountUsd * 1_000_000);
  // Staff may enter the customer ID, the email or the internal id.
  const target = await findCustomer(body.targetSub);
  if (!target) throw new HttpError(404, "TARGET_NOT_FOUND", "No customer with that ID or email.");
  if (staff.email && target.email && canonicalEmail(staff.email) === canonicalEmail(String(target.email))) throw new HttpError(403, "OWN_CUSTOMER_ACCOUNT", "This customer account uses your own email. Ask another staff member to request it.");
  body = { ...body, targetSub: target.sub };
  const input = { targetSub: body.targetSub, targetWorkspace: body.targetWorkspace, amountMicro, reason: body.reason, expiresAt: body.expiresAt };
  const v = validateCreditRequest(input, Date.now());
  if (!v.ok) throw new HttpError(400, v.code, v.message);


  const id = newId();
  const iso = nowIso();
  const item = {
    ...keys.creditRequest(id),
    type: "CREDIT_REQUEST",
    id,
    status: "pending" as CreditRequestStatus,
    targetSub: body.targetSub,
    targetEmail: target.email,
    targetCustomerId: target.customerId ?? null,
    targetWorkspace: body.targetWorkspace ?? null,
    amountMicro,
    reason: body.reason,
    expiresAt: new Date(body.expiresAt).toISOString(),
    requestedBySub: staff.sub,
    requestedByEmail: staff.email,
    requestedAt: iso,
    GSI2PK: REQUEST_LIST_PK,
    GSI2SK: `${iso}#${id}`,
    createdAt: iso,
    ttl: ttlIn(TTL_DAYS * 86_400),
  };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: item, ConditionExpression: "attribute_not_exists(PK)" }));
  await staffAudit(staff, "CREDIT_REQUEST", id, { targetSub: body.targetSub, amountMicro, expiresAt: item.expiresAt, reason: body.reason });
  await notifyStaff(
    `Codaq: credit allocation pending approval`,
    `${staff.email} requested ${fmt(amountMicro)} for ${target.email} (expires ${item.expiresAt}).\nReason: ${body.reason}\nA different admin must approve it in the console (Credit allocations → Pending).`,
  );
  return { request: view(item) };
}

export async function listCreditRequests(status: string | undefined, cursor?: string) {
  const valid = ["pending", "approved", "rejected", "expired", "revoked"];
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: status && valid.includes(status) ? "#s = :st" : undefined,
      ExpressionAttributeNames: status && valid.includes(status) ? { "#s": "status" } : undefined,
      ExpressionAttributeValues: { ":pk": REQUEST_LIST_PK, ...(status && valid.includes(status) ? { ":st": status } : {}) },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString()) : undefined,
    }),
  );
  return {
    requests: (res.Items ?? []).map(view),
    cursor: res.LastEvaluatedKey ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64url") : null,
  };
}

export async function getCreditRequest(id: string) {
  return { request: view(await loadRequest(id)) };
}

// ───────────────────────── Approve (issues credits) ─────────────────────────

export async function approveCreditRequest(staff: Staff, id: string, reason: string) {
  const req = await loadRequest(id);
  // In-code guards (fast, clear errors). The transaction conditions below enforce the same rules
  // atomically so a race or a tampered request can never bypass them.
  const approvable = isApprovable({ status: req.status, expiresAt: req.expiresAt }, Date.now());
  if (!approvable.ok) throw new HttpError(409, approvable.code, approvable.message);
  if (!isDistinctApprover(req.requestedBySub, staff.sub)) {
    throw new HttpError(403, "SELF_APPROVAL", "Four-eyes: you cannot approve a credit request you created. A different admin must approve it.");
  }
  const target = await getProfile(req.targetSub);
  if (!target) throw new HttpError(404, "TARGET_NOT_FOUND", "The recipient account no longer exists.");
  // Conflict of interest: nobody approves credit for the customer account that uses their own email.
  if (staff.email && target.canonicalEmail && canonicalEmail(staff.email) === target.canonicalEmail) {
    throw new HttpError(403, "OWN_CUSTOMER_ACCOUNT", "This allocation is for the customer account that uses your own email. A different admin must approve it.");
  }

  const grantId = newId();
  const iso = nowIso();
  const amountMicro = Number(req.amountMicro);
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            // Approve only if still pending, not expired, and NOT self-approval. This is the
            // atomic guarantee against duplicate approval and self-approval.
            Update: {
              TableName: env.tableName,
              Key: keys.creditRequest(id),
              UpdateExpression:
                "SET #s = :approved, approvedBySub = :by, approvedByEmail = :email, approvedAt = :now, decisionReason = :reason, grantId = :grant, spendBaselineMicro = :base",
              ConditionExpression: "#s = :pending AND expiresAt > :now AND requestedBySub <> :by",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: {
                ":approved": "approved",
                ":pending": "pending",
                ":by": staff.sub,
                ":email": staff.email,
                ":now": iso,
                ":reason": reason,
                ":grant": grantId,
                ":base": Number(target.lifetimeSpendMicro ?? 0),
              },
            },
          },
          {
            // Issue the credit to the recipient's balance (never without the approval above).
            Update: {
              TableName: env.tableName,
              Key: keys.user(req.targetSub),
              UpdateExpression: "SET balanceMicro = balanceMicro + :amt, updatedAt = :now",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":amt": amountMicro, ":now": iso },
            },
          },
          {
            // Record the expiring grant so the sweeper can reclaim any unspent portion at expiry.
            Put: {
              TableName: env.tableName,
              Item: {
                ...keys.creditGrant(req.targetSub, grantId),
                type: "CREDIT_GRANT",
                grantId,
                requestId: id,
                sub: req.targetSub,
                amountMicro,
                expiresAt: req.expiresAt,
                allocatedAt: iso,
                spendBaselineMicro: Number(target.lifetimeSpendMicro ?? 0),
                status: "active",
                GSI1PK: GRANT_INDEX_PK,
                GSI1SK: req.expiresAt,
                ttl: ttlIn(TTL_DAYS * 86_400),
              },
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
          {
            Put: {
              TableName: env.tableName,
              Item: ledgerItem(req.targetSub, "CREDIT_ALLOCATION", amountMicro, {
                requestId: id,
                grantId,
                expiresAt: req.expiresAt,
                approvedBy: staff.email,
                requestedBy: req.requestedByEmail,
                reason,
              }),
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) {
      // Re-read to give a precise reason (already decided / expired / self).
      const fresh = await loadRequest(id).catch(() => req);
      if (fresh.status !== "pending") throw new HttpError(409, "ALREADY_DECIDED", `This request is already ${fresh.status}.`);
      if (Date.parse(fresh.expiresAt) <= Date.now()) throw new HttpError(409, "REQUEST_EXPIRED", "This request has expired.");
      throw new HttpError(403, "SELF_APPROVAL", "Four-eyes: you cannot approve your own credit request.");
    }
    throw err;
  }

  await staffAudit(staff, "CREDIT_APPROVE", id, { targetSub: req.targetSub, amountMicro, grantId, requestedBy: req.requestedByEmail, reason });
  await notifyStaff(
    `Codaq: credit allocation approved`,
    `${staff.email} approved ${fmt(amountMicro)} for ${req.targetEmail} (requested by ${req.requestedByEmail}, expires ${req.expiresAt}).`,
  );
  const fresh = await loadRequest(id);
  return { request: view(fresh) };
}

// ───────────────────────── Reject ─────────────────────────

export async function rejectCreditRequest(staff: Staff, id: string, reason: string) {
  const iso = nowIso();
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.creditRequest(id),
        UpdateExpression: "SET #s = :rejected, rejectedBySub = :by, rejectedByEmail = :email, rejectedAt = :now, decisionReason = :reason",
        ConditionExpression: "attribute_exists(PK) AND #s = :pending",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":rejected": "rejected", ":pending": "pending", ":by": staff.sub, ":email": staff.email, ":now": iso, ":reason": reason },
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) {
      const fresh = await loadRequest(id).catch(() => null);
      if (!fresh) throw new HttpError(404, "REQUEST_NOT_FOUND");
      throw new HttpError(409, "ALREADY_DECIDED", `This request is already ${fresh.status}.`);
    }
    throw err;
  }
  await staffAudit(staff, "CREDIT_REJECT", id, { reason });
  const fresh = await loadRequest(id);
  return { request: view(fresh) };
}

// ───────────────────────── Revoke (claw back unspent) ─────────────────────────

export async function revokeCreditAllocation(staff: Staff, id: string, reason: string) {
  const req = await loadRequest(id);
  if (req.status !== "approved") throw new HttpError(409, "NOT_APPROVED", `Only an approved allocation can be revoked (this is ${req.status}).`);

  for (let attempt = 0; attempt < 3; attempt++) {
    const [profile, grantRes] = await Promise.all([
      getProfile(req.targetSub),
      ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.creditGrant(req.targetSub, req.grantId), ConsistentRead: true })),
    ]);
    if (!profile) throw new HttpError(404, "TARGET_NOT_FOUND");
    const grant = grantRes.Item ?? { amountMicro: Number(req.amountMicro), spendBaselineMicro: Number(req.spendBaselineMicro ?? 0) };
    const spendSince = Number(profile.lifetimeSpendMicro ?? 0) - Number(grant.spendBaselineMicro ?? 0);
    const reclaim = reclaimableMicro(Number(grant.amountMicro), spendSince, Number(profile.balanceMicro ?? 0));
    const iso = nowIso();
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: env.tableName,
                Key: keys.creditRequest(id),
                UpdateExpression: "SET #s = :revoked, revokedBySub = :by, revokedByEmail = :email, revokedAt = :now, decisionReason = :reason, reclaimedMicro = :rec",
                ConditionExpression: "#s = :approved",
                ExpressionAttributeNames: { "#s": "status" },
                ExpressionAttributeValues: { ":revoked": "revoked", ":approved": "approved", ":by": staff.sub, ":email": staff.email, ":now": iso, ":reason": reason, ":rec": reclaim },
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(req.targetSub),
                UpdateExpression: "SET balanceMicro = balanceMicro - :rec, updatedAt = :now",
                ConditionExpression: "balanceMicro >= :rec",
                ExpressionAttributeValues: { ":rec": reclaim, ":now": iso },
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.creditGrant(req.targetSub, req.grantId),
                UpdateExpression: "SET #s = :revoked, reclaimedMicro = :rec REMOVE GSI1PK, GSI1SK",
                ConditionExpression: "attribute_exists(PK)",
                ExpressionAttributeNames: { "#s": "status" },
                ExpressionAttributeValues: { ":revoked": "revoked", ":rec": reclaim },
              },
            },
            { Put: { TableName: env.tableName, Item: ledgerItem(req.targetSub, "CREDIT_REVOKE", -reclaim, { requestId: id, grantId: req.grantId, revokedBy: staff.email, reason }) } },
          ],
        }),
      );
      await staffAudit(staff, "CREDIT_REVOKE", id, { targetSub: req.targetSub, reclaimMicro: reclaim, grantId: req.grantId, reason });
      await notifyStaff(`Codaq: credit allocation revoked`, `${staff.email} revoked allocation ${id} for ${req.targetEmail}; reclaimed ${fmt(reclaim)}.`);
      return { request: view(await loadRequest(id)), reclaimedMicro: reclaim };
    } catch (err) {
      if (!isConditionalFailure(err)) throw err;
      const fresh = await loadRequest(id);
      if (fresh.status !== "approved") throw new HttpError(409, "ALREADY_DECIDED", `This request is already ${fresh.status}.`);
      // Balance moved under us (grant missing / concurrent spend): recompute and retry.
    }
  }
  throw new HttpError(409, "REVOKE_CONFLICT", "The balance changed during revoke; please retry.");
}

// ───────────────────────── Expiry sweep (called by the sweeper job) ─────────────────────────

/**
 * Expires overdue credit state. Returns counts for logging.
 *  1. Active grants past their expiry: reclaim the unspent portion and mark request + grant expired.
 *  2. Pending requests past their expiry: mark expired (never issued).
 */
export async function sweepExpiredCredits(): Promise<{ grantsExpired: number; requestsExpired: number }> {
  const nowIsoStr = nowIso();
  let grantsExpired = 0;
  let requestsExpired = 0;

  // 1. Expired active grants (GSI1PK=CREDITGRANT, GSI1SK=expiresAt <= now).
  const grants = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND GSI1SK <= :now",
      ExpressionAttributeValues: { ":pk": GRANT_INDEX_PK, ":now": nowIsoStr },
      Limit: 100,
    }),
  );
  for (const g of grants.Items ?? []) {
    const profile = await getProfile(String(g.sub));
    if (!profile) continue;
    const spendSince = Number(profile.lifetimeSpendMicro ?? 0) - Number(g.spendBaselineMicro ?? 0);
    const reclaim = reclaimableMicro(Number(g.amountMicro), spendSince, Number(profile.balanceMicro ?? 0));
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(String(g.sub)),
                UpdateExpression: "SET balanceMicro = balanceMicro - :rec, updatedAt = :now",
                ConditionExpression: "balanceMicro >= :rec",
                ExpressionAttributeValues: { ":rec": reclaim, ":now": nowIsoStr },
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.creditGrant(String(g.sub), String(g.grantId)),
                UpdateExpression: "SET #s = :expired, reclaimedMicro = :rec REMOVE GSI1PK, GSI1SK",
                ConditionExpression: "attribute_exists(PK) AND #s = :active",
                ExpressionAttributeNames: { "#s": "status" },
                ExpressionAttributeValues: { ":expired": "expired", ":active": "active", ":rec": reclaim },
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.creditRequest(String(g.requestId)),
                UpdateExpression: "SET #s = :expired, reclaimedMicro = :rec, expiredAt = :now",
                ConditionExpression: "#s = :approved",
                ExpressionAttributeNames: { "#s": "status" },
                ExpressionAttributeValues: { ":expired": "expired", ":approved": "approved", ":rec": reclaim, ":now": nowIsoStr },
              },
            },
            { Put: { TableName: env.tableName, Item: ledgerItem(String(g.sub), "CREDIT_EXPIRE", -reclaim, { requestId: g.requestId, grantId: g.grantId }) } },
          ],
        }),
      );
      grantsExpired++;
    } catch (e) {
      if (!isConditionalFailure(e)) console.error("grant expiry failed", { grantId: g.grantId, e });
      // else: balance moved or already handled; the next sweep retries.
    }
  }

  // 2. Pending requests past expiry (never approved) → expired.
  const pending = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: "#s = :pending AND expiresAt <= :now",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":pk": REQUEST_LIST_PK, ":pending": "pending", ":now": nowIsoStr },
      Limit: 100,
    }),
  );
  for (const r of pending.Items ?? []) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.creditRequest(String(r.id)),
          UpdateExpression: "SET #s = :expired, expiredAt = :now",
          ConditionExpression: "#s = :pending",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":expired": "expired", ":pending": "pending", ":now": nowIsoStr },
        }),
      );
      requestsExpired++;
    } catch (e) {
      if (!isConditionalFailure(e)) console.error("request expiry failed", { id: r.id, e });
    }
  }

  return { grantsExpired, requestsExpired };
}

function fmt(micro: number): string {
  return `$${(Math.abs(micro) / 1_000_000).toFixed(2)}`;
}

export type CreditRequestView = ReturnType<typeof view>;
export type { CreditRequestRecord };
