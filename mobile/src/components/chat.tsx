import { boardFromTimeline, formatCredits, formatElapsed, MODELS, MODES, specOfPaths, type BoardControlInput, type SpecSummary, type TimelineItem } from "@codaq/core";
import { BuildBoardView, NowDoingBar, PlanEditor, type BoardHandlers } from "./build-board";
import { ModelLogo } from "./model-logo";
import * as Clipboard from "expo-clipboard";
import { timeAgo } from "@/lib/time";
import { ModeSwitch, PlusMenu } from "./plus-menu";
import { SpecBar, SpecCard } from "./spec-card";
import { ArrowDown, ArrowUp, Check, RotateCcw, ChevronDown, ClipboardList, Hammer, CircleCheck, CircleStop, CircleX, FilePen, FilePlus2, GitPullRequest, KeyRound, MessageCircleQuestion, Share2, ShieldAlert, ShieldCheck, Sparkles, Copy } from "lucide-react-native";
import { AttachmentChips, useAttachments } from "@/components/attachments";
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActivityIndicator, Image, KeyboardAvoidingView, type NativeScrollEvent, type NativeSyntheticEvent, Linking, Modal, Pressable, ScrollView, Share, TextInput, View, type ScrollViewInstance } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { projectsApi, type BuildChecks, type Generation, type PhaseInfo, type SecurityReport } from "@/lib/api";
import { config } from "@/lib/config";
import { useSession } from "@/lib/session";
import { VoiceButton } from "@/components/voice-button";
import { fonts, radius, useTheme } from "@/lib/theme";
import { usePlanDefault } from "@/lib/prefs";
import type { Notice, PendingPermission, PendingQuestion, PendingSecret, SentMessage, StreamState } from "@/lib/use-agent";
import { LogoMark } from "./logo";
import { Markdown } from "./markdown";
import { Timeline } from "./timeline";
import { ModelPicker } from "./model-picker";
import { Button, Text } from "./ui";

/** Port of apps/web/src/components/workspace/agent-panel.tsx for one phone pane. */

/** Drops "Upgrade your plan…" style sentences from plan-limit messages (store payment rules). */
export function neutralUpgradeText(text: string): string {
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\b(upgrade|choose a plan|subscribe|buy|purchase)\b/i.test(s))
    .join(" ")
    .trim();
  return kept || "This isn't included in your current plan.";
}

/** Paid plans: the clean layout (quiet user messages, replies on the page, steps folded away). */
/** One clean layout for everyone; Thought/Tools cards and Plan mode are paid. */
function useClean() {
  return true;
}
function usePaid() {
  const { me } = useSession();
  return Boolean(me && me.plan !== "FREE");
}

/** The model a reply used, as builders know it. */
function modelLabel(id?: string): string {
  if (!id) return "Auto";
  const mode = Object.values(MODES).find((m) => m.id === id);
  return mode?.label ?? MODELS[id as keyof typeof MODELS]?.label ?? "Auto";
}

function Turn({ prompt, children, meta }: { prompt: string; children: ReactNode; meta?: string }) {
  const t = useTheme();
  const clean = useClean();
  return (
    <View style={{ gap: 16 }}>
      <View style={{ alignItems: "flex-end" }}>
        <View
          style={
            clean
              ? { maxWidth: "88%", borderRadius: radius.xl, backgroundColor: t.fill, borderWidth: 1, borderColor: t.line, paddingHorizontal: 16, paddingVertical: 10 }
              : { maxWidth: "85%", borderRadius: radius["2xl"], borderBottomRightRadius: 6, backgroundColor: t.pinkTint, borderWidth: 1, borderColor: t.pinkRing, paddingHorizontal: 16, paddingVertical: 10 }
          }
        >
          <Text testID="chat-prompt" selectable selectionColor={`${t.pink}55`} tone="white" style={{ fontSize: 15, lineHeight: 22 }}>{prompt}</Text>
        </View>
        {meta ? <Text tone="slate" style={{ fontSize: 11, marginTop: 4, paddingHorizontal: 4 }}>{meta}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function BuildCheckBadge({ checks }: { checks: BuildChecks }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const { status, errors } = checks.build;
  if (status === "not-applicable") return null;
  if (status === "passed")
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <CircleCheck size={14} color={t.success} />
        <Text tone="success" style={{ fontSize: 12 }}>Checked: the app builds</Text>
      </View>
    );
  return (
    <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: `${t.danger}4d`, backgroundColor: `${t.danger}0f` }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6 }}>
        <CircleX size={14} color={t.danger} />
        <Text style={{ fontSize: 12, color: t.danger, flex: 1 }}>The app didn&apos;t build ({errors.length} problem{errors.length === 1 ? "" : "s"})</Text>
        <ChevronDown size={14} color={t.danger} style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }} />
      </Pressable>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: `${t.danger}33`, paddingHorizontal: 10, paddingVertical: 8, gap: 4 }}>
          {errors.map((e, i) => (
            <Text key={i} selectable selectionColor={`${t.pink}55`} mono style={{ fontSize: 11 }}>{e}</Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

type AnyFinding = { severity?: string; title?: string; message?: string; fix?: string; package?: { name: string; version: string } };

/** Counts from either report shape (chat replies: summary; builds: the security gate's counts). */
function securityCounts(report: SecurityReport): { serious: number; minor: number; findings: AnyFinding[] } {
  const r = report as unknown as { summary?: { high?: number; medium?: number; low?: number }; counts?: { critical?: number; high?: number; medium?: number; low?: number }; findings?: AnyFinding[] };
  const findings = r.findings ?? [];
  if (r.counts) return { serious: (r.counts.critical ?? 0) + (r.counts.high ?? 0), minor: (r.counts.medium ?? 0) + (r.counts.low ?? 0), findings };
  if (r.summary) return { serious: r.summary.high ?? 0, minor: (r.summary.medium ?? 0) + (r.summary.low ?? 0), findings };
  const sev = (f: AnyFinding) => String(f.severity ?? "").toLowerCase();
  return { serious: findings.filter((f) => sev(f) === "high" || sev(f) === "critical").length, minor: findings.filter((f) => sev(f) === "medium" || sev(f) === "low").length, findings };
}

/** The security result in plain words; technical details stay folded away for developers. */
function SecurityBadge({ report }: { report: SecurityReport }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const { serious, minor, findings } = securityCounts(report);
  const details = open ? (
    <View style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, marginTop: 6, paddingTop: 6, gap: 4 }}>
      {findings.slice(0, 10).map((f, i) => (
        <Text key={i} style={{ fontSize: 11 }}>
          <Text weight="600" style={{ fontSize: 11, color: /high|critical/i.test(String(f.severity)) ? t.danger : t.slate }}>{String(f.severity ?? "").toLowerCase()} </Text>
          {f.package ? `${f.package.name} ${f.package.version}` : String(f.title ?? f.message ?? "").split(":")[0]}
          {f.fix ? `: ${f.fix}` : ""}
        </Text>
      ))}
    </View>
  ) : null;
  if (serious === 0)
    return (
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <ShieldCheck size={14} color={t.success} />
          <Text tone="success" style={{ fontSize: 12 }}>Security check passed</Text>
        </View>
        {minor > 0 ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} hitSlop={6}>
            <Text tone="slate" style={{ fontSize: 11 }}>{open ? "Hide" : "Show"} {minor} minor note{minor === 1 ? "" : "s"} for developers</Text>
          </Pressable>
        ) : null}
        {details}
      </View>
    );
  return (
    <View style={{ borderRadius: radius.lg, borderWidth: 1, borderColor: `${t.danger}4d`, backgroundColor: `${t.danger}0f`, padding: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <ShieldAlert size={16} color={t.danger} />
        <Text tone="white" weight="500" style={{ fontSize: 14, flex: 1 }}>{serious} security problem{serious === 1 ? "" : "s"} to fix before publishing</Text>
      </View>
      <Text tone="slate2" style={{ fontSize: 12, marginTop: 4 }}>Ask Codaq to fix {serious === 1 ? "it" : "them"}: security fixes are free.</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} hitSlop={6} style={{ marginTop: 6 }}>
        <Text tone="slate" style={{ fontSize: 11 }}>{open ? "Hide" : "Show"} technical details</Text>
      </Pressable>
      {details}
    </View>
  );
}

