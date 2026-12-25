import * as WebBrowser from "expo-web-browser";
import { Check, CreditCard } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { planCreditLine, planFeatures, formatUsd, yearlyPriceMicro, type PlanId } from "@codaq/core";
import { Badge, Page, SectionLabel, Tabs } from "@/components/page";
import { Alert, Button, Card, Text } from "@/components/ui";
import { api } from "@/lib/api";
import { useAppConfig } from "@/lib/app-config";
import { config } from "@/lib/config";
import { useDeviceLayout } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { openLegal } from "@/lib/legal";
import { useMe, useSession } from "@/lib/session";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";
import { showDialog } from "@/components/dialog";

/**
 * Plans & billing: the one place for your plan, subscribing, Pay as you go credit, credits left and
 * history (web: /billing). Settings no longer repeats it; the sidebar's plan card opens this page.
 *
 * Payments: the same Bachs checkout as the web, in a secure browser tab. Card details never reach
 * the app or Codaq. After the tab closes, the app confirms the payment with the server (which
 * checks with Bachs and that the payment belongs to this account) before showing it as paid.
 *
 * Store builds: buying is shown only where config.purchaseLinks is on (EXPO_PUBLIC_PURCHASE_LINKS).
 * Google Play and the App Store require their own billing for digital plans, or an approved
 * alternative-billing program, so the store build keeps it off until that's set up (README).
 */
type PaidPlanId = Exclude<PlanId, "FREE" | "PAYG">;
interface Subscription {
  plan: PaidPlanId;
  planName: string;
  interval: "month" | "year";
  status: "active" | "past_due" | "canceled" | "ended";
  currency: string;
  amountMinor: number;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  nextAttemptAt: string | null;
  card: { brand: string; last4: string; expMonth: number; expYear: number } | null;
}
interface BillingView {
  paymentsEnabled: boolean;
  subscription: Subscription | null;
  payg?: { available: boolean; minUsd: number; maxUsd: number; presetsUsd: number[]; purchasedMicro: number; currency: string };
  status?: string;
}
interface LedgerEntry {
  kind: string;
  amountUsd: number;
  createdAt: string;
  modelId?: string;
}

const date = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${d.getFullYear()}`;
};
/** Minor units (kobo, cents) without Intl, which isn't always available in the app's engine. */
const money = (minor: number, currency: string) => {
  if (currency === "USD") return formatUsd(minor * 10_000);
  const whole = Math.floor(minor / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole}.${String(minor % 100).padStart(2, "0")} ${currency}`;
};
const usd = (micro: number) => formatUsd(micro).replace(/\.00$/, "");

