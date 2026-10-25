// Savings-group logic. Every rule that protects members' money is checked here on the server:
// only members see a group, only the organizer records cash and payouts, a member contributes once
// per round, and a payout is released only when the round is fully paid.
import { randomUUID } from "node:crypto";
import { CURRENCY, FREQUENCIES, MAX_MEMBERS, ORGANIZER_FEE_BP } from "../../src/config.js";
import { AjoError, drawOrder, dueDate, inviteCode, payoutAmount, validateGroup } from "../../shared/ajo-rules.js";
import { formatMoney } from "../../shared/money.js";
import { cleanText, isValidNuban, NIGERIAN_BANKS } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10); // Lagos date

const toGroup = (r) => ({
  id: r.id,
  name: r.name,
  inviteCode: r.invite_code,
  organizerId: r.organizer_id,
  contributionMinor: toInt(r.contribution_minor),
  currency: r.currency,
  frequency: r.frequency,
  startDate: r.start_date,
  membersMax: Number(r.members_max),
  feeBp: Number(r.fee_bp),
  status: r.status,
  currentRound: Number(r.current_round),
});

async function loadGroup(id) {
  const r = (await query("SELECT * FROM ajo_groups WHERE id = $1", [id]))[0];
  return r ? toGroup(r) : null;
}

/** The group, if the user is a member (otherwise 404: don't reveal that it exists). */
export async function groupForMember(groupId, user) {
  const g = typeof groupId === "string" ? await loadGroup(groupId) : null;
  const m = g && (await query("SELECT 1 FROM ajo_members WHERE group_id = $1 AND user_id = $2", [g.id, user.id]))[0];
  if (!g || !m) throw new HttpError(404, "NOT_FOUND", "Group not found.");
  return g;
}

async function groupForOrganizer(groupId, user) {
  const g = await groupForMember(groupId, user);
  if (g.organizerId !== user.id) throw new HttpError(403, "ORGANIZER_ONLY", "Only the organizer can do this.");
  return g;
}

export async function createGroup(body, user) {
  const input = { name: cleanText(body?.name, 60), contributionMinor: Number(body?.contributionMinor), frequency: body?.frequency, startDate: body?.startDate, membersMax: Number(body?.membersMax) };
  const problems = validateGroup(input, { frequencies: FREQUENCIES, maxMembers: MAX_MEMBERS, today: today() });
  const displayName = cleanText(body?.displayName ?? user.name, 60);
  if (!displayName) problems.displayName = "Enter your name as members will see it.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some details need attention.", problems);
  const id = randomUUID();
  await tx(async (q) => {
    await q(
      `INSERT INTO ajo_groups (id, name, invite_code, organizer_id, contribution_minor, currency, frequency, start_date, members_max, fee_bp, status, current_round, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'forming',0,$11)`,
      [id, input.name, inviteCode(), user.id, input.contributionMinor, CURRENCY, input.frequency, input.startDate, input.membersMax, ORGANIZER_FEE_BP, nowIso()],
    );
    await q("INSERT INTO ajo_members (group_id, user_id, display_name, phone, joined_at) VALUES ($1,$2,$3,$4,$5)", [id, user.id, displayName, user.phone, nowIso()]);
  });
  return groupDetail(id, user);
}

