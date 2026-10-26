import { CircleCheck, ShieldAlert, Stethoscope, Wrench, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatUsd } from "@codaq/core";
import { Button, Text } from "@/components/ui";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { radius, useTheme } from "@/lib/theme";

type Severity = "critical" | "high" | "medium" | "low";
interface Issue {
  severity: Severity;
  category: string;
  title: string;
  explanation: string;
  fix: string;
  file?: string;
  line?: number;
}
interface Report {
  id: string;
  createdAt: string;
  summary: string;
  counts: Record<Severity, number>;
  issues: Issue[];
  notes: string[];
  price: { chargedMicro: number };
}

/** Mobile "Check project": the same paid scan as the web, with severities, fixes and Fix with Codaq. */
export function ProjectCheck({ projectId, open, onClose, onFix }: { projectId: string; open: boolean; onClose: () => void; onFix: (problems: string[], securityOnly: boolean) => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [report, setReport] = useState<Report | null>(null);
  const [maxCharge, setMaxCharge] = useState(500_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const serious = (r: Report) => new Set(r.issues.map((_, i) => i).filter((i) => r.issues[i]!.severity === "critical" || r.issues[i]!.severity === "high"));

  useEffect(() => {
    if (!open) return;
    api<{ reports: Report[]; maxChargeMicro: number }>(`/projects/${projectId}/diagnostics`)
      .then((r) => {
        setMaxCharge(r.maxChargeMicro);
        if (r.reports[0]) {
          setReport(r.reports[0]);
          setSelected(serious(r.reports[0]));
        }
      })
      .catch(() => undefined);
  }, [open, projectId]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ report: Report }>(`/projects/${projectId}/diagnose`, { method: "POST", body: {}, timeoutMs: 40_000 });
      setReport(r.report);
      setSelected(serious(r.report));
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const tone = (s: Severity) => (s === "critical" || s === "high" ? "danger" : s === "medium" ? "warning" : "slate");
  const chosen = report ? report.issues.filter((_, i) => selected.has(i)) : [];
  const securityOnly = chosen.length > 0 && chosen.every((i) => (i.category === "security" || i.category === "dependency") && (i.severity === "critical" || i.severity === "high"));

  return (
    <Modal visible={open} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: t.charcoal, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Stethoscope size={18} color={t.pink} />
            <Text tone="white" weight="600" style={{ fontSize: 17 }}>Check project</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8}>
            <X size={20} color={t.slate2} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <Text tone="slate2" style={{ fontSize: 14, lineHeight: 20 }}>Builds your app, opens it in a real browser and runs a full security scan. Each problem comes with a suggested fix you can send to Codaq.</Text>
          <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>{`Price: what the scan costs Codaq on AWS × 3, usually a few cents and never more than ${formatUsd(maxCharge)}. Taken from your balance as its own line, outside your spending limit.`}</Text>
          <Button title={busy ? "Checking… (up to 30 seconds)" : report ? "Check again" : "Check my project"} busy={busy} onPress={() => void run()} />
          {error ? <Text tone="danger" style={{ fontSize: 14 }}>{error}</Text> : null}
          {report ? (
            <View style={{ gap: 10 }}>
              <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, padding: 14, gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {report.issues.length ? <ShieldAlert size={16} color={report.counts.critical + report.counts.high ? t.danger : t.warning} /> : <CircleCheck size={16} color={t.success} />}
                  <Text tone={report.issues.length ? (report.counts.critical + report.counts.high ? "danger" : "warning") : "success"} weight="600" style={{ fontSize: 14 }}>{report.summary}</Text>
                </View>
                <Text tone="slate" style={{ fontSize: 12 }}>{`${report.counts.critical} critical · ${report.counts.high} high · ${report.counts.medium} medium · ${report.counts.low} low · cost ${formatUsd(report.price.chargedMicro, { precision: 4 })}`}</Text>
              </View>
              {report.issues.map((i, n) => {
                const on = selected.has(n);
                return (
                  <Pressable
                    key={n}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    onPress={() => {
                      const next = new Set(selected);
                      if (on) next.delete(n);
                      else next.add(n);
                      setSelected(next);
                    }}
                    style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: on ? t.pink : t.lineSoft, padding: 12, gap: 3 }}
                  >
                    <Text style={{ fontSize: 14 }}>
                      <Text tone={tone(i.severity)} weight="600" style={{ fontSize: 12 }}>{`${i.severity.toUpperCase()}  `}</Text>
                      <Text tone="white" style={{ fontSize: 14 }}>{i.title}</Text>
                    </Text>
                    {i.file ? <Text mono tone="slate" style={{ fontSize: 11 }}>{`${i.file}${i.line ? `:${i.line}` : ""}`}</Text> : null}
                    <Text tone="slate2" style={{ fontSize: 13 }}>{i.explanation}</Text>
                    <Text tone="slate2" style={{ fontSize: 13 }}>{`Fix: ${i.fix}`}</Text>
                  </Pressable>
                );
              })}
              {report.notes.length ? <Text tone="slate" style={{ fontSize: 11 }}>{`Not fully checked: ${report.notes.join(" ")}`}</Text> : null}
            </View>
          ) : null}
        </ScrollView>
        {report && report.issues.length ? (
          <View style={{ paddingHorizontal: 20, paddingTop: 10, borderTopWidth: 1, borderTopColor: t.lineSoft, gap: 6 }}>
            <Button
              title={`Fix ${chosen.length} with Codaq${securityOnly ? " (free)" : ""}`}
              icon={<Wrench size={14} color="#fff" />}
              disabled={chosen.length === 0}
              onPress={() => onFix(chosen.map((i) => `[${i.severity}] ${i.title}${i.file ? ` (${i.file}${i.line ? `:${i.line}` : ""})` : ""}: ${i.explanation} Suggested fix: ${i.fix}`), securityOnly)}
            />
            <Text tone="slate" style={{ fontSize: 11, textAlign: "center" }}>{securityOnly ? "Serious security problems are fixed for free." : "Codaq fixes them as a normal task, using your AI credit."}</Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}