export default function Billing() {
  const t = useTheme();
  const me = useMe();
  const d = useDeviceLayout();
  const cfg = useAppConfig();
  const { refresh } = useSession();
  const [view, setView] = useState<BillingView | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);
  const [yearly, setYearly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [amount, setAmount] = useState("25");
  const amountInit = useRef(false);
  const [spent, setSpent] = useState(0);

  const load = useCallback(async () => {
    const [v, l] = await Promise.all([api<BillingView>("/billing").catch((e: unknown) => (setError(userMessage(e)), null)), api<{ entries: LedgerEntry[] }>("/me/ledger").catch(() => ({ entries: [] }))]);
    if (v) {
      setView(v);
      if (!amountInit.current && v.payg?.presetsUsd.length) {
        amountInit.current = true;
        setAmount(String(v.payg.presetsUsd[1] ?? v.payg.presetsUsd[0]));
      }
    }
    setLedger(l.entries);
    const since = Date.now() - 30 * 86400_000;
    setSpent(l.entries.filter((e) => e.amountUsd < 0 && Date.parse(e.createdAt) >= since).reduce((n, e) => n - e.amountUsd, 0));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the requests resolve
    void load();
  }, [load]);

  const s = view?.subscription ?? null;
  const live = Boolean(s && (s.status === "active" || s.status === "past_due"));
  const canBuy = config.purchaseLinks && Boolean(view?.paymentsEnabled);

  /** Bachs checkout in a browser tab, then confirm with the server. */
  const pay = async (key: string, start: () => Promise<{ url: string; reference: string }>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const { url, reference } = await start();
      await WebBrowser.openBrowserAsync(url, { dismissButtonStyle: "done" });
      setBusy("verify");
      // The webhook may settle it a moment later than the tab closes: check a few times.
      for (let i = 0; i < 4; i++) {
        const v = await api<BillingView>("/billing/verify", { body: { reference } });
        setView(v);
        if (v.status === "success") {
          setNotice("Payment received. Your credit is ready.");
          await Promise.all([refresh(), load()]);
          return;
        }
        if (v.status === "failed") break;
        await new Promise((r) => setTimeout(r, 2500));
      }
      setNotice("No payment was made. If you paid, it will show here within a few minutes.");
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const subscribe = (plan: PaidPlanId) => void pay(plan, () => api("/billing/checkout", { body: { plan, interval: yearly ? "year" : "month" } }));
  const topUp = (amountUsd: number) => void pay("topup", () => api("/billing/topup", { body: { amountUsd } }));

  const act = async (action: "cancel" | "resume" | "card/remove") => {
    setBusy(action);
    setError(null);
    try {
      setView(await api<BillingView>(`/billing/${action}`, { method: "POST" }));
      setNotice(action === "cancel" ? "Renewal cancelled. Your plan stays active until the period ends." : action === "resume" ? "Your plan will renew as usual." : "Card removed.");
      await refresh();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const confirm = (title: string, body: string, yes: string, fn: () => void) => showDialog(title, body, [{ text: "Keep it", style: "cancel" }, { text: yes, style: "destructive", onPress: fn }]);

  const paid = cfg.planOrder.filter((id): id is PaidPlanId => cfg.paidPlans.includes(id) && Boolean(cfg.plans[id]));
  const columns = d.width >= 1000 ? 3 : d.large ? 2 : 1;
  const p = view?.payg;
  const value = Number(amount);
  const amountOk = Boolean(p) && Number.isFinite(value) && value >= (p?.minUsd ?? 0) && value <= (p?.maxUsd ?? 0) && Math.round(value * 100) === value * 100;
  // Round down: $4.99 of $5.00 is 99%, never "100% left". Anything above zero but under 1% says "<1%".
  const share = me.periodCreditsMicro > 0 ? Math.min(100, Math.floor((me.balanceMicro * 100) / me.periodCreditsMicro)) : 0;
  const pctLabel = share === 0 && me.balanceMicro > 0 ? "<1" : String(share);
  const pct = share;
  const spent30 = spent;

  return (
    <Page title="Plans & billing" subtitle={`You're on ${cfg.plans[me.plan]?.name ?? me.plan} with ${formatUsd(me.balanceMicro)} credit left.`} onRefresh={load}>
      {busy === "verify" ? <Alert kind="info">Confirming your payment…</Alert> : null}
      {notice ? <Alert kind="success">{notice}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      {view && config.purchaseLinks && !view.paymentsEnabled ? <Alert kind="info">Paid plans are launching soon. You can keep building with your credit.</Alert> : null}

      {/* Credits */}
      <Card style={{ padding: 20, gap: 12 }}>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text tone="slate" style={{ fontSize: 12 }}>Remaining</Text>
            <Text tone="white" mono style={{ marginTop: 2, fontSize: 22 }}>{formatUsd(me.balanceMicro)}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text tone="slate" style={{ fontSize: 12 }}>Used (30 days)</Text>
            <Text tone="white" mono style={{ marginTop: 2, fontSize: 22 }}>${spent30.toFixed(2)}</Text>
          </View>
        </View>
        {me.periodCreditsMicro > 0 ? (
          <View>
            <View style={{ height: 8, overflow: "hidden", borderRadius: 4, backgroundColor: t.fill }}>
              <View style={{ height: "100%", width: `${pct}%`, borderRadius: 4, backgroundColor: t.pink }} />
            </View>
            <Text tone="slate" style={{ marginTop: 6, fontSize: 12 }}>
              {formatUsd(me.balanceMicro)} of {formatUsd(me.periodCreditsMicro)} left ({pctLabel}%){me.currentPeriodEnd && live ? ` · renews ${date(me.currentPeriodEnd)}` : ""}
            </Text>
          </View>
        ) : null}
      </Card>

      {/* Your subscription */}
      {s && s.status !== "ended" ? (
        <Card style={{ padding: 20, gap: 10 }}>
          <Text tone="slate" style={{ fontSize: 12 }}>Your plan</Text>
          <Text tone="white" weight="600" style={{ fontSize: 18 }}>
            {s.planName} <Text tone="slate" style={{ fontSize: 13 }}>· {money(s.amountMinor, s.currency)} per {s.interval}</Text>
          </Text>
          <Text style={{ fontSize: 14 }}>{!live ? "Ended." : s.cancelAtPeriodEnd ? `Ends on ${date(s.currentPeriodEnd)}. You won't be charged again.` : `Renews on ${date(s.currentPeriodEnd)}.`}</Text>
          {s.card ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <CreditCard size={16} color={t.slate} />
              <Text style={{ fontSize: 13, textTransform: "capitalize" }}>{s.card.brand} •••• {s.card.last4}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>{String(s.card.expMonth).padStart(2, "0")}/{String(s.card.expYear).slice(-2)}</Text>
            </View>
          ) : null}
          {s.status === "past_due" ? <Alert>Your last payment didn&apos;t go through{s.nextAttemptAt ? `. We'll try again on ${date(s.nextAttemptAt)}` : ""}. To use another card, choose your plan below and pay with it.</Alert> : null}
          {live ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {s.cancelAtPeriodEnd ? (
                s.card ? <Button title="Keep my plan" variant="outline" busy={busy === "resume"} disabled={busy !== null} onPress={() => void act("resume")} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} /> : null
              ) : (
                <Button title="Cancel renewal" variant="outline" busy={busy === "cancel"} disabled={busy !== null} onPress={() => confirm("Cancel renewal?", `Your plan stays active until ${date(s.currentPeriodEnd)}, then ends. You won't be charged again.`, "Cancel renewal", () => void act("cancel"))} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
              )}
              {s.card ? <Button title="Remove card" variant="ghost" busy={busy === "card/remove"} disabled={busy !== null} onPress={() => confirm("Remove your card?", "Your plan won't renew; it stays active until the period ends.", "Remove card", () => void act("card/remove"))} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} /> : null}
            </View>
          ) : null}
        </Card>
      ) : null}

      {/* Plans */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 8 }}>
        <SectionLabel style={{ marginTop: 0 }}>Plans</SectionLabel>
        {config.purchaseLinks ? (
          <View style={{ width: 220 }}>
            <Tabs label="Billing period" value={yearly ? "year" : "month"} onChange={(v) => setYearly(v === "year")} options={[{ id: "month", label: "Monthly" }, { id: "year", label: "Yearly −10%" }]} />
          </View>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {paid.map((id) => {
          const plan = cfg.plans[id];
          const current = live && s?.plan === id && s.interval === (yearly ? "year" : "month") && s.status === "active";
          const onPlan = me.plan === id;
          const price = yearly ? yearlyPriceMicro(plan.priceMicro) : plan.priceMicro;
          return (
            <Card key={id} style={{ width: columns === 1 ? "100%" : `${100 / columns - 3}%`, flexGrow: 1, padding: 20, gap: 10, borderColor: onPlan ? `${t.pink}99` : plan.highlighted ? `${t.pink}4d` : t.line, borderWidth: onPlan ? 2 : 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <Text tone="white" weight="600" style={{ fontSize: 18 }}>{plan.name}</Text>
                {onPlan ? <Badge label="Current plan" color={t.pink} bg={t.pinkTint} /> : plan.highlighted ? <Badge label="Popular" color="#fff" bg={t.pink} /> : null}
              </View>
              {config.purchaseLinks ? (
                <View>
                  <Text tone="white" weight="700" style={{ fontSize: 28 }}>
                    {usd(price)}
                    <Text tone="slate" style={{ fontSize: 13 }}>/{yearly ? "year" : "mo"}</Text>
                  </Text>
                  {yearly ? <Text tone="slate" style={{ fontSize: 12 }}>{`Works out at ${formatUsd(Math.round(price / 12))} a month, billed once a year`}</Text> : null}
                </View>
              ) : null}
              <Text tone="pink300" style={{ fontSize: 13 }}>{planCreditLine(id, yearly ? "year" : "month", (m) => formatUsd(m), cfg.plans)}</Text>
              <Text tone="slate" style={{ fontSize: 13 }}>{plan.tagline}</Text>
              <View style={{ gap: 8 }}>
                {planFeatures(id, yearly ? "year" : "month", (m) => formatUsd(m), cfg.plans).map((f) => (
                  <View key={f} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <Check size={16} color={t.pink} style={{ marginTop: 2 }} />
                    <Text style={{ flex: 1, fontSize: 14, lineHeight: 20 }}>{f}</Text>
                  </View>
                ))}
              </View>
              {config.purchaseLinks ? (
                <Button
                  title={current ? "Current plan" : live ? `Switch to ${plan.name}` : `Get ${plan.name}`}
                  variant={plan.highlighted ? "primary" : "outline"}
                  busy={busy === id}
                  disabled={!canBuy || busy !== null || current}
                  onPress={() => subscribe(id)}
                  style={{ marginTop: 6 }}
                />
              ) : null}
            </Card>
          );
        })}
      </View>
      {config.purchaseLinks ? (
        <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
          Payments are secure and your card details never reach Codaq. Your plan renews automatically each {yearly ? "year" : "month"} until you cancel; we never cancel a plan for you. Each renewal replaces unused plan credit. By subscribing you agree to the{" "}
          <Text tone="pink" accessibilityRole="link" onPress={() => void openLegal("billing")} style={{ fontSize: 12 }}>Billing, Subscription and Refund Policy</Text>.
        </Text>
      ) : (
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, padding: 14 }}>
          <Text tone="slate" style={{ fontSize: 13, lineHeight: 19 }}>Plan changes aren&apos;t available in this version of the app. Your plan, credit and workspaces are the same everywhere you sign in.</Text>
        </View>
      )}

      {/* Pay as you go */}
      {config.purchaseLinks && p?.available ? (
        <Card style={{ padding: 20, gap: 12 }}>
          <Text tone="white" weight="600" style={{ fontSize: 16 }}>Pay as you go</Text>
          <Text style={{ fontSize: 14, lineHeight: 20 }}>
            {live ? "Used up this month's credit? Top up here instead of waiting for your plan to renew. Bought credit is used after your plan's credit and never expires." : "Keep building after your plan has ended. Bought credit never expires, and you can choose a plan again at any time."}
          </Text>
          {p.purchasedMicro > 0 ? <Text tone="white" style={{ fontSize: 14 }}>Bought credit left: <Text tone="pink" mono style={{ fontSize: 14 }}>{formatUsd(p.purchasedMicro)}</Text></Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {p.presetsUsd.map((v) => (
              <Pressable key={v} accessibilityRole="radio" accessibilityState={{ checked: value === v }} onPress={() => setAmount(String(v))} style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: value === v ? t.pink : t.line, backgroundColor: value === v ? t.pinkTint : "transparent", paddingHorizontal: 16, paddingVertical: 9 }}>
                <Text tone={value === v ? "white" : "slate2"} style={{ fontSize: 14 }}>${v}</Text>
              </Pressable>
            ))}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, paddingHorizontal: 12 }}>
              <Text style={{ fontSize: 14 }}>$</Text>
              <TextInput value={amount} onChangeText={(v) => setAmount(v.replace(/[^\d.]/g, ""))} keyboardType="decimal-pad" accessibilityLabel="Amount in US dollars" selectionColor={t.pink} style={{ minWidth: 60, paddingVertical: 8, color: t.white, fontFamily: fonts.regular, fontSize: 15 }} />
            </View>
          </View>
          <Button title={`Buy ${amountOk ? `$${value} ` : ""}credit`} busy={busy === "topup"} disabled={!canBuy || !amountOk || busy !== null} onPress={() => topUp(value)} />
          <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>From ${p.minUsd} to ${p.maxUsd} per purchase. You get the dollar amount as credit. Paid once by card, bank transfer, mobile money or another method; nothing renews.</Text>
        </Card>
      ) : null}

      {/* History */}
      <SectionLabel style={{ marginTop: 8 }}>Credit history</SectionLabel>
      <Card style={{ padding: 0 }}>
        {ledger === null ? (
          <Text tone="slate" style={{ padding: 20, fontSize: 14 }}>Loading…</Text>
        ) : ledger.length === 0 ? (
          <Text tone="slate" style={{ padding: 20, fontSize: 14 }}>No activity yet.</Text>
        ) : (
          ledger.slice(0, 30).map((e, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 14, textTransform: "capitalize" }}>{e.kind.replace(/_/g, " ").toLowerCase()}</Text>
                <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{timeAgo(e.createdAt)}{e.modelId ? ` · ${e.modelId}` : ""}</Text>
              </View>
              <Text mono tone={e.amountUsd < 0 ? "slate2" : "success"} style={{ fontSize: 13 }}>{e.amountUsd < 0 ? "−" : "+"}${Math.abs(e.amountUsd).toFixed(4)}</Text>
            </View>
          ))
        )}
      </Card>
    </Page>
  );
}
