"use client";

import { useState } from "react";
import { EMAIL_TOPIC_IDS, EMAIL_TOPICS, notificationPrefs } from "@codaq/core";
import { Alert, cn, Switch } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { notificationsApi, useAgentSound, useDesktopNotify } from "@/lib/notify-prefs";
import { account } from "@/lib/api";
import { Panel } from "./ui";

export function NotificationsSection() {
  const { me, refresh } = useSession();
  const [sound, setSound] = useAgentSound();
  const [desktop, setDesktop] = useDesktopNotify();
  const [prefs, setPrefs] = useState(notificationPrefs(me.notificationPrefs as never));
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const save = async (next: typeof prefs) => {
    const before = prefs;
    setPrefs(next);
    setError(null);
    try {
      await notificationsApi.savePrefs(next);
      await refresh();
    } catch (e) {
      setPrefs(before);
      setError((e as Error).message);
    }
  };
  const row = (title: string, description: string, checked: boolean, onChange: (v: boolean) => void, opts: { disabled?: boolean; indent?: boolean } = {}) => (
    <div className={cn("flex items-start justify-between gap-4 rounded-xl border border-line-soft p-4", opts.indent && "ml-4 sm:ml-6")}>
      <div>
        <p className="text-sm font-medium text-white">{title}</p>
        <p className="mt-0.5 text-xs text-slate">{description}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} disabled={opts.disabled} />
    </div>
  );
  return (
    <>
      <Panel title="Agent notifications" description="On this device. Useful when you switch tabs while the agent works.">
        <div className="space-y-3">
          {row("Agent sound", "Play a sound when the agent needs your response.", sound, setSound)}
          {row("Browser notification", "Show a notification when the agent finishes or needs your response while Codaq is in the background.", desktop, async (v) => {
            if (!v) return setDesktop(false);
            if (typeof Notification === "undefined") return setBlocked(true);
            const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
            if (p === "granted") {
              setBlocked(false);
              setDesktop(true);
            } else setBlocked(true);
          })}
          {blocked && <p className="text-xs text-warning">Your browser is blocking notifications for Codaq. Allow them in the browser&apos;s site settings, then turn this on again.</p>}
        </div>
      </Panel>
      <Panel title="Email notifications" description={`Sent to ${me.email}. Security, sign-in and billing emails are always sent.`}>
        {error && <Alert>{error}</Alert>}
        <div className="space-y-3">
          {row("Product emails", "Your app's build status, recaps and other product updates.", prefs.productEmails, (v) => void save({ ...prefs, productEmails: v }))}
          {row("Agent run complete", "Email me when the agent finishes working on my app, so I can come back and see what was built.", prefs.productEmails && prefs.agentRunEmail, (v) => void save({ ...prefs, agentRunEmail: v }), { disabled: !prefs.productEmails, indent: true })}
          {row("Recap of recent work", "A short email every Sunday with what you built and ideas for next steps.", prefs.productEmails && prefs.recapEmail, (v) => void save({ ...prefs, recapEmail: v }), { disabled: !prefs.productEmails, indent: true })}
        </div>
      </Panel>
      <Panel title="Emails from the Codaq team" description="News, tips and offers. Important emails about your account, billing, security and policy changes are always sent.">
        <div className="space-y-3">
          {row("Promotional emails", "All of the emails below. Turn off to stop every one of them.", prefs.promoEmails, (v) => void save({ ...prefs, promoEmails: v }))}
          {EMAIL_TOPIC_IDS.map((t) => (
            <div key={t}>{row(EMAIL_TOPICS[t].label, EMAIL_TOPICS[t].description, prefs.promoEmails && prefs.topics[t], (v) => void save({ ...prefs, topics: { ...prefs.topics, [t]: v } }), { disabled: !prefs.promoEmails, indent: true })}</div>
          ))}
        </div>
      </Panel>
    </>
  );
}
