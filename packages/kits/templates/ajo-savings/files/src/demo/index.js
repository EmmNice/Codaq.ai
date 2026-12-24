// Demo backend for previews: a sample savings group and the same rules as the server.
import { CURRENCY, FREQUENCIES, MAX_MEMBERS, ORGANIZER_FEE_BP } from "../config.js";
import { drawOrder, dueDate, inviteCode, payoutAmount, validateGroup } from "../../shared/ajo-rules.js";
import { isValidNuban } from "../../shared/validation.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";
import { registerPaymentDemo } from "../lib/payments-demo.js";

const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
const weeksAgo = (n) => new Date(Date.now() - n * 7 * 86_400_000).toISOString().slice(0, 10);

const SEED_USERS = [
  { id: "u-ngozi", phone: "+2348000000000", name: "Mama Ngozi" },
  { id: "u-bisi", phone: "+2348011111111", name: "Bisi" },
  { id: "u-kemi", phone: "+2348022222222", name: "Kemi" },
  { id: "u-halima", phone: "+2348033333333", name: "Halima" },
];
const BANK = { bankCode: "011", accountNumber: "0000014579", accountName: "Demo Account" };

export function registerDemo() {
  const auth = registerAuthDemo({ seedUsers: SEED_USERS });
  const groups = demoTable("groups", [
    { id: "g-ogba", name: "Ogba market women", inviteCode: "OGBA2026", organizerId: "u-ngozi", contributionMinor: 500_000, currency: CURRENCY, frequency: "weekly", startDate: weeksAgo(1), membersMax: 6, feeBp: 0, status: "active", currentRound: 2,
      members: SEED_USERS.map((u, i) => ({ userId: u.id, name: u.name, position: i + 1, bank: i === 1 ? BANK : null })),
      contributions: [...SEED_USERS.map((u) => ({ round: 1, userId: u.id, amountMinor: 500_000, method: "cash" })), { round: 2, userId: "u-kemi", amountMinor: 500_000, method: "online" }],
      payouts: [{ round: 1, userId: "u-ngozi", amountMinor: 2_000_000, reference: "TRF-1029" }] },
  ]);
  const me = (token) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    return u;
  };
  const member = (id, token) => {
    const u = me(token);
    const g = groups.get(id);
    if (!g || !g.members.some((m) => m.userId === u.id)) throw demoError(404, "NOT_FOUND", "Group not found.");
    return { u, g };
  };
  const detail = (g, u) => {
    const sum = (xs) => xs.reduce((s, x) => s + x.amountMinor, 0);
    const organizer = g.organizerId === u.id;
    return {
      group: { ...g, members: undefined, contributions: undefined, payouts: undefined, inviteCode: organizer ? g.inviteCode : undefined },
      isOrganizer: organizer,
      members: g.members.map((m) => ({ userId: m.userId, name: m.name, position: m.position, hasBankAccount: Boolean(m.bank), ...(organizer || m.userId === u.id ? { bank: m.bank } : {}) })),
      current: g.status === "active" ? { round: g.currentRound, dueDate: dueDate(g.startDate, g.frequency, g.currentRound, FREQUENCIES), recipient: g.members.find((m) => m.position === g.currentRound)?.userId, paid: g.contributions.filter((c) => c.round === g.currentRound).map((c) => c.userId), payoutMinor: payoutAmount(g.contributionMinor, g.members.length, g.feeBp) } : null,
      contributions: g.contributions,
      payouts: g.payouts,
      ledger: { collectedMinor: sum(g.contributions), paidOutMinor: sum(g.payouts), heldMinor: sum(g.contributions) - sum(g.payouts) },
    };
  };

  demoRoute("GET", "/api/groups", ({ token }) => {
    const u = me(token);
    return { groups: groups.find((g) => g.members.some((m) => m.userId === u.id)).map((g) => detail(g, u).group) };
  });
  demoRoute("POST", "/api/groups", ({ token, body }) => {
    const u = me(token);
    const problems = validateGroup(body, { frequencies: FREQUENCIES, maxMembers: MAX_MEMBERS, today: today() });
    if (!body.displayName) problems.displayName = "Enter your name as members will see it.";
    if (Object.keys(problems).length) throw demoError(400, "VALIDATION_FAILED", "Some details need attention.", problems);
    const g = groups.insert({ id: crypto.randomUUID(), name: body.name, inviteCode: inviteCode(), organizerId: u.id, contributionMinor: body.contributionMinor, currency: CURRENCY, frequency: body.frequency, startDate: body.startDate, membersMax: body.membersMax, feeBp: ORGANIZER_FEE_BP, status: "forming", currentRound: 0, members: [{ userId: u.id, name: body.displayName, position: null, bank: null }], contributions: [], payouts: [] });
    return detail(g, u);
  });
  demoRoute("POST", "/api/groups/join", ({ token, body }) => {
    const u = me(token);
    const g = groups.find((x) => x.inviteCode === String(body.inviteCode ?? "").trim().toUpperCase())[0];
    if (!g) throw demoError(404, "NOT_FOUND", "That invite code isn't valid.");
    if (g.status !== "forming") throw demoError(409, "ALREADY_STARTED", "This group has already started.");
    if (g.members.length >= g.membersMax) throw demoError(409, "GROUP_FULL", "This group is full.");
    if (!g.members.some((m) => m.userId === u.id)) groups.update(g.id, { members: [...g.members, { userId: u.id, name: body.displayName || "Member", position: null, bank: null }] });
    return detail(groups.get(g.id), u);
  });
  demoRoute("GET", "/api/groups/:id", ({ token, params }) => {
    const { u, g } = member(params.id, token);
    return detail(g, u);
  });
  demoRoute("PUT", "/api/groups/:id/bank-account", ({ token, params, body }) => {
    const { u, g } = member(params.id, token);
    if (!isValidNuban(body.accountNumber, body.bankCode) || !body.accountName) throw demoError(400, "VALIDATION_FAILED", "Check your bank details.", { accountNumber: "That account number isn't valid for this bank." });
    groups.update(g.id, { members: g.members.map((m) => (m.userId === u.id ? { ...m, bank: { bankCode: body.bankCode, accountNumber: body.accountNumber, accountName: body.accountName } } : m)) });
    return detail(groups.get(g.id), u);
  });
  demoRoute("POST", "/api/groups/:id/start", ({ token, params }) => {
    const { u, g } = member(params.id, token);
    if (g.organizerId !== u.id) throw demoError(403, "ORGANIZER_ONLY", "Only the organizer can do this.");
    if (g.members.length < 2) throw demoError(409, "TOO_FEW_MEMBERS", "Invite at least one more member first.");
    const order = drawOrder(g.members.map((m) => m.userId));
    groups.update(g.id, { status: "active", currentRound: 1, members: g.members.map((m) => ({ ...m, position: order.indexOf(m.userId) + 1 })) });
    return detail(groups.get(g.id), u);
  });
  demoRoute("POST", "/api/groups/:id/contributions", ({ token, params, body }) => {
    const { u, g } = member(params.id, token);
    if (g.organizerId !== u.id) throw demoError(403, "ORGANIZER_ONLY", "Only the organizer can do this.");
    if (g.contributions.some((c) => c.round === g.currentRound && c.userId === body.userId)) throw demoError(409, "ALREADY_PAID", "This member has already paid for this round.");
    groups.update(g.id, { contributions: [...g.contributions, { round: g.currentRound, userId: body.userId, amountMinor: g.contributionMinor, method: body.method }] });
    return detail(groups.get(g.id), u);
  });
  demoRoute("POST", "/api/groups/:id/payouts", ({ token, params, body }) => {
    const { u, g } = member(params.id, token);
    if (g.organizerId !== u.id) throw demoError(403, "ORGANIZER_ONLY", "Only the organizer can do this.");
    if (!body.reference) throw demoError(400, "VALIDATION_FAILED", "Enter the transfer reference.");
    const paid = g.contributions.filter((c) => c.round === g.currentRound).length;
    if (paid < g.members.length) throw demoError(409, "ROUND_NOT_COMPLETE", `${g.members.length - paid} member(s) haven't paid yet.`);
    const recipient = g.members.find((m) => m.position === g.currentRound);
    if (!recipient.bank) throw demoError(409, "NO_BANK_ACCOUNT", "The recipient hasn't added a bank account yet.");
    const done = g.currentRound >= g.members.length;
    groups.update(g.id, { payouts: [...g.payouts, { round: g.currentRound, userId: recipient.userId, amountMinor: payoutAmount(g.contributionMinor, g.members.length, g.feeBp), reference: body.reference }], currentRound: done ? g.currentRound : g.currentRound + 1, status: done ? "completed" : "active" });
    return detail(groups.get(g.id), u);
  });

  registerPaymentDemo({
    resolveCharge: ({ purposeId, token }) => {
      const [id, round] = String(purposeId).split(".");
      const { u, g } = member(id, token);
      if (Number(round) !== g.currentRound || g.contributions.some((c) => c.round === g.currentRound && c.userId === u.id)) throw demoError(409, "NOT_PAYABLE", "This round isn't open for you.");
      return { amountMinor: g.contributionMinor, currency: g.currency, description: `${g.name}: round ${round}`, userId: u.id };
    },
    onPaid: (p) => {
      const [id, round] = p.purposeId.split(".");
      const g = groups.get(id);
      if (g && !g.contributions.some((c) => c.round === Number(round) && c.userId === p.userId)) groups.update(id, { contributions: [...g.contributions, { round: Number(round), userId: p.userId, amountMinor: g.contributionMinor, method: "online" }] });
    },
  });
}
