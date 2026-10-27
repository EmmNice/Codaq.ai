/**
 * Codaq Ambassador applications (the Community page). One application per account; staff approve
 * or reject it in the console (Community → Ambassadors). The applicant gets an email when they
 * apply and when it's decided.
 *
 *   AMBASSADOR#<sub> / APPLICATION     the application
 *     GSI2PK AMBASSADORS  GSI2SK <updatedAt>#<sub>   → console list, newest first
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { button, escapeHtml, muted, paragraph, renderLayout } from "@codaq/core";
import { z } from "zod";
import { ddb, encodeCursor, nowIso, queryFill } from "./db.js";
import { emailLinks, sendEmail } from "./email.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

export const COMMUNITY_URL = "https://discord.gg/7AzRW26UA";
export type AmbassadorStatus = "pending" | "approved" | "rejected";

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
export const AmbassadorBody = z.object({
  fullName: text(2, 80),
  country: text(2, 60),
  role: z.enum(["developer", "designer", "founder", "student", "creator", "other"]),
  building: text(20, 1500),
  goals: text(20, 1500),
  howCodaqHelps: text(10, 1500),
  whyAmbassador: text(20, 1500),
  community: text(0, 600).optional(),
  hoursPerWeek: z.enum(["1-2", "3-5", "6-10", "10+"]),
  links: z.array(z.string().trim().url().max(300)).max(5).default([]),
  agree: z.literal(true),
});
export type AmbassadorInput = z.infer<typeof AmbassadorBody>;

export interface AmbassadorApplication extends AmbassadorInput {
  sub: string;
  email: string;
  username?: string;
  status: AmbassadorStatus;
  createdAt: string;
  updatedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

const key = (sub: string) => ({ PK: `AMBASSADOR#${sub}`, SK: "APPLICATION" });

function view(i: Record<string, any>): AmbassadorApplication {
  const { PK: _p, SK: _s, GSI2PK: _g, GSI2SK: _k, type: _t, ...rest } = i;
  return rest as AmbassadorApplication;
}

export async function getApplication(sub: string): Promise<AmbassadorApplication | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(sub), ConsistentRead: true }));
  return r.Item ? view(r.Item) : null;
}

/** Applies (or re-applies after a rejection). An approved or pending application can't be replaced. */
export async function submitApplication(sub: string, who: { email: string; username?: string }, input: AmbassadorInput): Promise<AmbassadorApplication & { emailed: boolean }> {
  const existing = await getApplication(sub);
  if (existing && existing.status !== "rejected") {
    throw new HttpError(409, "ALREADY_APPLIED", existing.status === "approved" ? "You're already a Codaq Ambassador." : "Your application is being reviewed. We'll email you soon.");
  }
  const iso = nowIso();
  const item = {
    ...key(sub),
    type: "AMBASSADOR",
    ...input,
    sub,
    email: who.email,
    ...(who.username ? { username: who.username } : {}),
    status: "pending" as AmbassadorStatus,
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
    GSI2PK: "AMBASSADORS",
    GSI2SK: `${iso}#${sub}`,
  };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: item }));
  const links = emailLinks();
  const first = input.fullName.split(" ")[0] ?? input.fullName;
  const sent = await sendEmail({
    to: who.email,
    category: "support",
    idempotencyKey: `ambassador-applied-${sub}-${iso}`,
    content: {
      subject: "We got your Codaq Ambassador application 🎉",
      html: renderLayout({
        preheader: "Thank you for applying to become a Codaq Ambassador.",
        heading: `Thank you, ${escapeHtml(first)}!`,
        links,
        contentHtml: [
          paragraph("We're so happy you want to be a Codaq Ambassador. People like you, who build, share and help others, are what make this community special."),
          paragraph("Our team reads every application personally. We'll get back to you by email soon."),
          paragraph("In the meantime, come and say hello in the community:"),
          button(COMMUNITY_URL, "Join the Codaq community"),
          muted("You can check your application any time on the Ambassadors page."),
        ].join("\n"),
      }),
      text: `Thank you, ${first}!\n\nWe're so happy you want to be a Codaq Ambassador. Our team reads every application personally and will get back to you by email soon.\n\nJoin the community: ${COMMUNITY_URL}\n\nYou can check your application on the Ambassadors page. ${links.appUrl}/ambassadors/apply`,
    },
  }).catch(() => ({ sent: false }));
  return { ...view(item), emailed: sent.sent };
}

export async function listApplications(status?: string, cursor?: string) {
  const valid = status === "pending" || status === "approved" || status === "rejected";
  const r = await queryFill(
    {
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      ...(valid ? { FilterExpression: "#s = :s", ExpressionAttributeNames: { "#s": "status" } } : {}),
      ExpressionAttributeValues: { ":pk": "AMBASSADORS", ...(valid ? { ":s": status } : {}) },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString()) : undefined,
    },
    valid ? 50 : 1,
  );
  return { applications: r.items.map(view), cursor: encodeCursor(r.lastKey) };
}

export const DecisionBody = z.object({ decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(1000).optional(), reason: z.string().trim().min(3).max(500) });

export async function decide(sub: string, staffEmail: string, body: z.infer<typeof DecisionBody>): Promise<AmbassadorApplication> {
  const app = await getApplication(sub);
  if (!app) throw new HttpError(404, "NOT_FOUND", "Application not found.");
  const iso = nowIso();
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(sub),
      UpdateExpression: "SET #s = :s, decidedBy = :by, decidedAt = :at, updatedAt = :at, note = :note, GSI2SK = :gsk",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":s": body.decision, ":by": staffEmail, ":at": iso, ":note": body.note ?? "", ":gsk": `${iso}#${sub}` },
      ReturnValues: "ALL_NEW",
    }),
  );
  const links = emailLinks();
  const first = app.fullName.split(" ")[0] ?? app.fullName;
  const approved = body.decision === "approved";
  await sendEmail({
    to: app.email,
    category: "support",
    idempotencyKey: `ambassador-${body.decision}-${sub}-${iso}`,
    content: {
      subject: approved ? "Welcome, Codaq Ambassador! 🎉" : "About your Codaq Ambassador application",
      html: renderLayout({
        preheader: approved ? "You're now a Codaq Ambassador." : "Thank you for applying to the Codaq Ambassador program.",
        heading: approved ? `Welcome aboard, ${escapeHtml(first)}!` : `Thank you, ${escapeHtml(first)}`,
        links,
        contentHtml: [
          paragraph(
            approved
              ? "You're officially a Codaq Ambassador. We're thrilled to have you with us, and we'll be in touch with next steps shortly."
              : "Thank you for applying. We can't offer you a place in the Ambassador program right now, but we'd love to keep building with you in the community, and you're welcome to apply again later.",
          ),
          ...(body.note ? [paragraph(escapeHtml(body.note).replace(/\n/g, "<br/>"))] : []),
          button(COMMUNITY_URL, "Open the Codaq community"),
        ].join("\n"),
      }),
      text: `${approved ? `Welcome aboard, ${first}! You're officially a Codaq Ambassador.` : `Thank you for applying, ${first}. We can't offer you a place right now, but you're welcome to apply again later.`}\n\n${body.note ?? ""}\n\nCommunity: ${COMMUNITY_URL}`,
    },
  }).catch(() => undefined);
  return view(r.Attributes ?? {});
}