export async function joinGroup(body, user) {
  const code = String(body?.inviteCode ?? "").trim().toUpperCase();
  const displayName = cleanText(body?.displayName ?? user.name, 60);
  if (!displayName) throw new HttpError(400, "VALIDATION_FAILED", "Enter your name.", { displayName: "Enter your name." });
  if (!user.phone) throw new HttpError(400, "PHONE_REQUIRED", "Sign in with your phone number to join a group (reminders come by SMS).");
  const r = (await query("SELECT * FROM ajo_groups WHERE invite_code = $1", [code]))[0];
  if (!r) throw new HttpError(404, "NOT_FOUND", "That invite code isn't valid.");
  const g = toGroup(r);
  if (g.status !== "forming") throw new HttpError(409, "ALREADY_STARTED", "This group has already started.");
  await tx(async (q) => {
    const [{ n }] = await q("SELECT count(*)::int AS n FROM ajo_members WHERE group_id = $1", [g.id]);
    if (Number(n) >= g.membersMax) throw new HttpError(409, "GROUP_FULL", "This group is full.");
    await q("INSERT INTO ajo_members (group_id, user_id, display_name, phone, joined_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [g.id, user.id, displayName, user.phone, nowIso()]);
  });
  return groupDetail(g.id, user);
}

export async function myGroups(user) {
  const rows = await query("SELECT g.* FROM ajo_groups g JOIN ajo_members m ON m.group_id = g.id WHERE m.user_id = $1 ORDER BY g.created_at DESC", [user.id]);
  return rows.map(toGroup).map(({ inviteCode: _c, ...g }) => g);
}

/** Everything a member sees: members in payout order, this round's payments, the ledger. */
export async function groupDetail(groupId, user) {
  const g = await groupForMember(groupId, user);
  const members = (await query("SELECT * FROM ajo_members WHERE group_id = $1 ORDER BY position NULLS LAST, joined_at", [g.id])).map((m) => ({
    userId: m.user_id,
    name: m.display_name,
    position: m.position === null ? null : Number(m.position),
    hasBankAccount: Boolean(m.account_number),
    // Bank details only for the organizer (to send payouts) and the member themselves.
    ...(g.organizerId === user.id || m.user_id === user.id ? { bank: m.account_number ? { bankCode: m.bank_code, accountNumber: m.account_number, accountName: m.account_name } : null } : {}),
  }));
  const contributions = (await query("SELECT * FROM ajo_contributions WHERE group_id = $1 ORDER BY round, created_at", [g.id])).map((c) => ({ round: Number(c.round), userId: c.user_id, amountMinor: toInt(c.amount_minor), method: c.method, at: new Date(c.created_at).toISOString() }));
  const payouts = (await query("SELECT * FROM ajo_payouts WHERE group_id = $1 ORDER BY round", [g.id])).map((p) => ({ round: Number(p.round), userId: p.user_id, amountMinor: toInt(p.amount_minor), reference: p.reference, at: new Date(p.created_at).toISOString() }));
  const collected = contributions.reduce((s, c) => s + c.amountMinor, 0);
  const paidOut = payouts.reduce((s, p) => s + p.amountMinor, 0);
  const round = g.currentRound;
  return {
    group: { ...g, inviteCode: g.organizerId === user.id ? g.inviteCode : undefined },
    members,
    isOrganizer: g.organizerId === user.id,
    current:
      g.status === "active"
        ? {
            round,
            dueDate: dueDate(g.startDate, g.frequency, round, FREQUENCIES),
            recipient: members.find((m) => m.position === round)?.userId ?? null,
            paid: contributions.filter((c) => c.round === round).map((c) => c.userId),
            payoutMinor: payoutAmount(g.contributionMinor, members.length, g.feeBp),
          }
        : null,
    contributions,
    payouts,
    ledger: { collectedMinor: collected, paidOutMinor: paidOut, heldMinor: collected - paidOut },
  };
}

export async function saveBankAccount(groupId, body, user) {
  await groupForMember(groupId, user);
  const bankCode = String(body?.bankCode ?? "");
  const accountNumber = String(body?.accountNumber ?? "").replace(/\s/g, "");
  const accountName = cleanText(body?.accountName, 80);
  const problems = {};
  if (!NIGERIAN_BANKS.some((b) => b.cbnCode === bankCode)) problems.bankCode = "Choose your bank.";
  else if (!isValidNuban(accountNumber, bankCode)) problems.accountNumber = "That account number isn't valid for this bank. Check the 10 digits.";
  if (!accountName) problems.accountName = "Enter the name on the account.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Check your bank details.", problems);
  await query("UPDATE ajo_members SET bank_code = $3, account_number = $4, account_name = $5 WHERE group_id = $1 AND user_id = $2", [groupId, user.id, bankCode, accountNumber, accountName]);
  return groupDetail(groupId, user);
}

