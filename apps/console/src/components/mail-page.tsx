"use client";

// Shared by app/(staff)/outreach and app/(staff)/email.

import { useState } from "react";
import { ANNOUNCEMENT_STARTERS, OUTREACH_STARTERS } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, RefreshButton, Table, Td, num, useLoad, when } from "@/components/ui";
import { adminApi, type Channel, type EmailCategory, type OutreachCampaign, type OutreachPreview, type OutreachRecipient, type OutreachSegment } from "@/lib/admin-api";

const PLANS = [
  ["FREE", "Free"],
  ["PAYG", "Pay as you go"],
  ["PRO", "Plus"],
  ["SCALE", "Scale"],
  ["TEAM", "Team"],
] as const;

const STARTER = OUTREACH_STARTERS[0]!;
const ANNOUNCE = ANNOUNCEMENT_STARTERS[0]!;

/**
 * Compose, preview, test and send customer email, for two pages:
 *  - Outreach: a personal plain note from you, from your own verified address
 *  - Email: Codaq's own branded email (announcements, promotions, important notices)
 */
export function MailPage({ channel }: { channel: Channel }) {
  const email = channel === "email";
  const { data, error, loading, refresh } = useLoad(() => adminApi.outreach(channel), [channel]);
  const [subject, setSubject] = useState(email ? ANNOUNCE.subject : STARTER.subject);
  const [body, setBody] = useState(email ? ANNOUNCE.body : STARTER.body);
  const [category, setCategory] = useState<EmailCategory>(email ? ANNOUNCE.category : "tips");
  const [heading, setHeading] = useState(email ? ANNOUNCE.heading : "");
  const [cta, setCta] = useState<{ label: string; url: string }>(email && ANNOUNCE.cta ? ANNOUNCE.cta : { label: "", url: "" });
  const [templateId, setTemplateId] = useState<string | undefined>();
  const [segment, setSegment] = useState<OutreachSegment>({ signedUpMaxDays: 14 });
  const [onlyText, setOnlyText] = useState("");
  const [preview, setPreview] = useState<OutreachPreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const seg = (): OutreachSegment => {
    const only = onlyText.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    return { ...segment, ...(only.length ? { only } : { only: undefined }) };
  };
  const act = async (name: string, f: () => Promise<void>) => {
    setBusy(name);
    setNotice(null);
    try {
      await f();
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const content = () => ({ subject, body, category, ...(email ? { heading: heading || undefined, cta: cta.label && cta.url ? cta : null } : {}) });
  const doPreview = () => act("preview", async () => setPreview(await adminApi.outreachPreview({ ...content(), segment: seg() }, channel)));
  const changed = () => setPreview(null);
  const insert = (v: string) => (setBody((b) => `${b}{{${v}}}`), changed());

  const blocked =
    data &&
    (!data.sender
      ? "You don't have a sender identity yet. A super admin sets it under Senders & access below."
      : !data.sender.verified
        ? `${data.sender.email} isn't verified for sending yet${email ? ": the email domain's DNS records (DKIM) need setting up" : ""}.`
        : !data.policy.postalAddress
          ? "Add the company's postal address in Platform settings > Outreach. Every email's footer needs it."
          : null);

  return (
    <Shell title={email ? "Email" : "Outreach"} actions={<RefreshButton onClick={() => void refresh()} loading={loading} />}>
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && (
          <div className="space-y-4 sm:space-y-6">
            {notice && <Alert kind={notice.kind === "ok" ? "success" : "error"}>{notice.text}</Alert>}
            {blocked && <Alert kind="info">{blocked}</Alert>}
            <p className="text-xs text-slate-2">
              {email
                ? "Codaq's own emails to customers: product news, tips, offers and events (customers can unsubscribe from each topic), and important notices about accounts, billing, security and policy (always delivered, no unsubscribe; super admins only). Branded with the Codaq logo, from the platform address."
                : "Personal notes from you to customers, from your own verified address. Replies come straight to your inbox. For Codaq announcements and promotions, use Email."}
            </p>

            {data.canSend && (
              <Card title="Compose">
                <div className="grid gap-5 p-4 lg:grid-cols-2">
                  <div className="space-y-3">
                    <p className="text-xs text-slate-2">
                      From{" "}
                      <span className="font-mono text-white">{data.sender ? `${data.sender.name} <${data.sender.email}>` : "(no sender yet)"}</span> · replies go to{" "}
                      <span className="font-mono text-white">{data.sender?.replyTo ?? "-"}</span>
                    </p>
                    <label className="block text-xs text-slate-2">
                      Start from
                      <select
                        className={cn(inputClass, "mt-1.5")}
                        value={templateId ?? ""}
                        onChange={(e) => {
                          const t = [...data.templates, ...data.starters].find((x) => x.id === e.target.value);
                          // Starters are a starting point: saving one makes your own template.
                          setTemplateId(t && !t.id.startsWith("starter-") ? t.id : undefined);
                          if (t) {
                            setSubject(t.subject);
                            setBody(t.body);
                            if (t.category) setCategory(t.category);
                            if (email) {
                              setHeading(t.heading ?? "");
                              setCta(t.cta ?? { label: "", url: "" });
                            }
                          }
                          changed();
                        }}
                      >
                        <option value="">Blank / what&apos;s below</option>
                        {data.templates.length > 0 && (
                          <optgroup label="Your templates">
                            {data.templates.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label={email ? "Starter emails" : "Codaq starters"}>
                          {data.starters.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </label>
                    <label className="block text-xs text-slate-2">
                      Kind of email
                      <select className={cn(inputClass, "mt-1.5")} value={category} onChange={(e) => (setCategory(e.target.value as EmailCategory), changed())}>
                        {Object.entries(data.topics).map(([id, t]) => (
                          <option key={id} value={id}>
                            {t.label} (promotional, customers can unsubscribe)
                          </option>
                        ))}
                        {email && (
                          <option value="important" disabled={!data.canSendImportant}>
                            Important notice (always delivered, no unsubscribe){data.canSendImportant ? "" : ": super admins only"}
                          </option>
                        )}
                      </select>
                    </label>
                    {category === "important" && (
                      <p className="rounded-md border border-warning/40 p-2 text-[11px] text-warning">
                        Important notices reach every active customer, even those who unsubscribed. Use them only for account, billing, security and policy news. Marketing wording is refused.
                      </p>
                    )}
                    <label className="block text-xs text-slate-2">
                      Subject
                      <input className={cn(inputClass, "mt-1.5")} value={subject} maxLength={150} onChange={(e) => (setSubject(e.target.value), changed())} />
                    </label>
                    {email && (
                      <label className="block text-xs text-slate-2">
                        Heading (big title in the email; the subject when empty)
                        <input className={cn(inputClass, "mt-1.5")} value={heading} maxLength={120} onChange={(e) => (setHeading(e.target.value), changed())} />
                      </label>
                    )}
                    <label className="block text-xs text-slate-2">
                      {email ? "Message (paragraphs separated by a blank line)" : "Message (plain text, like a personal email)"}
                      <textarea className={cn(inputClass, "mt-1.5 min-h-64 font-mono text-sm")} value={body} maxLength={8000} onChange={(e) => (setBody(e.target.value), changed())} />
                    </label>
                    {email && (
                      <div className="grid grid-cols-2 gap-3">
                        <label className="block text-xs text-slate-2">
                          Button text (optional)
                          <input className={cn(inputClass, "mt-1.5")} value={cta.label} maxLength={40} onChange={(e) => (setCta({ ...cta, label: e.target.value }), changed())} placeholder="Open Codaq" />
                        </label>
                        <label className="block text-xs text-slate-2">
                          Button link
                          <input className={cn(inputClass, "mt-1.5 font-mono")} value={cta.url} maxLength={500} onChange={(e) => (setCta({ ...cta, url: e.target.value }), changed())} placeholder="https://getcodaq.com/…" />
                        </label>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(data.variables).map(([v, label]) => (
                        <button key={v} type="button" title={label} onClick={() => insert(v)} className="rounded-md border border-line-soft px-1.5 py-0.5 font-mono text-[11px] text-slate-2 hover:bg-white/5">
                          {`{{${v}}}`}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate">
                      {"{{first_name|there}}"} uses &quot;there&quot; when a name is missing. Codaq adds {category === "important" ? "the" : "an Unsubscribe link and the"} {data.policy.companyName} address under every email. Each customer gets at most {data.policy.maxPromoPerCustomerPerWeek} promotional emails a week.
                    </p>
                  </div>

                  <div className="space-y-3">
                    <p className="text-xs font-medium text-slate-2">Who gets it</p>
                    <div className="flex flex-wrap gap-3">
                      {PLANS.map(([id, label]) => (
                        <label key={id} className="flex items-center gap-1.5 text-xs text-slate-2">
                          <input
                            type="checkbox"
                            checked={segment.plans?.includes(id) ?? false}
                            onChange={(e) => (setSegment((s) => ({ ...s, plans: e.target.checked ? [...(s.plans ?? []), id] : (s.plans ?? []).filter((p) => p !== id) })), changed())}
                          />
                          {label}
                        </label>
                      ))}
                      <span className="text-[11px] text-slate">(none ticked = every plan)</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {(
                        [
                          ["signedUpMaxDays", "Signed up within (days)"],
                          ["signedUpMinDays", "Signed up at least (days ago)"],
                        ] as const
                      ).map(([k, label]) => (
                        <label key={k} className="block text-xs text-slate-2">
                          {label}
                          <input
                            type="number"
                            min={0}
                            className={cn(inputClass, "mt-1.5 font-mono")}
                            value={segment[k] ?? ""}
                            onChange={(e) => (setSegment((s) => ({ ...s, [k]: e.target.value === "" ? undefined : Number(e.target.value) })), changed())}
                          />
                        </label>
                      ))}
                    </div>
                    <label className="block text-xs text-slate-2">
                      Only these customers (emails or customer IDs, optional)
                      <textarea className={cn(inputClass, "mt-1.5 min-h-16 font-mono text-xs")} value={onlyText} onChange={(e) => (setOnlyText(e.target.value), changed())} placeholder="ada@example.com, cdq_…" />
                    </label>

                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy !== null} onClick={() => void doPreview()} className="rounded-lg border border-line-soft px-3 py-1.5 text-xs text-white hover:bg-white/5 disabled:opacity-50">
                        {busy === "preview" ? "Checking…" : "Preview"}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null || Boolean(blocked)}
                        onClick={() => void act("test", async () => setNotice({ kind: "ok", text: `Test sent to ${(await adminApi.outreachTest(content(), channel)).sentTo}.` }))}
                        className="rounded-lg border border-line-soft px-3 py-1.5 text-xs text-white hover:bg-white/5 disabled:opacity-50"
                      >
                        {busy === "test" ? "Sending…" : "Send me a test"}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          const name = window.prompt("Template name", data.templates.find((t) => t.id === templateId)?.name ?? subject.slice(0, 60));
                          if (name) void act("save", async () => (setTemplateId((await adminApi.outreachSaveTemplate({ ...content(), id: templateId, name }, channel)).id), await refresh(), setNotice({ kind: "ok", text: "Template saved." })));
                        }}
                        className="rounded-lg border border-line-soft px-3 py-1.5 text-xs text-white hover:bg-white/5 disabled:opacity-50"
                      >
                        Save as template
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null || Boolean(blocked) || !preview || preview.problems.length > 0 || preview.blockers.length > 0 || preview.audience.count === 0}
                        onClick={() => setConfirming(true)}
                        className="ml-auto rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                        title={!preview ? "Preview first" : undefined}
                      >
                        {preview ? `Send to ${num(preview.audience.count)}` : "Send"}
                      </button>
                    </div>

                    {preview && (
                      <div className="space-y-3 rounded-lg border border-line-soft p-3 text-xs">
                        {preview.problems.length > 0 && <Alert kind="error">{preview.problems.join(" ")}</Alert>}
                        {preview.blockers.length > 0 && (
                          <div className="rounded-md border border-warning/40 p-2.5 text-warning">
                            <p className="font-medium">Before you can send:</p>
                            <ul className="mt-1 list-disc space-y-0.5 pl-4">
                              {preview.blockers.map((b) => (
                                <li key={b}>{b}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {preview.audience.count === 0 && (
                          <p className="text-slate-2">
                            {preview.audience.customers === 0
                              ? "This environment has no customer accounts yet, so nobody would receive it. Below is how it looks for an example customer."
                              : "No customers match these filters (anyone who unsubscribed or turned off product emails is always left out). Below is how it looks for an example customer."}
                          </p>
                        )}
                        <p className="text-slate-2">
                          Would go to <span className="font-semibold text-white">{num(preview.audience.count)}</span> customer{preview.audience.count === 1 ? "" : "s"} (of {num(preview.audience.customers)})
                          {preview.audience.cappedAt ? ` (capped at ${num(preview.audience.cappedAt)} per campaign; ${num(preview.audience.matched)} match)` : ""}
                          {!preview.audience.complete ? " (counted from the newest 5,000 accounts)" : ""}
                          {Object.keys(preview.audience.excluded).length > 0 &&
                            ` · left out: ${Object.entries(preview.audience.excluded)
                              .map(([k, v]) => `${num(v)} ${k}`)
                              .join(", ")}`}
                        </p>
                        <p className="text-[11px] text-slate">From {preview.from}</p>
                        {preview.samples.map((s) => (
                          <div key={s.to} className="rounded-md bg-obsidian p-3">
                            <p className="text-[11px] text-slate">
                              {s.example ? "Example customer" : `To ${s.to}`} · <span className="text-white">{s.subject}</span>
                            </p>
                            {/* The email as customers see it (sandboxed: no scripts, no links leave the console). */}
                            <iframe title={`Email to ${s.to}`} sandbox="" srcDoc={s.html} className="mt-2 h-[460px] w-full rounded-md border border-line-soft bg-white" />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            )}

            <Card title={`Campaigns (${data.campaigns.length})`}>
              <Table head={["When", "Subject", "Kind", "From", "Status", "Audience", "Sent", "Failed", "Skipped", "Unsubscribed", ""]} empty={data.campaigns.length === 0 && "Nothing sent yet."} minWidth={980}>
                {data.campaigns.map((c) => (
                  <tr key={c.id}>
                    <Td className="text-xs whitespace-nowrap">{when(c.createdAt)}</Td>
                    <Td className="max-w-[260px] truncate text-white">{c.subject}</Td>
                    <Td className="text-xs whitespace-nowrap">{c.category === "important" ? "Important" : (data.topics[c.category ?? "tips"]?.label ?? "Tips and check-ins")}</Td>
                    <Td className="text-xs">{c.createdBy.name}</Td>
                    <Td>
                      <Pill value={c.status} />
                    </Td>
                    <Td mono>{num(c.counts.audience)}</Td>
                    <Td mono>{num(c.counts.sent)}</Td>
                    <Td mono className={c.counts.failed ? "text-danger" : undefined}>
                      {num(c.counts.failed)}
                    </Td>
                    <Td mono>{num(c.counts.skipped)}</Td>
                    <Td mono>{num(c.unsubscribed ?? 0)}</Td>
                    <Td>
                      <button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => setOpen(open === c.id ? null : c.id)}>
                        {open === c.id ? "Hide" : "Details"}
                      </button>
                    </Td>
                  </tr>
                ))}
              </Table>
              {open && <CampaignDetail id={open} channel={channel} onChanged={() => void refresh()} />}
            </Card>

            {!email && data.canManage && <SendersAndAccess onChanged={() => void refresh()} />}

            <ReasonDialog
              open={confirming}
              title={`Send to ${num(preview?.audience.count ?? 0)} customers?`}
              description={`${category === "important" ? "An important notice: it reaches every active customer in this audience, including those who unsubscribed. " : ""}Each customer gets their own copy from ${data.sender?.name} <${data.sender?.email}>. Sending starts now and can be cancelled from Campaigns.`}
              confirmLabel="Send"
              onClose={() => setConfirming(false)}
              onConfirm={async (reason) => {
                const r = await adminApi.outreachSend({ ...content(), templateId, segment: seg(), reason, expectedRecipients: preview!.audience.count }, channel);
                setConfirming(false);
                setPreview(null);
                setNotice({ kind: "ok", text: `Sending to ${num(r.campaign.recipients)} customers. Follow it in Campaigns.` });
                await refresh();
              }}
            />
          </div>
        )}
      </Loading>
    </Shell>
  );
}

function CampaignDetail({ id, channel, onChanged }: { id: string; channel: Channel; onChanged: () => void }) {
  const [filter, setFilter] = useState<string>("");
  const { data, error, refresh } = useLoad(() => adminApi.outreachCampaign(id, filter || undefined, channel), [id, filter], 10_000);
  const [dialog, setDialog] = useState<"retry" | "cancel" | null>(null);
  const c: OutreachCampaign | undefined = data?.campaign;
  return (
    <div className="space-y-3 border-t border-line-soft px-4 py-3 text-xs">
      <ErrorNote error={error} />
      {c && (
        <>
          {c.note && <p className="text-slate">{c.note}</p>}
          <pre className="max-h-48 overflow-auto rounded-md bg-obsidian p-3 font-sans whitespace-pre-wrap text-slate-2">{c.body}</pre>
          <div className="flex flex-wrap items-center gap-2">
            {["", "sent", "failed", "skipped", "queued"].map((s) => (
              <button key={s || "all"} type="button" onClick={() => setFilter(s)} className={cn("rounded-md border border-line-soft px-2 py-0.5", filter === s ? "bg-white/10 text-white" : "text-slate-2")}>
                {s || "all"}
              </button>
            ))}
            {c.counts.failed > 0 && c.status !== "cancelled" && (
              <button type="button" onClick={() => setDialog("retry")} className="ml-auto rounded-md border border-line-soft px-2 py-0.5 text-white hover:bg-white/5">
                Retry failed ({num(c.counts.failed)})
              </button>
            )}
            {!["done", "cancelled", "failed"].includes(c.status) && (
              <button type="button" onClick={() => setDialog("cancel")} className="rounded-md border border-warning/40 px-2 py-0.5 text-warning hover:bg-warning/10">
                Cancel the rest
              </button>
            )}
          </div>
          <Table head={["Recipient", "Status", "Attempts", "Detail", "Updated"]} empty={(data?.recipients.length ?? 0) === 0 && "No recipients in this view."} minWidth={720}>
            {(data?.recipients ?? []).map((r: OutreachRecipient) => (
              <tr key={r.sub}>
                <Td className="font-mono">{r.email}</Td>
                <Td>
                  <Pill value={r.status} />
                </Td>
                <Td mono>{r.attempts}</Td>
                <Td className="max-w-[340px] truncate" title={r.error ?? r.reason ?? r.messageId}>
                  {r.error ?? r.reason ?? (r.messageId ? `id ${r.messageId.slice(0, 18)}…` : "")}
                </Td>
                <Td className="whitespace-nowrap">{when(r.updatedAt)}</Td>
              </tr>
            ))}
          </Table>
        </>
      )}
      <ReasonDialog
        open={dialog !== null}
        title={dialog === "retry" ? "Retry the failed emails?" : "Cancel the rest of this campaign?"}
        description={dialog === "retry" ? "Each failed recipient is tried again. Anyone already sent is never sent twice." : "Emails already sent stay sent; nobody else gets one."}
        confirmLabel={dialog === "retry" ? "Retry" : "Cancel campaign"}
        danger={dialog === "cancel"}
        onClose={() => setDialog(null)}
        onConfirm={async (reason) => {
          if (dialog === "retry") await adminApi.outreachRetry(id, reason, channel);
          else await adminApi.outreachCancel(id, reason, channel);
          setDialog(null);
          await refresh();
          onChanged();
        }}
      />
    </div>
  );
}

function SendersAndAccess({ onChanged }: { onChanged: () => void }) {
  const { data, error, refresh } = useLoad(() => adminApi.outreachStaff(), []);
  const [editing, setEditing] = useState<{ sub: string; name: string; email: string; replyTo: string; grant: boolean } | null>(null);
  const [result, setResult] = useState<string | null>(null);
  return (
    <Card title="Senders & access">
      <ErrorNote error={error} />
      <p className="px-4 pt-3 text-[11px] text-slate">
        Growth admins and super admins can always send. Tick &quot;Can send&quot; to let someone else. Each sender needs a From address on a domain verified for sending; replies go to their own inbox.
      </p>
      {result && <p className="px-4 pt-2 text-xs text-slate-2">{result}</p>}
      <Table head={["Staff member", "Can send", "Sender", "Replies to", ""]} empty={(data?.staff.length ?? 0) === 0 && "No staff profiles."} minWidth={820}>
        {(data?.staff ?? []).map((s) => (
          <tr key={s.sub}>
            <Td>
              <span className="text-white">{s.fullName || s.email}</span>
              <span className="block text-[11px] text-slate">{s.email}</span>
            </Td>
            <Td>{s.outreachGrant ? "Yes" : "By role only"}</Td>
            <Td className="font-mono text-xs">
              {s.outreachSender ? `${s.outreachSender.name} <${s.outreachSender.email}>` : "-"}
              {s.outreachSender && !s.outreachSender.verified && <span className="ml-1 text-warning">not verified</span>}
            </Td>
            <Td className="font-mono text-xs">{s.outreachSender?.replyTo ?? "-"}</Td>
            <Td>
              <button
                type="button"
                className="text-xs text-accent-300 hover:underline"
                onClick={() => setEditing({ sub: s.sub, name: s.outreachSender?.name ?? s.fullName, email: s.outreachSender?.email ?? "", replyTo: s.outreachSender?.replyTo ?? s.email, grant: s.outreachGrant })}
              >
                Edit
              </button>
            </Td>
          </tr>
        ))}
      </Table>
      {editing && (
        <div className="grid gap-3 border-t border-line-soft p-4 sm:grid-cols-3">
          {(
            [
              ["name", "From name"],
              ["email", "From address"],
              ["replyTo", "Replies go to"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="block text-xs text-slate-2">
              {label}
              <input className={cn(inputClass, "mt-1.5")} value={editing[k]} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })} />
            </label>
          ))}
          <label className="flex items-center gap-2 text-xs text-slate-2">
            <input type="checkbox" checked={editing.grant} onChange={(e) => setEditing({ ...editing, grant: e.target.checked })} />
            Can send outreach (on top of their role)
          </label>
          <SaveSender
            editing={editing}
            onDone={async (msg) => {
              setResult(msg);
              setEditing(null);
              await refresh();
              onChanged();
            }}
            onCancel={() => setEditing(null)}
          />
        </div>
      )}
    </Card>
  );
}

function SaveSender({ editing, onDone, onCancel }: { editing: { sub: string; name: string; email: string; replyTo: string; grant: boolean }; onDone: (msg: string) => Promise<void>; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-end gap-2 sm:col-span-2">
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white">
        Save
      </button>
      <button type="button" onClick={onCancel} className="rounded-lg px-3 py-1.5 text-xs text-slate hover:text-white">
        Cancel
      </button>
      <ReasonDialog
        open={open}
        title="Save this sender?"
        description="The change is written to the audit log."
        confirmLabel="Save"
        onClose={() => setOpen(false)}
        onConfirm={async (reason) => {
          const r = await adminApi.outreachSetStaff(editing.sub, { grant: editing.grant, sender: editing.email ? { name: editing.name, email: editing.email, replyTo: editing.replyTo } : null, reason });
          setOpen(false);
          await onDone(r.senderVerified === false ? `Saved, but ${editing.email} isn't verified for sending yet, so this person can't send until it is.` : "Saved.");
        }}
      />
    </div>
  );
}