/** What the agent is doing, folded into one line; tap to see every step. */
/** Paid plans: what Codaq did, as a "Thought + Tools (N)" card ("Thinking (N)" while running). */
function Steps({ lines, live }: { lines: string[]; clean: boolean; live?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;
  const last = lines[lines.length - 1]!.replace(/^[+!?]\s*/, "");
  const reads = lines.filter((l) => /^(Reading|Searching|Looking|Checking|Testing|Choosing)/i.test(l.replace(/^[+!?]\s*/, ""))).length;
  return (
    <View testID="tools-card" style={{ borderLeftWidth: 2, borderLeftColor: `${t.pink}b3`, backgroundColor: t.fill, borderRadius: radius.lg }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }}>
        <Sparkles size={14} color={t.pink} />
        <Text numberOfLines={1} style={{ fontSize: 13, flex: 1, fontStyle: live ? "italic" : "normal" }}>{live ? last : ""}</Text>
        <Text style={{ fontSize: 12, color: t.pink }}>{live ? `Thinking (${lines.length})` : reads ? `Thought (${reads}) + Tools (${lines.length - reads})` : `Tools (${lines.length})`}</Text>
        <ChevronDown size={14} color={t.pink} style={{ transform: [{ rotate: open ? "0deg" : "-90deg" }] }} />
      </Pressable>
      {open ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: 8, gap: 4 }}>
          {lines.slice(-40).map((line, i) => {
            const failed = line.startsWith("!");
            return (
              <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {failed ? <ShieldAlert size={14} color={t.warning} /> : line.startsWith("?") ? <MessageCircleQuestion size={14} color={t.pink} /> : <Check size={14} color={t.success} />}
                <Text numberOfLines={1} style={{ fontSize: 12.5, flex: 1 }}>{line.replace(/^[+!?]\s*/, "")}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** The graphics a task designed: tap to open full size (save it from there), or share it. */
function DesignsCard({ designs }: { designs: NonNullable<BuildChecks["designs"]> }) {
  const t = useTheme();
  return (
    <View accessibilityLabel="Designs" style={{ gap: 8 }}>
      <Text tone="slate2" style={{ fontSize: 12 }}>{designs.length === 1 ? "Your design" : `Your designs (${designs.length})`}</Text>
      {designs.map((d) => (
        <View key={d.url} style={{ overflow: "hidden", borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian }}>
          <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Open ${d.name} full size`} onPress={() => void WebBrowser.openBrowserAsync(d.url)}>
            <Image source={{ uri: d.url }} accessibilityIgnoresInvertColors style={{ width: "100%", aspectRatio: d.width / d.height, maxHeight: 360 }} resizeMode="contain" />
          </Pressable>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 12, paddingVertical: 8 }}>
            <Text tone="white" numberOfLines={1} style={{ flex: 1, fontSize: 12 }}>{d.name}</Text>
            <Text tone="slate" style={{ fontSize: 11 }}>{d.width}×{d.height}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Share ${d.name}`} hitSlop={8} onPress={() => void Share.share({ message: d.url, url: d.url })} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Share2 size={14} color={t.slate2} />
              <Text tone="slate2" style={{ fontSize: 12 }}>Share</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

function FeatureTestBadge({ results }: { results: { feature: string; works: boolean }[] }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const ok = results.filter((r) => r.works).length;
  const all = ok === results.length;
  return (
    <View style={{ gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {all ? <CircleCheck size={14} color={t.success} /> : <ShieldAlert size={14} color={t.warning} />}
        <Text style={{ fontSize: 12, color: all ? t.success : t.warning }}>{all ? `Tested like a visitor: ${ok} feature${ok === 1 ? "" : "s"} work` : `Tested like a visitor: ${ok} of ${results.length} features work`}</Text>
      </Pressable>
      {open
        ? results.map((r, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 20 }}>
              {r.works ? <Check size={12} color={t.success} /> : <CircleX size={12} color={t.warning} />}
              <Text tone="slate2" style={{ fontSize: 12, flex: 1 }}>{r.feature}</Text>
            </View>
          ))
        : null}
    </View>
  );
}

/** A Plan-mode reply: review it, then build it with one tap. */
/** The steps of a Plan-mode reply ("- step" / "1. step" lines), for editing before the build. */
function planStepLines(plan: string): string[] {
  return plan
    .split("\n")
    .map((l) => l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/)?.[1]?.replace(/\*\*/g, "").trim() ?? "")
    .filter((l) => l.length > 2)
    .slice(0, 20);
}

function PlanCard({ plan, onBuild, onEdit, editable }: { plan: string; onBuild?: (steps?: string[]) => void; onEdit?: () => void; editable?: boolean }) {
  const t = useTheme();
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState<string[] | null>(null);
  const lines = planStepLines(plan);
  return (
    <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
        <ClipboardList size={14} color={t.pink} />
        <Text tone="slate2" weight="500" style={{ fontSize: 12, flex: 1 }}>Plan</Text>
        <Text tone="slate" style={{ fontSize: 11 }}>Nothing is built until you say so</Text>
      </View>
      {editing ? (
        <PlanEditor
          initial={(edited ?? lines).map((title) => ({ title }))}
          saveLabel="Save steps"
          hint="Edit, reorder, add or delete steps. Codaq builds them in this order."
          onCancel={() => setEditing(false)}
          onSave={(steps) => {
            setEdited(steps.map((x) => x.title));
            setEditing(false);
          }}
        />
      ) : edited ? (
        <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 4 }}>
          <Text tone="slate" style={{ fontSize: 11 }}>Steps (edited by you)</Text>
          {edited.map((x, i) => (
            <Text key={i} tone="white" style={{ fontSize: 14 }}>{i + 1}. {x}</Text>
          ))}
        </View>
      ) : (
        <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
          <Markdown text={plan} />
        </View>
      )}
      {(onBuild || onEdit) && !editing ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 14, paddingBottom: 12 }}>
          {onBuild ? <Button title="Build this plan" icon={<Hammer size={14} color="#fff" />} onPress={() => onBuild(edited ?? undefined)} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          {onBuild && editable && lines.length ? <Button title="Edit steps" variant="outline" onPress={() => setEditing(true)} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          {onEdit ? <Button title="Change something" variant="outline" onPress={onEdit} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** Phased build: the plan (Start, auto-continue or ask after each phase, Edit) or a phase's progress. */
function PhaseCard({ info, latest, busy, onStart, onEditPlan, onPauseAfter }: { info: PhaseInfo; latest: boolean; busy: boolean; onStart?: (run: number, mode: "auto" | "ask") => void; onEditPlan?: () => void; onPauseAfter?: () => void }) {
  const t = useTheme();
  const [mode, setMode] = useState<"auto" | "ask">(info.mode ?? "auto");
  const allDone = info.phases.length > 0 && info.phases.every((p) => p.done);
  const runningNext = info.queued && info.next ? info.next.n : undefined;
  const usd = (m?: number) => `$${((m ?? 0) / 1e6).toFixed(2)}`;
  return (
    <View testID={info.kind === "plan" ? "phase-plan" : "phase-progress"} style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
        <ClipboardList size={14} color={t.pink} />
        <Text tone="slate2" weight="500" style={{ fontSize: 12 }}>{info.kind === "plan" ? "Phased build" : `Phase ${info.n} of ${info.total}`}</Text>
        <Text testID="phase-status" tone="slate" numberOfLines={2} style={{ fontSize: 11, flex: 1, textAlign: "right" }}>{info.status}</Text>
      </View>
      <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 6 }}>
        {info.phases.map((p) => {
          const running = runningNext === p.n && !p.done;
          const failed = info.kind === "phase" && info.n === p.n && info.passed === false && !p.done;
          return (
            <View key={p.n} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
              {p.done ? <CircleCheck size={14} color={t.success} style={{ marginTop: 2 }} /> : running ? <ActivityIndicator size="small" color={t.pink} style={{ width: 14, height: 14, transform: [{ scale: 0.7 }] }} /> : failed ? <CircleX size={14} color={t.warning} style={{ marginTop: 2 }} /> : <View style={{ width: 14, height: 14, marginTop: 2, borderRadius: 7, borderWidth: 1, borderColor: t.slate }} />}
              <Text style={{ fontSize: 13, lineHeight: 18, flex: 1 }}>
                <Text weight="600" tone="white" style={{ fontSize: 13 }}>{`${p.n}. ${p.title}`}</Text>
                {p.detail ? <Text tone="slate" style={{ fontSize: 13 }}>{` — ${p.detail}`}</Text> : null}
              </Text>
            </View>
          );
        })}
        {info.kind === "plan" && info.estimate ? <Text tone="slate2" style={{ fontSize: 12, marginTop: 4 }}>{info.estimate.text}</Text> : null}
        {info.kind === "phase" && info.costMicro !== undefined ? <Text tone="slate" style={{ fontSize: 11, marginTop: 4 }}>{`This phase ${usd(info.costMicro)} · project so far ${usd(info.totalMicro)}`}</Text> : null}
      </View>
      {latest && !busy && !allDone && info.next && onStart ? (
        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {(["auto", "ask"] as const).map((m) => (
              <Pressable key={m} accessibilityRole="radio" accessibilityState={{ checked: mode === m }} onPress={() => setMode(m)} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 10, borderRadius: radius.full, borderWidth: 1, borderColor: mode === m ? t.pink : t.line, backgroundColor: mode === m ? t.pinkTint : "transparent" }}>
                <Text tone={mode === m ? "white" : "slate2"} style={{ fontSize: 12 }}>{m === "auto" ? "Auto-continue" : "Ask me after each phase"}</Text>
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button testID="phase-start" title={info.kind === "plan" ? "Start building" : info.passed === false ? `Retry Phase ${info.next.n}` : `Continue to Phase ${info.next.n}`} icon={<Hammer size={14} color="#fff" />} onPress={() => onStart(info.next!.n, mode)} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
            {onEditPlan ? <Button title="Edit the plan" variant="outline" onPress={onEditPlan} style={{ minHeight: 36, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} /> : null}
          </View>
        </View>
      ) : null}
      {latest && busy && info.queued && onPauseAfter ? (
        <View style={{ paddingHorizontal: 14, paddingBottom: 12 }}>
          <Button title="Pause after this phase" variant="outline" icon={<CircleStop size={14} color={t.slate2} />} onPress={onPauseAfter} style={{ minHeight: 34, paddingVertical: 6, alignSelf: "flex-start" }} textStyle={{ fontSize: 12 }} />
        </View>
      ) : null}
    </View>
  );
}

function AgentReply({
  live,
  status,
  plan,
  doneSteps,
  files,
  created,
  writing,
  message,
  activity,
  security,
  checks,
  footer,
  onOpenFile,
  steps,
  timeline,
  boardHandlers,
}: {
  /** The Build Board's actions; a timeline with board events is drawn as the board. */
  boardHandlers?: BoardHandlers;
  /** Saved steps of a finished task (older tasks, before the timeline). */
  steps?: string[];
  /** Narration, reasoning and tools in order (paid plans; the agent's own plan is never shown). */
  timeline?: TimelineItem[];
  live?: boolean;
  status?: string;
  plan: string[];
  doneSteps: number;
  files: string[];
  created: string[];
  writing: string | null;
  message: string;
  activity?: string;
  security?: SecurityReport;
  checks?: BuildChecks;
  footer: ReactNode;
  onOpenFile: (path: string) => void;
}) {
  const t = useTheme();
  const clean = useClean();
  const paid = usePaid();
  const activityLines = (activity ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("<"));
  const board = timeline ? boardFromTimeline(timeline) : null;
  return (
    <View style={clean ? { gap: 6 } : { flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      {clean ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <LogoMark size={16} />
          <Text tone="slate2" weight="500" style={{ fontSize: 12 }}>Codaq</Text>
        </View>
      ) : (
        <LogoMark size={24} style={{ marginTop: 4 }} />
      )}
      <View style={clean ? { gap: 8 } : { flex: 1, minWidth: 0, maxWidth: "92%", gap: 8 }}>
        <View style={clean ? { gap: 12 } : { gap: 12, borderRadius: radius["2xl"], borderTopLeftRadius: 6, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.fill, paddingHorizontal: 16, paddingVertical: 12 }}>
          {live && status ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" color={t.pink} />
              <Text tone="pink" testID="task-status" style={{ fontSize: 14 }}>{status}</Text>
            </View>
          ) : null}
          {/* Narration, then "Thought + Tools" cards (tap a tool for its code, diff or output). Older tasks keep their steps card. */}
          {paid && board ? (
            <BuildBoardView board={board} handlers={boardHandlers ?? { live: false }} />
          ) : paid && timeline?.length ? (
            <Timeline items={timeline} live={live} clean={clean} />
          ) : (
            <>
              {live && paid ? <Steps lines={activityLines} clean={clean} live /> : null}
              {!live && paid && steps?.length ? <Steps lines={steps} clean={clean} /> : null}
            </>
          )}
          {/* No file names or code in the conversation (Details and Code have them). */}
          {message && !board?.summary ? <View testID="chat-reply" collapsable={false}><Markdown text={message} /></View> : null}
          {checks?.build && !board?.summary ? <BuildCheckBadge checks={checks} /> : null}
          {checks?.featureTest?.results.length ? <FeatureTestBadge results={checks.featureTest.results} /> : null}
          {checks?.designs?.length ? <DesignsCard designs={checks.designs} /> : null}
          {security ? <SecurityBadge report={security} /> : null}
        </View>
        {footer ? <View style={{ paddingHorizontal: 4 }}>{footer}</View> : null}
      </View>
    </View>
  );
}

/** The agent asked for an API key: stored encrypted server-side; never shown, logged or kept. */
function SecretBox({ secret, onAnswer }: { secret: PendingSecret; onAnswer: (requestId: string, value: string | null) => void }) {
  const t = useTheme();
  const [value, setValue] = useState("");
  const send = (v: string | null) => {
    onAnswer(secret.requestId, v);
    setValue("");
  };
  return (
    <View testID="secret-box" accessibilityRole="alert" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.pink}66`, backgroundColor: t.pinkTint, padding: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <KeyRound size={16} color={t.pink} />
        <Text tone="white" weight="500" style={{ fontSize: 14 }}>Codaq needs a key: {secret.name}</Text>
      </View>
      <Text style={{ marginTop: 6, fontSize: 14 }}>{secret.description}</Text>
      {secret.link && /^https:\/\//i.test(secret.link) ? (
        <Text tone="pink" accessibilityRole="link" style={{ marginTop: 6, fontSize: 13 }} onPress={() => void Linking.openURL(secret.link!)}>Where to get it ›</Text>
      ) : null}
      <TextInput
        value={value}
        onChangeText={setValue}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        textContentType="none"
        placeholder={secret.name}
        placeholderTextColor={t.slate}
        selectionColor={t.pink}
        accessibilityLabel={`Value for ${secret.name}`}
        style={{ marginTop: 10, minHeight: 44, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, paddingHorizontal: 12, color: t.white, fontFamily: fonts.regular, fontSize: 15 }}
      />
      {secret.error ? <Text tone="danger" style={{ fontSize: 13, marginTop: 6 }}>{secret.error}</Text> : null}
      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <Button title="Save key" busy={secret.sending} disabled={!value.trim()} onPress={() => send(value.trim())} style={{ flex: 1, minHeight: 38 }} textStyle={{ fontSize: 12 }} />
        <Button title="Skip" variant="outline" disabled={secret.sending} onPress={() => send(null)} style={{ flex: 1, minHeight: 38 }} textStyle={{ fontSize: 12 }} />
      </View>
      <Text tone="slate" style={{ fontSize: 11, marginTop: 8 }}>Stored encrypted in this project&apos;s environment variables. Codaq never shows it in the chat.</Text>
    </View>
  );
}

type Change = Awaited<ReturnType<typeof projectsApi.changes>>["changes"][number];

/** Details of a finished task: every step, and what it changed in each file. */
function TaskDetails({ projectId, generation, onClose }: { projectId: string; generation: Generation; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<"steps" | "changes">(generation.steps?.length ? "steps" : "changes");
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    projectsApi.changes(projectId, generation.generationId).then((r) => setChanges(r.changes), () => setChanges([]));
  }, [projectId, generation.generationId]);
  const steps = generation.steps ?? [];
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: t.charcoal, paddingTop: insets.top > 20 ? 12 : insets.top }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
          <View style={{ flex: 1 }}>
            <Text tone="white" weight="600" style={{ fontSize: 16 }}>Details</Text>
            <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{generation.prompt}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10} style={{ padding: 6 }}>
            <CircleX size={20} color={t.slate2} />
          </Pressable>
        </View>
        <View style={{ flexDirection: "row", gap: 6, paddingHorizontal: 12, paddingVertical: 8 }}>
          {(["steps", "changes"] as const).map((id) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)} style={{ borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: tab === id ? t.pinkTint : "transparent" }}>
              <Text tone={tab === id ? "white" : "slate"} style={{ fontSize: 13 }}>{id === "steps" ? `Steps${steps.length ? ` (${steps.length})` : ""}` : `Changes${changes ? ` (${changes.length})` : ""}`}</Text>
            </Pressable>
          ))}
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: insets.bottom + 24 }}>
          {tab === "steps" ? (
            steps.length ? (
              steps.map((line, i) => (
                <View key={i} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                  {line.startsWith("!") ? <ShieldAlert size={14} color={t.warning} /> : line.startsWith("?") ? <MessageCircleQuestion size={14} color={t.pink} /> : <Check size={14} color={line.startsWith("+") ? t.success : t.slate} />}
                  <Text tone="slate2" style={{ fontSize: 13, flex: 1 }}>{line.replace(/^[+!?]\s*/, "")}</Text>
                </View>
              ))
            ) : (
              <Text tone="slate" style={{ fontSize: 13 }}>This task didn&apos;t record its steps.</Text>
            )
          ) : !changes ? (
            <ActivityIndicator color={t.pink} />
          ) : changes.length === 0 ? (
            <Text tone="slate" style={{ fontSize: 13 }}>No file changes were recorded for this task.</Text>
          ) : (
            changes.map((c) => (
              <View key={c.path} style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian, overflow: "hidden" }}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === c.path }} onPress={() => setOpen(open === c.path ? null : c.path)} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }}>
                  {c.status === "created" ? <FilePlus2 size={14} color={t.success} /> : <FilePen size={14} color={c.status === "deleted" ? t.danger : t.slate} />}
                  <Text mono numberOfLines={1} style={{ fontSize: 12, flex: 1 }}>{c.path}</Text>
                  <Text mono style={{ fontSize: 11, color: t.success }}>+{c.added}</Text>
                  <Text mono style={{ fontSize: 11, color: t.danger }}>−{c.removed}</Text>
                </Pressable>
                {open === c.path ? (
                  <ScrollView horizontal style={{ borderTopWidth: 1, borderTopColor: t.lineSoft }}>
                    <View style={{ paddingVertical: 6 }}>
                      {(c.diff || "This file is too large to show here.").split("\n").slice(0, 400).map((l, i) => (
                        <Text key={i} mono style={{ fontSize: 11, lineHeight: 16, paddingHorizontal: 12, color: l[0] === "+" ? t.success : l[0] === "-" ? t.danger : t.slate2, backgroundColor: l[0] === "+" ? `${t.success}14` : l[0] === "-" ? `${t.danger}14` : "transparent" }}>
                          {l === "@@" ? "⋯" : l || " "}
                        </Text>
                      ))}
                    </View>
                  </ScrollView>
                ) : null}
              </View>
            ))
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function Chat({
  generations,
  stream,
  steers,
  notice,
  permission,
  question,
  secret,
  canBuild,
  disabled,
  disabledReason,
  model,
  onModelChange,
  paid,
  planDefault,
  onSend,
  onSteer,
  onStop,
  onDecide,
  onUseCodaqModels,
  onSecret,
  onOpenFile,
  pendingPrompt,
  onPickRepo,
  onBuildPlan,
  onPhaseStart,
  onPhaseMode,
  projectId,
  onStillBroken,
  specs = [],
  onRunSpec,
  board,
  onPreview,
  onPublish,
  onRestore,
}: {
  /** The Build Board (stage capability buildBoard): steering and post-build actions. */
  board?: {
    onControl: (control: BoardControlInput) => void;
    onRevert: (checkpointId: string, live: boolean) => void;
    onRejectEdit: (eventId: string, path: string, live: boolean, g?: Generation) => void;
  };
  onPreview?: () => void;
  onPublish?: () => void;
  /** "Restore" on an earlier reply: the project goes back to that version (as a new version). */
  onRestore?: (g: Generation) => void;
  generations: Generation[];
  stream: StreamState | null;
  steers: SentMessage[];
  notice: Notice | null;
  permission: PendingPermission | null;
  question: PendingQuestion | null;
  secret: PendingSecret | null;
  canBuild: boolean;
  disabled: boolean;
  /** Shown in the message box when it's disabled for a reason the person should know (e.g. Viewer). */
  disabledReason?: string;
  model: string;
  onModelChange: (m: string) => void;
  /** Paid plans get Plan mode (Ask first / Autonomous lives in Settings). */
  paid: boolean;
  /** Plan mode starts on (Settings → AI & agent). */
  planDefault: boolean;
  /** plan: Plan mode (a plan to approve, nothing is changed). spec: Spec mode (requirements, design, tasks). */
  onSend: (prompt: string, plan?: boolean, attachments?: string[], spec?: boolean) => void;
  /** The project's specs (from its files), for the spec cards and the next-task bar. */
  specs?: SpecSummary[];
  /** Runs a spec task (prompt from @codaq/core runTaskPrompt / runAllTasksPrompt). */
  onRunSpec?: (prompt: string) => void;
  onSteer: (text: string) => void;
  onStop: () => void;
  onDecide: (requestId: string, decision: "approved" | "denied", note?: string) => void;
  /** Your own API key was refused: switch to Codaq's models (and retry the last request). */
  onUseCodaqModels?: () => void;
  onSecret: (requestId: string, value: string | null) => void;
  onOpenFile: (path: string) => void;
  /**
   * The first prompt typed on Home, shown as soon as the screen opens. It's sent once the project
   * has loaded; without this the empty "What should we build?" card flashed in between.
   */
  pendingPrompt?: string;
  /** New, empty project: offer to work on a GitHub/GitLab repository instead. */
  onPickRepo?: () => void;
  /** "Build this plan" on a Plan-mode reply. */
  onBuildPlan?: (plan: Generation, steps?: string[]) => void;
  /** Phased build: start, continue or retry phase `run` (auto-continue or ask after each phase). */
  onPhaseStart?: (run: number, mode: "auto" | "ask") => void;
  /** Phased build: switch the next phase boundary between auto and ask. */
  onPhaseMode?: (mode: "auto" | "ask") => void;
  /** Enables Details (steps and changes) on finished tasks. */
  projectId?: string;
  /** After a bug fix: "Still broken" sends Codaq back to find the real cause. */
  onStillBroken?: (g: Generation) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [prompt, setPrompt] = useState("");
  const [, setPlanDefault] = usePlanDefault();
  const [planMode, setPlanModeRaw] = useState(() => paid && planDefault);
  const [specMode, setSpecModeRaw] = useState(false);
  // One or the other: a spec already contains its plan.
  const setPlanMode = (on: boolean) => {
    setPlanModeRaw(on);
    if (on) setSpecModeRaw(false);
  };
  const setSpecMode = (on: boolean) => {
    setSpecModeRaw(on);
    if (on) setPlanModeRaw(false);
  };
  const [details, setDetails] = useState<Generation | null>(null);
  const [fixed, setFixed] = useState<string | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const busy = Boolean(stream);
  const focusInput = useCallback(() => input.current?.focus(), []);
  const liveBoard = board && stream?.timeline ? boardFromTimeline(stream.timeline) : null;
  const handlersFor = (g: Generation | null, latest: boolean): BoardHandlers | undefined => {
    if (!board) return undefined;
    const live = g === null;
    const after = latest && !stream;
    return {
      live,
      onPlanChange: live ? (steps) => board.onControl({ op: "plan", steps }) : undefined,
      onDecide: live ? onDecide : undefined,
      onRevert: live || after ? (id) => board.onRevert(id, live) : undefined,
      onRejectEdit: live || (after && g?.version) ? (id, path) => board.onRejectEdit(id, path, live, g ?? undefined) : undefined,
      onEditFile: onOpenFile,
      ...(after ? { onPreview, onPublish, onContinue: focusInput } : {}),
    };
  };
  const attach = useAttachments();

  // Follow new output only while you're at the bottom. Drag up to read and it stays put (a
  // "Latest" button brings you back); sending a message follows again. Only your own drags count:
  // the follow scroll itself animates through positions that would otherwise read as "scrolled up".
  const follow = useRef(true);
  const dragging = useRef(false);
  const momentum = useRef(false);
  const [away, setAway] = useState(false);
  const toEnd = (animated = true) => scroll.current?.scrollToEnd({ animated });
  const onUserScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!dragging.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const near = contentSize.height - contentOffset.y - layoutMeasurement.height < 80;
    follow.current = near;
    setAway(!near);
  };
  const jumpToLatest = () => {
    follow.current = true;
    setAway(false);
    toEnd();
  };
  useEffect(() => {
    if (!follow.current) return;
    const id = setTimeout(() => toEnd(), 50);
    return () => clearTimeout(id);
  }, [generations.length, stream?.message, stream?.filesWritten.length, stream?.writing, stream?.timeline?.length, steers.length, permission, question, secret, notice]);

  const submit = () => {
    const p = prompt.trim();
    if (!p || disabled || attach.uploading) return;
    if (busy) onSteer(p);
    else {
      onSend(p, paid && planMode && !specMode, attach.ready.length ? attach.ready : undefined, paid && specMode);
      attach.clear();
    }
    // You sent something: show it and follow the reply.
    follow.current = true;
    setAway(false);
    setPrompt("");
  };

  const status = (s: StreamState) =>
    s.stopping
      ? "Stopping…"
      : s.stage === "connecting"
      ? "Connecting…"
      : s.stage === "reconnecting"
        ? "Reconnecting… Codaq keeps working while you're away."
        : s.stage === "routing"
          ? "Reading your request…"
          : s.mode === "chat"
            ? s.message
              ? undefined
              : "Thinking…"
            : s.summarizing
              ? "Wrapping up…"
              : "Working on it…";

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={insets.top + 57}>
      {details && projectId ? <TaskDetails projectId={projectId} generation={details} onClose={() => setDetails(null)} /> : null}
      <View style={{ flex: 1 }}>
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 20, gap: 24 }}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={onUserScroll}
        onScrollBeginDrag={() => {
          dragging.current = true;
        }}
        onScrollEndDrag={(e) => {
          onUserScroll(e);
          // A fling keeps moving and is still yours until it stops; without one, the drag is over.
          setTimeout(() => {
            if (!momentum.current) dragging.current = false;
          }, 120);
        }}
        onMomentumScrollBegin={() => {
          momentum.current = true;
        }}
        onMomentumScrollEnd={(e) => {
          onUserScroll(e);
          momentum.current = false;
          dragging.current = false;
        }}
        // Streamed text and cards grow without a new message: stay pinned while following.
        onContentSizeChange={() => {
          if (follow.current) toEnd(false);
        }}
      >
        {pendingPrompt && !generations.length && !stream ? (
          <Turn prompt={pendingPrompt}>
            <AgentReply live status="Starting…" plan={[]} doneSteps={0} files={[]} created={[]} writing={null} message="" onOpenFile={onOpenFile} footer={null} />
          </Turn>
        ) : null}
        {!pendingPrompt && !generations.length && !stream ? (
          <View style={{ paddingHorizontal: 4, paddingTop: 24 }}>
            <Text tone="white" weight="500" style={{ fontSize: 18 }}>{canBuild ? "What should we build?" : "Plan your app with Codaq"}</Text>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14, lineHeight: 21 }}>
              {canBuild
                ? "Describe the app or the change you want. You'll see the plan, each file as it's written, and the app running in Preview."
                : "Your plan includes chat with Codaq: ask questions and plan your app. The Codaq agent, which writes and fixes the code, isn't included."}
            </Text>
            {onPickRepo ? (
              <Button
                title="Work on a GitHub or GitLab repository"
                variant="outline"
                icon={<GitPullRequest size={14} color={t.white} />}
                onPress={onPickRepo}
                style={{ alignSelf: "flex-start", marginTop: 16, minHeight: 36, paddingVertical: 6, paddingHorizontal: 12 }}
                textStyle={{ fontSize: 12 }}
              />
            ) : null}
          </View>
        ) : null}

        {generations.map((g, gi) => (stream?.generationId === g.generationId ? null : (
          <View key={g.generationId}>
            <Turn prompt={g.prompt} meta={`${paid ? modelLabel(g.model) : "Free"} · ${timeAgo(g.createdAt)}`}>
              {g.intent === "plan" ? (
                <PlanCard
                  plan={g.message}
                  onBuild={gi === generations.length - 1 && !stream && canBuild && onBuildPlan ? (steps) => onBuildPlan(g, steps) : undefined}
                  editable={Boolean(board)}
                  onEdit={gi === generations.length - 1 && !stream ? () => setPrompt("Change the plan: ") : undefined}
                />
              ) : (
              <AgentReply
                plan={g.plan ?? []}
                doneSteps={(g.plan ?? []).length}
                files={g.files ?? []}
                created={g.created ?? []}
                writing={null}
                message={g.message || ((g.files ?? []).length ? "" : "No changes were made.")}
                security={g.security}
                checks={g.checks}
                onOpenFile={onOpenFile}
                steps={g.steps}
                timeline={g.timeline}
                boardHandlers={handlersFor(g, gi === generations.length - 1)}
                footer={<ReplyFooter g={g} onDetails={projectId && ((g.files ?? []).length > 0 || (g.steps?.length ?? 0) > 0) ? () => setDetails(g) : undefined} onRestore={onRestore && gi < generations.length - 1 && g.version && !stream ? () => onRestore(g) : undefined} />}
              />
              )}
              {g.phase && (g.intent === "phase-plan" || g.intent === "phase") ? (
                <PhaseCard info={g.phase} latest={gi === generations.length - 1} busy={Boolean(stream)} onStart={canBuild && onPhaseStart ? onPhaseStart : undefined} onEditPlan={() => setPrompt("Change the phase plan: ")} onPauseAfter={onPhaseMode ? () => onPhaseMode("ask") : undefined} />
              ) : null}
              {g.intent === "spec"
                ? (() => {
                    const spec = specs.find((s) => s.name === specOfPaths(g.files ?? []));
                    const latest = gi === generations.length - 1 && !stream;
                    return spec ? <SpecCard spec={spec} onOpenFile={onOpenFile} onRun={latest && canBuild && onRunSpec ? onRunSpec : undefined} onEdit={latest && paid ? () => (setSpecMode(true), setPrompt(`Change the ${spec.name} spec: `)) : undefined} /> : null;
                  })()
                : null}
              {g.intent === "debug" && gi === generations.length - 1 && !stream && onStillBroken ? (
                fixed === g.generationId ? (
                  <Text tone="success" style={{ fontSize: 12 }}>Great, marked as fixed.</Text>
                ) : (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, padding: 12 }}>
                    <Text tone="slate2" style={{ fontSize: 13, flexBasis: "100%" }}>Try it in Preview. Is the problem gone?</Text>
                    <Button title="Fixed" variant="outline" onPress={() => setFixed(g.generationId)} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                    <Button title="Still broken" onPress={() => onStillBroken(g)} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                  </View>
                )
              ) : null}
            </Turn>
            {/* Accessible 1px marker at the END of the turn (it stays on screen when the chat is scrolled to the latest reply; Android leaves off-screen and plain container Views out of the accessibility tree). Device tests count saved turns by it. */}
            <View testID={`turn-${g.generationId}`} accessible accessibilityLabel={`turn-${g.generationId}`} importantForAccessibility="yes" style={{ width: 1, height: 1 }} />
          </View>
        )))}

        {stream ? (
          <Turn prompt={stream.prompt}>
            <AgentReply
              live
              status={status(stream)}
              plan={stream.plan}
              doneSteps={stream.summarizing ? stream.plan.length : Math.min(stream.filesWritten.length, Math.max(0, stream.plan.length - 1))}
              files={stream.writing ? [...stream.filesWritten, stream.writing] : stream.filesWritten}
              created={stream.created}
              writing={stream.writing}
              message={stream.mode === "chat" ? stream.message : ""}
              activity={stream.mode !== "chat" ? stream.message : ""}
              timeline={stream.timeline}
              boardHandlers={handlersFor(null, true)}
              onOpenFile={onOpenFile}
              footer={null}
            />
            <View testID={`task-stage-${stream.stage}`} accessible accessibilityLabel={`task-stage-${stream.stage}`} style={{ width: 1, height: 1 }} />
            {steers.map((m) => (
              <View key={m.id} style={{ alignItems: "flex-end", gap: 4 }}>
                <View style={{ maxWidth: "85%", borderRadius: radius.xl, backgroundColor: t.fill, borderWidth: 1, borderColor: t.line, paddingHorizontal: 14, paddingVertical: 8 }}>
                  <Text selectable selectionColor={`${t.pink}55`} tone="white" style={{ fontSize: 14 }}>{m.text}</Text>
                </View>
                <Text tone="slate" style={{ fontSize: 11 }}>{m.status === "waiting" ? "Queued: runs when this task finishes" : m.status === "applied" ? "Applied" : m.status === "sent" ? "Codaq will apply this at its next step" : stream.mode === "chat" ? "Will be sent when this reply finishes" : "Sending…"}</Text>
              </View>
            ))}
            {permission && !liveBoard?.waiting.some((e) => e.details?.approval?.requestId === permission.requestId) ? (
              <View accessibilityRole="alert" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: `${t.warning}66`, backgroundColor: `${t.warning}1a`, padding: 14 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <ShieldAlert size={16} color={t.warning} />
                  <Text tone="white" weight="500" style={{ fontSize: 14 }}>Codaq needs your permission</Text>
                </View>
                <Text tone="white" weight="500" style={{ marginTop: 6, fontSize: 14 }}>{permission.title}</Text>
                <Text selectable selectionColor={`${t.pink}55`} style={{ marginTop: 4, fontSize: 14 }}>{permission.detail}</Text>
                <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
                  <Button title="Allow" onPress={() => onDecide(permission.requestId, "approved")} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                  <Button title="Don't allow" variant="outline" onPress={() => onDecide(permission.requestId, "denied")} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                </View>
                <Text tone="slate" style={{ marginTop: 8, fontSize: 11 }}>Codaq is paused on this step. If you don&apos;t answer within a few minutes it skips it and carries on.</Text>
              </View>
            ) : null}
            {secret ? <SecretBox key={secret.requestId} secret={secret} onAnswer={onSecret} /> : null}
            {question ? (
              <View accessibilityRole="alert" style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal2, padding: 14 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <MessageCircleQuestion size={16} color={t.pink} />
                  <Text tone="white" weight="500" style={{ fontSize: 14 }}>Codaq has a question</Text>
                </View>
                <Text selectable selectionColor={`${t.pink}55`} style={{ marginTop: 6, fontSize: 14 }}>{question.question}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
                  {question.options.map((o) => (
                    <Button key={o} title={o} variant="outline" onPress={() => onSteer(o)} style={{ minHeight: 34, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                  ))}
                </View>
                <Text tone="slate" style={{ marginTop: 8, fontSize: 11 }}>Pick an option or type your answer below.</Text>
              </View>
            ) : null}
          </Turn>
        ) : null}

        {notice ? (
          <View
            accessibilityRole="alert"
            style={[
              { borderRadius: radius.xl, borderWidth: 1, padding: 14 },
              notice.kind === "error" && { borderColor: `${t.danger}66`, backgroundColor: `${t.danger}1a` },
              notice.kind === "info" && { borderColor: t.line, backgroundColor: t.charcoal2 },
              notice.kind === "upgrade" && { borderColor: `${t.pink}80`, backgroundColor: t.pinkTint },
            ]}
          >
            <Text selectable selectionColor={`${t.pink}55`} tone={notice.kind === "error" ? "danger" : notice.kind === "upgrade" ? "white" : "slate2"} style={{ fontSize: 14, lineHeight: 20 }}>
              {notice.kind === "upgrade" && !config.purchaseLinks ? neutralUpgradeText(notice.text) : notice.text}
            </Text>
            {notice.action === "use-codaq-models" && onUseCodaqModels ? <Button title="Use Codaq's models and try again" style={{ marginTop: 12, minHeight: 36 }} textStyle={{ fontSize: 12 }} onPress={onUseCodaqModels} /> : null}
            {notice.kind === "upgrade" && config.purchaseLinks ? <Button title="Choose a plan" style={{ marginTop: 12, minHeight: 36 }} textStyle={{ fontSize: 12 }} onPress={() => void Linking.openURL(`${config.siteUrl}/billing`)} /> : null}
          </View>
        ) : null}
      </ScrollView>
      {away ? (
        <Pressable
          testID="jump-to-latest"
          accessibilityRole="button"
          accessibilityLabel="Jump to the latest message"
          onPress={jumpToLatest}
          hitSlop={8}
          style={{ position: "absolute", bottom: 10, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.full, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal2, paddingHorizontal: 14, paddingVertical: 8, elevation: 4, shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } }}
        >
          <ArrowDown size={14} color={t.white} />
          <Text tone="white" style={{ fontSize: 13 }}>{busy ? "Latest" : "Jump to latest"}</Text>
        </Pressable>
      ) : null}
      </View>

      {!busy
        ? (() => {
            // The spec the conversation last worked on, else the first with open tasks; hidden when the latest reply's card offers it.
            const recent = [...generations].reverse().map((g) => specOfPaths(g.files ?? [])).find(Boolean);
            const spec = specs.find((s) => s.name === recent && s.next) ?? specs.find((s) => s.next);
            const last = generations.at(-1);
            if (!spec || (last?.intent === "spec" && specOfPaths(last.files ?? []) === spec.name)) return null;
            return <SpecBar spec={spec} onRun={canBuild && !disabled ? onRunSpec : undefined} onOpen={() => onOpenFile(`${spec.dir}tasks.md`)} />;
          })()
        : null}
      {busy && stream && liveBoard ? (
        <NowDoingBar board={liveBoard} stopping={stream.stopping} onPause={() => board!.onControl({ op: "pause" })} onResume={() => board!.onControl({ op: "resume" })} onStop={onStop} />
      ) : null}
      <View style={{ padding: 12 }}>
        <View style={{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, padding: 10 }}>
          <AttachmentChips items={attach.items} onRemove={attach.remove} />
          <TextInput
            ref={input}
            value={prompt}
            onChangeText={setPrompt}
            editable={!disabled}
            multiline
            maxLength={8000}
            placeholder={disabled && disabledReason ? disabledReason : busy ? (question ? "Type your answer…" : "Message Codaq while it works…") : !canBuild ? "Ask Codaq a question…" : generations.length ? "Ask for a change…" : "Describe your app…"}
            placeholderTextColor={t.slate}
            selectionColor={t.pink}
            accessibilityLabel="Message Codaq"
            style={{ maxHeight: 140, minHeight: 44, paddingHorizontal: 6, paddingVertical: 4, color: t.white, fontFamily: fonts.regular, fontSize: 16, textAlignVertical: "top" }}
          />
          <View style={{ marginTop: 6, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            {/* Shrinks first, so a long model name can never push Stop off a narrow screen. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, overflow: "hidden" }}>
              <PlusMenu
                disabled={disabled}
                onAttach={busy ? undefined : () => void attach.pick()}
                attachDisabled={attach.items.length >= 4}
                onRepo={busy ? undefined : onPickRepo}
              />
              <ModelPicker value={model} onChange={onModelChange} disabled={busy} />
              {paid ? (
                <ModeSwitch
                  mode={specMode ? "spec" : planMode ? "plan" : "build"}
                  disabled={busy || disabled}
                  onChange={(m) => {
                    // Remember the choice so it sticks next time (no snapping back to Plan).
                    if (m === "plan") { setPlanMode(true); setPlanDefault(true); }
                    else if (m === "spec") setSpecMode(true);
                    else { setPlanMode(false); setSpecMode(false); setPlanDefault(false); }
                  }}
                />
              ) : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <VoiceButton disabled={busy} onText={(t) => setPrompt((v) => (v.trim() ? `${v.trim()} ${t}` : t))} />
            {busy ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                {/* With the Build Board, Stop lives in the now-doing bar above: one Stop button, not two. */}
                {prompt.trim() ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Send to Codaq while it works" onPress={submit} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
                    <ArrowUp size={16} color="#fff" />
                  </Pressable>
                ) : null}
                {liveBoard ? null : (
                <Pressable
                  testID="stop-button"
                  accessibilityRole="button"
                  accessibilityLabel={stream?.stopping ? "Stopping" : "Stop"}
                  accessibilityState={{ disabled: Boolean(stream?.stopping), busy: Boolean(stream?.stopping) }}
                  disabled={Boolean(stream?.stopping)}
                  onPress={onStop}
                  hitSlop={10}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, borderRadius: radius.full, backgroundColor: pressed ? t.line : t.fillActive, paddingHorizontal: 14, paddingVertical: 8, opacity: stream?.stopping ? 0.6 : 1 })}
                >
                  {stream?.stopping ? <ActivityIndicator size="small" color={t.white} /> : <CircleStop size={16} color={t.white} />}
                  <Text tone="white" style={{ fontSize: 13 }}>{stream?.stopping ? "Stopping…" : "Stop"}</Text>
                </Pressable>
                )}
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send"
                disabled={!prompt.trim() || disabled}
                onPress={submit}
                style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: prompt.trim() ? t.pink : t.fill, alignItems: "center", justifyContent: "center" }}
              >
                <ArrowUp size={16} color={prompt.trim() ? "#fff" : t.slate} />
              </Pressable>
            )}
            </View>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}


/** Under each reply: "Copy · more ›"; "more" shows credits, time, model and Details. */
function ReplyFooter({ g, onDetails, onRestore }: { g: Generation; onDetails?: () => void; onRestore?: () => void }) {
  const t = useTheme();
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {g.stopped === "balance" ? <Text tone="warning" style={{ fontSize: 12 }}>stopped: out of credit ·</Text> : null}
        {g.stopped === "user" ? <Text tone="slate" style={{ fontSize: 12 }}>stopped ·</Text> : null}
        {g.stopped === "limit" ? <Text tone="warning" style={{ fontSize: 12 }}>hit length limit ·</Text> : null}
        {g.message ? (
          <Pressable testID="reply-copy" accessibilityRole="button" hitSlop={8} onPress={() => void Clipboard.setStringAsync(g.message.replace(/<\/?summary>/g, "").trim()).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {copied ? <Check size={13} color={t.slate} /> : <Copy size={13} color={t.slate} />}
            <Text tone="slate" style={{ fontSize: 12 }}>{copied ? "Copied" : "Copy"}</Text>
          </Pressable>
        ) : null}
        {g.message ? <Text tone="slate" style={{ fontSize: 12 }}>·</Text> : null}
        <Pressable testID="reply-more" accessibilityRole="button" accessibilityState={{ expanded: more }} hitSlop={8} onPress={() => setMore((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Text tone="slate" style={{ fontSize: 12 }}>more</Text>
          <ChevronDown size={13} color={t.slate} style={{ transform: [{ rotate: more ? "0deg" : "-90deg" }] }} />
        </Pressable>
      </View>
      {more ? (
        <View testID="reply-more-panel" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, borderRadius: radius.lg, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.fill, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text testID="usage-line" tone="slate" style={{ fontSize: 12, fontVariant: ["tabular-nums"] }}>Credits used: {formatCredits(g.chargedMicro ?? 0)}</Text>
          {g.latencyMs ? <Text tone="slate" style={{ fontSize: 12 }}>Worked for {formatElapsed(g.latencyMs)}</Text> : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            {g.model && g.model in MODELS ? <ModelLogo name={modelLabel(g.model)} size={16} /> : null}
            <Text tone="slate" style={{ fontSize: 12 }}>{modelLabel(g.model)}</Text>
          </View>
          {onDetails ? (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={onDetails}>
              <Text tone="slate2" style={{ fontSize: 12 }}>Details</Text>
            </Pressable>
          ) : null}
          {onRestore ? (
            <Pressable testID="reply-restore" accessibilityRole="button" hitSlop={8} onPress={onRestore} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <RotateCcw size={12} color={t.slate2} />
              <Text tone="slate2" style={{ fontSize: 12 }}>Restore</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