/** Organizer starts the group: fixes the payout order (random draw, join order, or a given order). */
export async function startGroup(groupId, body, user) {
  const g = await groupForOrganizer(groupId, user);
  if (g.status !== "forming") throw new HttpError(409, "ALREADY_STARTED", "The group has already started.");
  const ids = (await query("SELECT user_id FROM ajo_members WHERE group_id = $1 ORDER BY joined_at", [g.id])).map((r) => r.user_id);
  if (ids.length < 2) throw new HttpError(409, "TOO_FEW_MEMBERS", "Invite at least one more member first.");
  let order;
  if (Array.isArray(body?.order)) {
    if (body.order.length !== ids.length || new Set(body.order).size !== ids.length || !body.order.every((id) => ids.includes(id))) throw new HttpError(400, "INVALID_ORDER", "The order must list every member once.");
    order = body.order;
  } else order = body?.order === "joined" ? ids : drawOrder(ids);
  await tx(async (q) => {
    const started = await q("UPDATE ajo_groups SET status = 'active', current_round = 1 WHERE id = $1 AND status = 'forming' RETURNING id", [g.id]);
    if (!started.length) throw new HttpError(409, "ALREADY_STARTED", "The group has already started.");
    for (const [i, id] of order.entries()) await q("UPDATE ajo_members SET position = $3 WHERE group_id = $1 AND user_id = $2", [g.id, id, i + 1]);
  });
  return groupDetail(g.id, user);
}

async function addContribution({ group, round, userId, method, reference, recordedBy }) {
  const rows = await query(
    "INSERT INTO ajo_contributions (id, group_id, round, user_id, amount_minor, method, reference, recorded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (group_id, round, user_id) DO NOTHING RETURNING id",
    [randomUUID(), group.id, round, userId, group.contributionMinor, method, reference ?? null, recordedBy, nowIso()],
  );
  return rows.length > 0;
}

/** What a member pays online for the current round (server-side amount; once per round). */
export async function chargeForContribution(purposeId, user) {
  if (!user) throw new HttpError(401, "SIGN_IN_REQUIRED", "Please sign in.");
  const [groupId, roundText] = String(purposeId).split(".");
  const g = await groupForMember(groupId, user);
  const round = Number(roundText);
  if (g.status !== "active" || round !== g.currentRound) throw new HttpError(409, "NOT_PAYABLE", "This round isn't open for payment.");
  const already = (await query("SELECT 1 FROM ajo_contributions WHERE group_id = $1 AND round = $2 AND user_id = $3", [g.id, round, user.id]))[0];
  if (already) throw new HttpError(409, "ALREADY_PAID", "You've already paid for this round.");
  return { amountMinor: g.contributionMinor, currency: g.currency, description: `${g.name}: round ${round}`, phone: user.phone, email: user.email };
}

/** A verified online payment becomes a contribution (once). */
export async function onContributionPaid(payment) {
  if (payment.purpose !== "contribution" || !payment.userId) return;
  const [groupId, roundText] = payment.purposeId.split(".");
  const g = await loadGroup(groupId);
  if (!g) return;
  const added = await addContribution({ group: g, round: Number(roundText), userId: payment.userId, method: "online", reference: payment.reference, recordedBy: payment.userId });
  if (!added) console.log(JSON.stringify({ level: "warn", msg: "duplicate contribution payment: refund it", reference: payment.reference }));
  else await notifyQuietly({ to: payment.customerPhone, template: "contribution_received", data: { group: g.name, amount: formatMoney(g.contributionMinor, g.currency), round: roundText } });
}

