// Savings-group rules shared by the server (which enforces them) and the demo backend.
import { multiply, subtract } from "./money.js";

export class AjoError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Payout for a round: every member's contribution, less the organizer's fee (basis points). */
export function payoutAmount(contributionMinor, members, feeBp = 0) {
  const pot = multiply(contributionMinor, members);
  return subtract(pot, Math.floor((pot * feeBp) / 10_000));
}

/** Due date (YYYY-MM-DD) of a round, counting from the start date. Month ends are clamped (31 Jan → 28/29 Feb). */
export function dueDate(startDate, frequency, round, frequencies) {
  const f = frequencies.find((x) => x.id === frequency);
  if (!f) throw new AjoError("INVALID_FREQUENCY", "Choose how often members pay.");
  const [y, m, d] = startDate.split("-").map(Number);
  if (f.days) return new Date(Date.UTC(y, m - 1, d + f.days * (round - 1))).toISOString().slice(0, 10);
  const month = m - 1 + f.months * (round - 1);
  const last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, month, Math.min(d, last))).toISOString().slice(0, 10);
}

/** A fair random order (Fisher-Yates with a cryptographic random source). */
export function drawOrder(ids, random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n) {
  const a = [...ids];
  for (let i = a.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function validateGroup({ name, contributionMinor, frequency, startDate, membersMax }, { frequencies, maxMembers, today }) {
  const problems = {};
  if (typeof name !== "string" || name.trim().length < 2) problems.name = "Give the group a name.";
  if (!Number.isSafeInteger(contributionMinor) || contributionMinor < 10_000) problems.contributionMinor = "The contribution must be at least ₦100.";
  if (!frequencies.some((f) => f.id === frequency)) problems.frequency = "Choose how often members pay.";
  if (typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate < today) problems.startDate = "Choose a start date from today on.";
  if (!Number.isInteger(membersMax) || membersMax < 2 || membersMax > maxMembers) problems.membersMax = `Between 2 and ${maxMembers} members.`;
  return problems;
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const inviteCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ALPHABET[b % ALPHABET.length]).join("");
