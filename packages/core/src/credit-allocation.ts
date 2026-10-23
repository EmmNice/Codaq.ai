import { usd, type MicroUsd } from "./money.js";

/**
 * Secure credit allocation with the Four-Eyes Principle (dual control).
 *
 * An authorised admin REQUESTS credits for a user (amount, reason, mandatory expiry). A SECOND,
 * different admin must APPROVE before any credit is issued — the requester can never approve their
 * own request. Every request, approval, allocation, rejection, expiry and revocation is written to
 * the immutable audit log, and all rules are enforced server-side with conditional transactions.
 *
 * This module is pure (no I/O) so the state machine, validation and reclaim maths are unit-tested
 * independently of DynamoDB; the API layer (services/api/src/admin/credit-allocation.ts) applies
 * them inside atomic transactions.
 */

export const CREDIT_REQUEST_STATUSES = ["pending", "approved", "rejected", "expired", "revoked"] as const;
export type CreditRequestStatus = (typeof CREDIT_REQUEST_STATUSES)[number];

/** Bounds for a single allocation request (server-enforced). */
export const CREDIT_ALLOCATION_LIMITS = {
  minAmountMicro: usd(0.01),
  /** A single dual-approved allocation may not exceed this (matches the ADMIN credit ceiling). */
  maxAmountMicro: usd(1000),
  minReasonLength: 3,
  maxReasonLength: 500,
  /** Expiry must be in the future and no further out than this. */
  minExpiryMs: 5 * 60_000,
  maxExpiryMs: 365 * 86_400_000,
} as const;

export interface CreditRequestInput {
  /** Recipient customer (sub). */
  targetSub: string;
  /** Optional workspace/team the credits are scoped to (informational; billing is per-user). */
  targetWorkspace?: string;
  amountMicro: number;
  reason: string;
  /** Mandatory ISO expiry: a pending request past this can't be approved, and issued credits are
   *  reclaimed at this time so expired credits can never be spent. */
  expiresAt: string;
}

export interface CreditRequestRecord extends CreditRequestInput {
  id: string;
  status: CreditRequestStatus;
  requestedBySub: string;
  requestedByEmail: string;
  requestedAt: string;
  approvedBySub?: string;
  approvedByEmail?: string;
  approvedAt?: string;
  rejectedBySub?: string;
  rejectedByEmail?: string;
  rejectedAt?: string;
  decisionReason?: string;
  revokedBySub?: string;
  revokedByEmail?: string;
  revokedAt?: string;
  /** User's lifetimeSpendMicro at allocation, so spend-since can be derived for reclaim. */
  spendBaselineMicro?: number;
  reclaimedMicro?: number;
}

export type ValidationResult = { ok: true } | { ok: false; code: string; message: string };

/** Validates a new credit request. `nowMs` is injected so tests are deterministic. */
export function validateCreditRequest(input: Partial<CreditRequestInput>, nowMs: number): ValidationResult {
  const L = CREDIT_ALLOCATION_LIMITS;
  if (!input.targetSub || typeof input.targetSub !== "string") {
    return { ok: false, code: "TARGET_REQUIRED", message: "A target user is required." };
  }
  const amt = input.amountMicro;
  if (typeof amt !== "number" || !Number.isInteger(amt) || amt < L.minAmountMicro) {
    return { ok: false, code: "AMOUNT_TOO_SMALL", message: `Amount must be at least ${fmt(L.minAmountMicro)}.` };
  }
  if (amt > L.maxAmountMicro) {
    return { ok: false, code: "AMOUNT_TOO_LARGE", message: `A single allocation cannot exceed ${fmt(L.maxAmountMicro)}.` };
  }
  const reason = (input.reason ?? "").trim();
  if (reason.length < L.minReasonLength || reason.length > L.maxReasonLength) {
    return { ok: false, code: "REASON_INVALID", message: `Reason must be ${L.minReasonLength}-${L.maxReasonLength} characters.` };
  }
  if (!input.expiresAt) {
    return { ok: false, code: "EXPIRY_REQUIRED", message: "An expiration date is required." };
  }
  const exp = Date.parse(input.expiresAt);
  if (Number.isNaN(exp)) {
    return { ok: false, code: "EXPIRY_INVALID", message: "The expiration date is not a valid date." };
  }
  if (exp - nowMs < L.minExpiryMs) {
    return { ok: false, code: "EXPIRY_TOO_SOON", message: "The expiration date must be in the future." };
  }
  if (exp - nowMs > L.maxExpiryMs) {
    return { ok: false, code: "EXPIRY_TOO_FAR", message: "The expiration date is too far in the future (max 365 days)." };
  }
  return { ok: true };
}

/**
 * The Four-Eyes rule: an approver must be a different person from the requester. Compared by the
 * immutable Cognito sub, never by email (which can differ in case/alias).
 */
export function isDistinctApprover(requestedBySub: string, approverSub: string): boolean {
  return Boolean(requestedBySub) && Boolean(approverSub) && requestedBySub !== approverSub;
}

/** Whether a request past this instant can still be approved (not expired). */
export function isApprovable(record: Pick<CreditRequestRecord, "status" | "expiresAt">, nowMs: number): ValidationResult {
  if (record.status !== "pending") {
    return { ok: false, code: "NOT_PENDING", message: `This request is ${record.status}, not pending.` };
  }
  if (Date.parse(record.expiresAt) <= nowMs) {
    return { ok: false, code: "REQUEST_EXPIRED", message: "This request has expired and can no longer be approved." };
  }
  return { ok: true };
}

/** Allowed status transitions. The API enforces these with DynamoDB conditions as well. */
const TRANSITIONS: Record<CreditRequestStatus, CreditRequestStatus[]> = {
  pending: ["approved", "rejected", "expired"],
  approved: ["revoked", "expired"],
  rejected: [],
  expired: [],
  revoked: [],
};

export function canTransition(from: CreditRequestStatus, to: CreditRequestStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * How much of an expiring/revoked grant to claw back from the recipient's balance.
 *
 *   unspent  = max(0, grantAmount − spendSinceAllocation)
 *   reclaim  = clamp(unspent, 0, currentBalance)
 *
 * `spendSinceAllocation` = current lifetimeSpendMicro − baseline captured at allocation. This never
 * reclaims more than the grant, never drives the balance negative, and attributes any spend since
 * allocation to the grant first (so topped-up/paid credit is never clawed back). With several
 * overlapping grants this errs toward under-reclaiming, which is the safe, customer-favourable
 * direction.
 */
export function reclaimableMicro(grantAmountMicro: number, spendSinceMicro: number, currentBalanceMicro: number): MicroUsd {
  const unspent = Math.max(0, grantAmountMicro - Math.max(0, spendSinceMicro));
  return Math.max(0, Math.min(unspent, Math.max(0, currentBalanceMicro)));
}

function fmt(micro: number): string {
  return `$${(micro / 1_000_000).toFixed(2)}`;
}