/** Organizer records a cash or transfer contribution for a member. */
export async function recordContribution(groupId, body, user) {
  const g = await groupForOrganizer(groupId, user);
  if (g.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "The group hasn't started.");
  const round = Number(body?.round ?? g.currentRound);
  if (round !== g.currentRound) throw new HttpError(409, "WRONG_ROUND", "Contributions are recorded for the current round.");
  if (!["cash", "transfer"].includes(body?.method)) throw new HttpError(400, "VALIDATION_FAILED", "Choose cash or transfer.");
  const member = (await query("SELECT 1 FROM ajo_members WHERE group_id = $1 AND user_id = $2", [g.id, String(body?.userId ?? "")]))[0];
  if (!member) throw new HttpError(404, "NOT_FOUND", "That person isn't in this group.");
  if (!(await addContribution({ group: g, round, userId: body.userId, method: body.method, reference: cleanText(body.reference, 60) || null, recordedBy: user.id }))) throw new HttpError(409, "ALREADY_PAID", "This member has already paid for this round.");
  return groupDetail(g.id, user);
}

/** Organizer records the payout of the current round (after sending the transfer). */
export async function recordPayout(groupId, body, user) {
  const g = await groupForOrganizer(groupId, user);
  const reference = cleanText(body?.reference, 60);
  if (!reference) throw new HttpError(400, "VALIDATION_FAILED", "Enter the transfer reference.", { reference: "Enter the transfer reference." });
  await tx(async (q) => {
    const fresh = toGroup((await q("SELECT * FROM ajo_groups WHERE id = $1", [g.id]))[0]);
    if (fresh.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "The group isn't active.");
    const round = fresh.currentRound;
    const members = await q("SELECT user_id, position, account_number FROM ajo_members WHERE group_id = $1", [g.id]);
    const [{ n }] = await q("SELECT count(*)::int AS n FROM ajo_contributions WHERE group_id = $1 AND round = $2", [g.id, round]);
    if (Number(n) < members.length) throw new HttpError(409, "ROUND_NOT_COMPLETE", `${members.length - Number(n)} member(s) haven't paid for round ${round} yet.`);
    const recipient = members.find((m) => Number(m.position) === round);
    if (!recipient.account_number) throw new HttpError(409, "NO_BANK_ACCOUNT", "The recipient hasn't added a bank account yet.");
    await q("INSERT INTO ajo_payouts (id, group_id, round, user_id, amount_minor, reference, recorded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [
      randomUUID(), g.id, round, recipient.user_id, payoutAmount(fresh.contributionMinor, members.length, fresh.feeBp), reference, user.id, nowIso(),
    ]);
    const done = round >= members.length;
    const moved = await q("UPDATE ajo_groups SET current_round = $2, status = $3 WHERE id = $1 AND current_round = $4 RETURNING id", [g.id, done ? round : round + 1, done ? "completed" : "active", round]);
    if (!moved.length) throw new HttpError(409, "CHANGED", "The group changed meanwhile. Refresh and try again.");
  }).catch((e) => {
    if (e?.code === "23505") throw new HttpError(409, "ALREADY_PAID_OUT", "This round has already been paid out.");
    throw e;
  });
  return groupDetail(g.id, user);
}

/** SMS reminders two days before each due date, once per member per round (run hourly). */
export async function sendReminders() {
  const groups = (await query("SELECT * FROM ajo_groups WHERE status = 'active'")).map(toGroup);
  let sent = 0;
  for (const g of groups) {
    const due = dueDate(g.startDate, g.frequency, g.currentRound, FREQUENCIES);
    const days = (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000;
    if (days < 0 || days > 2) continue;
    const unpaid = await query(
      "SELECT m.user_id, m.phone FROM ajo_members m WHERE m.group_id = $1 AND NOT EXISTS (SELECT 1 FROM ajo_contributions c WHERE c.group_id = m.group_id AND c.round = $2 AND c.user_id = m.user_id)",
      [g.id, g.currentRound],
    );
    for (const m of unpaid) {
      const claimed = await query("INSERT INTO ajo_reminders (id, sent_at) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id", [`${g.id}:${g.currentRound}:${m.user_id}`, nowIso()]);
      if (!claimed.length) continue;
      await notifyQuietly({ to: m.phone, template: "contribution_due", data: { group: g.name, amount: formatMoney(g.contributionMinor, g.currency), date: due } });
      sent++;
    }
  }
  return sent;
}

export { AjoError };
