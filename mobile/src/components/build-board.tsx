/**
 * The Build Board on the phone: the plan, what Codaq is doing now, and every step's work as typed
 * cards (@codaq/core build-board). Same data and actions as the web board, laid out for one column
 * and thumbs: big tap targets, everything wraps (nothing is cut off), details open on tap.
 */
import { formatDuration, plainNow, retryLabel, stepDigest, type BuildBoard, type BuildEvent, type BuildEventStatus, type PlanStep } from "@codaq/core";
import { ArrowDown, ArrowUp, Ban, Check, ChevronRight, Circle, ClipboardList, Eye, FilePen, Flag, Globe, Lightbulb, Minus, Pause, Pencil, Play, Plus, RotateCcw, Rocket, ShieldAlert, Square, SquareTerminal, Trash2, TriangleAlert, Webhook, X } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Image, Pressable, TextInput, View } from "react-native";
import { radius, useTheme } from "@/lib/theme";
import { showDialog } from "./dialog";
import { Markdown } from "./markdown";
import { DetailView } from "./timeline";
import { Button, Text } from "./ui";

export interface BoardHandlers {
  live: boolean;
  onPlanChange?: (steps: { id?: string; title: string }[]) => void;
  onDecide?: (requestId: string, decision: "approved" | "denied", note?: string) => void;
  onRevert?: (checkpointId: string) => void;
  onRejectEdit?: (eventId: string, path: string) => void;
  onEditFile?: (path: string) => void;
  onPreview?: () => void;
  onPublish?: () => void;
  onContinue?: () => void;
}

const STATUS_LABEL: Record<BuildEventStatus, string> = { pending: "Not started", running: "In progress", done: "Done", failed: "Failed", skipped: "Skipped", awaiting_approval: "Waiting for you" };

function StatusIcon({ status, size = 14 }: { status: BuildEventStatus; size?: number }) {
  const t = useTheme();
  if (status === "running") return <ActivityIndicator size="small" color={t.pink} accessibilityLabel="Running" style={{ width: size, height: size, transform: [{ scale: 0.7 }] }} />;
  if (status === "done") return <Check size={size} color={t.success} accessibilityLabel="Done" />;
  if (status === "failed") return <X size={size} color={t.danger} accessibilityLabel="Failed" />;
  if (status === "skipped") return <Minus size={size} color={t.slate} accessibilityLabel="Skipped" />;
  if (status === "awaiting_approval") return <ShieldAlert size={size} color={t.warning} accessibilityLabel="Waiting for you" />;
  return <Circle size={size} color={t.slate} accessibilityLabel="Not started" />;
}

export function isPaused(board: BuildBoard): boolean {
  const last = [...board.events].reverse().find((e) => e.id.startsWith("pause-"));
  return last?.status === "pending";
}

/** Simple by default (like other app builders): steps in plain words; "Show details" for every file, command and test. */
export function BuildBoardView({ board, handlers }: { board: BuildBoard; handlers: BoardHandlers }) {
  const [detailed, setDetailed] = useState(false);
  const loose = board.groups.filter((g) => !g.step).flatMap((g) => g.events);
  const lastLooseError = loose.filter((x) => x.type === "error").at(-1);
  const looseShown = loose.filter((e) => (e.type === "approval_request" && e.status === "awaiting_approval") || (e === lastLooseError && !loose.some((x) => x.timestamp > e.timestamp && x.status === "done" && x.type !== "thinking")));
  return (
    <View style={{ gap: 10 }} testID="build-board">
      {board.plan.length ? <PlanPanel board={board} onChange={handlers.live ? handlers.onPlanChange : undefined} /> : null}
      <Pressable onPress={() => setDetailed((v) => !v)} accessibilityRole="button" accessibilityState={{ selected: detailed }} hitSlop={8} testID="board-details-toggle" style={{ alignSelf: "flex-end", paddingHorizontal: 8, paddingVertical: 4 }}>
        <Text tone="slate" style={{ fontSize: 12 }}>{detailed ? "Hide details" : "Show details"}</Text>
      </Pressable>
      {detailed
        ? board.groups.map((g, i) => (
            <StepGroup key={g.step?.id ?? `loose-${i}`} step={g.step} index={g.step ? board.plan.findIndex((s) => s.id === g.step!.id) : -1} events={g.events} handlers={handlers} />
          ))
        : (
          <View style={{ gap: 8 }}>
            {board.groups
              .filter((g) => g.step)
              .map((g) => (
                <SimpleStep key={g.step!.id} step={g.step!} events={g.events} handlers={handlers} />
              ))}
            {looseShown.map((e) => (
              <EventCard key={e.id} e={e} handlers={handlers} />
            ))}
          </View>
        )}

      {board.summary ? <SummaryCard event={board.summary} handlers={handlers} /> : null}
    </View>
  );
}

function Card({ children, tone, dashed }: { children: ReactNode; tone?: "danger" | "success" | "warning"; dashed?: boolean }) {
  const t = useTheme();
  const c = tone ? t[tone] : null;
  return (
    <View style={{ borderRadius: radius.lg, borderWidth: 1, borderStyle: dashed ? "dashed" : "solid", borderColor: c ? `${c}55` : t.line, backgroundColor: c ? `${c}14` : t.fill, overflow: "hidden" }}>{children}</View>
  );
}

// ── A. Plan ───────────────────────────────────────────────────────────────────────────────────

function PlanPanel({ board, onChange }: { board: BuildBoard; onChange?: (steps: { id?: string; title: string }[]) => void }) {
  const t = useTheme();
  const [editing, setEditing] = useState(false);
  return (
    <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, overflow: "hidden" }} testID="board-plan">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
        <ClipboardList size={14} color={t.pink} />
        <Text tone="slate2" weight="500" style={{ fontSize: 12 }}>Plan</Text>
        <Text tone="slate" style={{ fontSize: 12 }}>
          {board.counts.done}/{board.counts.total}
        </Text>
        {board.planEditedBy === "user" ? <Text tone="slate" style={{ fontSize: 10 }}>· edited by you</Text> : null}
        <View style={{ flex: 1 }} />
        {onChange && !editing ? (
          <Pressable onPress={() => setEditing(true)} accessibilityRole="button" hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4 }}>
            <Pencil size={12} color={t.white} />
            <Text tone="white" style={{ fontSize: 12 }}>Edit plan</Text>
          </Pressable>
        ) : null}
      </View>
      {editing ? (
        <PlanEditor
          initial={board.plan}
          saveLabel="Update plan"
          hint="Codaq picks up the new plan at its next step. Finished steps stay finished."
          onCancel={() => setEditing(false)}
          onSave={(steps) => {
            onChange?.(steps);
            setEditing(false);
          }}
        />
      ) : (
        <View style={{ padding: 8, gap: 2 }}>
          {board.plan.map((s, i) => (
            <View key={s.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 6, paddingVertical: 5, borderRadius: radius.lg, backgroundColor: s.status === "running" ? t.pinkTint : "transparent" }}>
              <View style={{ marginTop: 3 }}>
                <StatusIcon status={s.status} />
              </View>
              <Text tone="slate" style={{ fontSize: 13, width: 18, textAlign: "right" }}>{i + 1}.</Text>
              <Text tone={s.status === "done" || s.status === "skipped" ? "slate2" : "white"} style={{ fontSize: 14, flex: 1, textDecorationLine: s.status === "skipped" ? "line-through" : "none" }}>{s.title}</Text>
              {s.status !== "pending" && s.status !== "done" ? <Text tone="slate" style={{ fontSize: 11, marginTop: 2 }}>{STATUS_LABEL[s.status]}</Text> : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function PlanEditor({ initial, onSave, onCancel, saveLabel, hint }: { initial: { id?: string; title: string; status?: BuildEventStatus }[]; onSave: (steps: { id?: string; title: string }[]) => void; onCancel: () => void; saveLabel: string; hint?: string }) {
  const t = useTheme();
  const [draft, setDraft] = useState(() => initial.map((s, i) => ({ ...s, key: s.id ?? `k${i}` })));
  const [seq, setSeq] = useState(0);
  const move = (i: number, d: -1 | 1) =>
    setDraft((cur) => {
      const j = i + d;
      if (j < 0 || j >= cur.length) return cur;
      const next = [...cur];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const steps = draft.map((s) => ({ ...(s.id ? { id: s.id } : {}), title: s.title.trim() })).filter((s) => s.title.length >= 2);
  const icon = (label: string, onPress: () => void, disabled: boolean, node: ReactNode) => (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={4} style={{ width: 34, height: 38, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.3 : 1 }}>
      {node}
    </Pressable>
  );
  return (
    <View style={{ padding: 10, gap: 6 }} testID="plan-editor">
      {draft.map((s, i) => (
        <View key={s.key} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Text tone="slate" style={{ fontSize: 13, width: 20 }}>{i + 1}.</Text>
          <TextInput
            value={s.title}
            onChangeText={(v) => setDraft((cur) => cur.map((x, k) => (k === i ? { ...x, title: v } : x)))}
            accessibilityLabel={`Step ${i + 1}`}
            placeholder="Describe the step"
            placeholderTextColor={t.slate}
            multiline
            style={{ flex: 1, minHeight: 38, borderWidth: 1, borderColor: t.line, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 8, color: t.white, fontSize: 14, backgroundColor: t.obsidian }}
          />
          {icon("Move up", () => move(i, -1), i === 0, <ArrowUp size={16} color={t.slate2} />)}
          {icon("Move down", () => move(i, 1), i === draft.length - 1, <ArrowDown size={16} color={t.slate2} />)}
          {icon("Delete step", () => setDraft((cur) => cur.filter((_, k) => k !== i)), s.status === "done" || draft.length === 1, <Trash2 size={16} color={t.slate2} />)}
        </View>
      ))}
      <Pressable
        onPress={() => {
          setSeq((n) => n + 1);
          setDraft((cur) => [...cur, { title: "", key: `new-${seq}` }]);
        }}
        accessibilityRole="button"
        style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8 }}
      >
        <Plus size={14} color={t.white} />
        <Text tone="white" style={{ fontSize: 13 }}>Add step</Text>
      </Pressable>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button title="Cancel" variant="outline" onPress={onCancel} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
        <Button title={saveLabel} onPress={() => steps.length && onSave(steps)} disabled={!steps.length} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
      </View>
      {hint ? <Text tone="slate" style={{ fontSize: 11 }}>{hint}</Text> : null}
    </View>
  );
}

// ── B. Now doing ──────────────────────────────────────────────────────────────────────────────

export function NowDoingBar({ board, stopping, onPause, onResume, onStop }: { board: BuildBoard; stopping?: boolean; onPause: () => void; onResume: () => void; onStop: () => void }) {
  const t = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const [shownAt] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const paused = isPaused(board);
  const current = board.now;
  const step = board.currentStep;
  const title = stopping ? "Stopping" : paused ? "Paused. Codaq waits until you resume." : plainNow(current, step);
  // One timer: how long this build has been running (from its first event, never in the future).
  const first = board.startedAt ? Date.parse(board.startedAt) : shownAt;
  const startedAt = Number.isFinite(first) && first <= now ? first : shownAt;
  return (
    <View style={{ marginHorizontal: 12, marginBottom: 4, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal2, paddingHorizontal: 12, paddingVertical: 8, gap: 6 }} accessibilityLiveRegion="polite" testID="now-doing">
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ marginTop: 2 }}>{paused ? <Pause size={14} color={t.warning} /> : <ActivityIndicator size="small" color={t.pink} />}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text tone="white" style={{ fontSize: 13 }}>{title}</Text>
          {step && !paused ? (
            <Text tone="slate" style={{ fontSize: 11 }}>
              Step {board.plan.findIndex((s) => s.id === step.id) + 1} of {board.plan.length} · {step.title}
            </Text>
          ) : null}
        </View>
        <Text tone="slate" accessibilityLabel="Time building" style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}>
          {formatDuration(now - startedAt)}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable onPress={paused ? onResume : onPause} disabled={stopping} accessibilityRole="button" testID="board-pause" style={{ flex: 1, minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: radius.lg, borderWidth: 1, borderColor: t.line }}>
          {paused ? <Play size={13} color={t.white} /> : <Pause size={13} color={t.white} />}
          <Text tone="white" style={{ fontSize: 13 }}>{paused ? "Resume" : "Pause"}</Text>
        </Pressable>
        <Pressable onPress={onStop} disabled={stopping} accessibilityRole="button" testID="board-stop" style={{ flex: 1, minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: radius.lg, borderWidth: 1, borderColor: `${t.danger}77`, opacity: stopping ? 0.6 : 1 }}>
          <Square size={12} color={t.white} fill={t.white} />
          <Text tone="white" style={{ fontSize: 13 }}>{stopping ? "Stopping…" : "Stop"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ── C. Feed: the simple view ──

function SimpleStep({ step, events, handlers }: { step: PlanStep; events: BuildEvent[]; handlers: BoardHandlers }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const d = stepDigest(events);
  const running = step.status === "running";
  const p = d.openProblem;
  const problemText = p ? (p.details?.attempt ? (p.details.attempt >= (p.details.maxAttempts ?? 3) ? "Codaq couldn't fix a problem here after 3 tries and needs your help." : `Found a problem and is fixing it. ${retryLabel(p.details.attempt, p.details.maxAttempts)}`) : "Found a problem and is fixing it.") : null;
  return (
    <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: running ? `${t.pink}55` : t.lineSoft, backgroundColor: running ? t.pinkTint : t.fill, padding: 12, gap: 8 }}>
      <Pressable onPress={() => setOpen((v) => !v)} disabled={!events.length} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ marginTop: 3 }}>
          <StatusIcon status={step.status} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text tone="white" style={{ fontSize: 15 }}>{step.title}</Text>
          {running && d.note ? <Text tone="slate2" style={{ fontSize: 13.5 }}>{d.note}</Text> : null}
          {d.line ? <Text tone="slate" style={{ fontSize: 12 }}>{d.line}</Text> : null}
        </View>
        {events.length ? <ChevronRight size={14} color={t.slate} style={{ marginTop: 4, transform: [{ rotate: open ? "90deg" : "0deg" }] }} /> : null}
      </Pressable>
      {problemText ? (
        <View style={{ flexDirection: "row", gap: 6, paddingLeft: 22 }}>
          <TriangleAlert size={14} color={t.danger} style={{ marginTop: 2 }} />
          <Text tone="danger" style={{ fontSize: 13, flex: 1 }}>{problemText}</Text>
        </View>
      ) : null}
      {d.waiting.map((e) => (
        <ApprovalCard key={e.id} e={e} handlers={handlers} />
      ))}
      {d.checkpoint?.details?.checkpointId && handlers.onRevert && !open ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 22 }}>
          <Flag size={13} color={t.pink} />
          <Text tone="slate2" style={{ fontSize: 12.5, flex: 1 }}>Saved a restore point</Text>
          <SmallAction
            icon={<RotateCcw size={13} color={t.white} />}
            label="Revert to here"
            onPress={() =>
              showDialog("Revert to this checkpoint?", `The code goes back to how it was right after this step${handlers.live ? "; Codaq continues from there" : " (as a new version, so nothing is lost)"}. Database data isn't rolled back.`, [
                { text: "Cancel", style: "cancel" },
                { text: "Revert", onPress: () => handlers.onRevert!(d.checkpoint!.details!.checkpointId!) },
              ])
            }
          />
        </View>
      ) : null}
      {open ? (
        <View style={{ gap: 6, borderLeftWidth: 1, borderLeftColor: t.line, paddingLeft: 12, marginLeft: 6 }}>
          {events
            .filter((e) => !(e.type === "approval_request" && e.status === "awaiting_approval"))
            .map((e) => (
              <EventCard key={e.id} e={e} handlers={handlers} />
            ))}
        </View>
      ) : null}
    </View>
  );
}

// ── C. Feed: details ───────────────────────────────────────────────────────────────────────────────────

function StepGroup({ step, index, events, handlers }: { step?: PlanStep; index: number; events: BuildEvent[]; handlers: BoardHandlers }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {step ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ marginTop: 3 }}>
            <StatusIcon status={step.status} />
          </View>
          <Text tone="white" weight="500" style={{ fontSize: 14, flex: 1 }}>
            <Text tone="slate" style={{ fontSize: 14 }}>Step {index + 1} · </Text>
            {step.title}
          </Text>
        </View>
      ) : null}
      <View style={[{ gap: 6 }, step ? { borderLeftWidth: 1, borderLeftColor: t.line, paddingLeft: 12, marginLeft: 6 } : null]}>
        {events.map((e) => (
          <EventCard key={e.id} e={e} handlers={handlers} />
        ))}
      </View>
    </View>
  );
}

const hasDetail = (e: BuildEvent) => {
  const d = e.details;
  return Boolean(d && (d.diff || d.code || d.output || d.text || d.problems?.length || d.command));
};

function Row({ e, icon, chip, chipTone, onPress, open, strike }: { e: BuildEvent; icon: ReactNode; chip?: string; chipTone?: "success" | "danger"; onPress?: () => void; open?: boolean; strike?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? "button" : undefined} accessibilityState={onPress ? { expanded: open } : undefined} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 10, paddingVertical: 9, minHeight: 40 }}>
      <View style={{ marginTop: 2 }}>{e.status === "running" ? <ActivityIndicator size="small" color={t.pink} style={{ transform: [{ scale: 0.7 }], width: 14, height: 14 }} /> : icon}</View>
      <Text tone={e.status === "failed" ? "danger" : "white"} style={{ fontSize: 13.5, flex: 1, textDecorationLine: strike ? "line-through" : "none" }}>{e.title}</Text>
      {chip ? (
        <View style={{ borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: chipTone ? `${t[chipTone]}26` : t.fillActive }}>
          <Text tone={chipTone === "success" ? "success" : chipTone === "danger" ? "danger" : "slate2"} style={{ fontSize: 11 }}>{chip}</Text>
        </View>
      ) : null}
      {onPress ? <ChevronRight size={14} color={t.slate} style={{ marginTop: 2, transform: [{ rotate: open ? "90deg" : "0deg" }] }} /> : null}
    </Pressable>
  );
}

function EventCard({ e, handlers }: { e: BuildEvent; handlers: BoardHandlers }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const toggle = hasDetail(e) || e.details?.screenshot ? () => setOpen((v) => !v) : undefined;
  const d = e.details ?? {};
  const detail = open && e.details ? <View style={{ paddingHorizontal: 4, paddingBottom: 6 }}>{d.screenshot ? <Image source={{ uri: d.screenshot }} style={{ height: 220, marginHorizontal: 6, marginBottom: 6, borderRadius: 6 }} resizeMode="contain" accessibilityLabel="Screenshot from the test" /> : null}{hasDetail(e) ? <DetailView d={e.details} /> : null}</View> : null;

  if (e.type === "thinking") {
    if (e.id.startsWith("n") && !hasDetail(e)) return <Text tone="white" style={{ fontSize: 14.5, lineHeight: 21, opacity: 0.9 }}>{e.title}</Text>;
    if (e.id.startsWith("pause-")) {
      return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Pause size={13} color={t.warning} />
          <Text tone="warning" style={{ fontSize: 13 }}>{e.title}</Text>
        </View>
      );
    }
    const reasoning = e.title === "Reasoning";
    return (
      <View>
        <Pressable onPress={toggle} disabled={!toggle} accessibilityRole={toggle ? "button" : undefined} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 4 }}>
          <Lightbulb size={14} color={t.slate} style={{ marginTop: 2 }} />
          <Text tone="slate2" style={{ fontSize: 13, flex: 1, fontStyle: reasoning ? "italic" : "normal" }}>{reasoning && !open ? (d.text ?? "").split("\n").find((l) => l.trim())?.trim() ?? "Reasoning" : e.title}</Text>
          {toggle ? <ChevronRight size={14} color={t.slate} style={{ marginTop: 2, transform: [{ rotate: open ? "90deg" : "0deg" }] }} /> : null}
        </Pressable>
        {open ? reasoning ? <Text tone="slate2" style={{ fontSize: 13, fontStyle: "italic", paddingLeft: 22 }}>{d.text}</Text> : detail : null}
      </View>
    );
  }

  if (e.type === "file_edit") {
    const rejected = e.status === "skipped";
    const chip = [d.created ? "new" : "", d.deleted ? "deleted" : "", d.added !== undefined ? `+${d.added}` : "", d.removed !== undefined ? `−${d.removed}` : ""].filter(Boolean).join(" ");
    return (
      <Card tone={e.status === "failed" ? "danger" : undefined}>
        <View style={{ opacity: rejected ? 0.6 : 1 }}>
          <Row e={e} icon={<FilePen size={14} color={t.slate2} />} chip={chip || undefined} onPress={toggle} open={open} strike={rejected} />
          {d.path ? <Text tone="slate" mono style={{ fontSize: 11, paddingHorizontal: 32, marginTop: -6, paddingBottom: 8 }}>{d.path}</Text> : null}
          {detail}
        </View>
        {e.status === "done" && d.path && (handlers.onRejectEdit || handlers.onEditFile) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 6, paddingVertical: 4 }}>
            {handlers.onRejectEdit ? (
              <SmallAction
                icon={<Ban size={13} color={t.slate2} />}
                label="Reject this change"
                onPress={() =>
                  showDialog("Reject this change?", handlers.live ? `${d.path} goes back to how it was before this edit, and Codaq is told not to make it again.` : `${d.path} goes back to how it was before this task. Your other files stay as they are.`, [
                    { text: "Cancel", style: "cancel" },
                    { text: "Reject change", style: "destructive", onPress: () => handlers.onRejectEdit!(e.id, d.path!) },
                  ])
                }
              />
            ) : null}
            {handlers.onEditFile ? <SmallAction icon={<Pencil size={13} color={t.slate2} />} label="Edit manually" onPress={() => handlers.onEditFile!(d.path!)} /> : null}
          </View>
        ) : null}
      </Card>
    );
  }

  if (e.type === "command") {
    return (
      <Card tone={e.status === "failed" ? "danger" : undefined}>
        <Row e={e} icon={<SquareTerminal size={14} color={t.slate2} />} chip={d.exitCode !== undefined ? `exit ${d.exitCode}` : undefined} chipTone={d.exitCode ? "danger" : undefined} onPress={toggle} open={open} />
        {detail}
      </Card>
    );
  }

  if (e.type === "browser_test" || e.type === "api_test") {
    const pass = e.status === "done";
    const extra = e.type === "api_test" ? (d.httpStatus ? `${d.httpStatus} · ` : "") : d.viewport ? `${d.viewport} · ` : "";
    return (
      <Card tone={pass ? "success" : e.status === "failed" ? "danger" : undefined}>
        <Row e={e} icon={e.type === "api_test" ? <Webhook size={14} color={t.slate2} /> : <Globe size={14} color={t.slate2} />} chip={e.status === "running" ? undefined : `${extra}${pass ? "Pass" : "Fail"}`} chipTone={pass ? "success" : "danger"} onPress={toggle} open={open} />
        {detail}
      </Card>
    );
  }

  if (e.type === "error") {
    return (
      <Card tone="danger">
        <Pressable onPress={toggle} disabled={!toggle} accessibilityRole="button" style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 10 }}>
          <TriangleAlert size={14} color={t.danger} style={{ marginTop: 2 }} />
          <Text tone="danger" style={{ fontSize: 13.5, flex: 1 }}>{e.title}</Text>
          {d.attempt !== undefined ? (
            <View style={{ flexDirection: "row", gap: 3, marginTop: 6 }} accessibilityLabel={`Try ${d.attempt} of ${d.maxAttempts ?? 3}`}>
              {Array.from({ length: d.maxAttempts ?? 3 }, (_, i) => (
                <View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: i < d.attempt! ? t.danger : t.line }} />
              ))}
            </View>
          ) : null}
        </Pressable>
        {detail}
      </Card>
    );
  }

  if (e.type === "checkpoint") {
    const id = d.checkpointId;
    return (
      <Card dashed>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Flag size={14} color={t.pink} />
          <Text tone="slate2" style={{ fontSize: 13, flex: 1, minWidth: 140 }}>{e.title}</Text>
          {id && handlers.onRevert ? (
            <SmallAction
              icon={<RotateCcw size={13} color={t.white} />}
              label="Revert to here"
              onPress={() =>
                showDialog("Revert to this checkpoint?", `The code goes back to how it was right after this step${handlers.live ? "; Codaq continues from there" : " (as a new version, so nothing is lost)"}. Database data isn't rolled back.`, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Revert", onPress: () => handlers.onRevert!(id) },
                ])
              }
            />
          ) : null}
        </View>
      </Card>
    );
  }

  if (e.type === "approval_request") return <ApprovalCard e={e} handlers={handlers} />;
  return null;
}

function SmallAction({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={4} style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, minHeight: 36 }}>
      {icon}
      <Text tone="slate2" style={{ fontSize: 12.5 }}>{label}</Text>
    </Pressable>
  );
}

const GATE_LABEL: Record<string, string> = {
  delete: "Deletes a file",
  "destructive-data": "Deletes data",
  "destructive-command": "Destructive command",
  payments: "Adds payments",
  "paid-service": "Paid service",
  "schema-change": "Database schema change",
  "git-push": "Pushes your code",
  "paid-media": "Costs credit",
  dependency: "Uncommon package",
  rewrite: "Rewrites a file",
  agent: "Needs your OK",
};

function ApprovalCard({ e, handlers }: { e: BuildEvent; handlers: BoardHandlers }) {
  const t = useTheme();
  const a = e.details?.approval;
  const [modifying, setModifying] = useState(false);
  const [note, setNote] = useState("");
  const waiting = Boolean(e.status === "awaiting_approval" && handlers.live && handlers.onDecide && a);
  const decided = a?.decision;
  return (
    <Card tone={waiting ? "warning" : undefined}>
      <View style={{ padding: 12, gap: 6 }} testID={waiting ? "approval-card" : undefined}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <ShieldAlert size={14} color={t.warning} />
          <Text tone="warning" weight="500" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5 }}>{GATE_LABEL[a?.kind ?? ""] ?? "Approval"}</Text>
          {decided ? <Text tone={decided === "approved" ? "success" : "slate2"} style={{ fontSize: 11 }}>· {a?.auto ? "Approved automatically" : decided === "approved" ? "Approved" : decided === "modified" ? "Changed by you" : decided === "denied" ? "Rejected" : "No answer, skipped"}</Text> : null}
        </View>
        <Text tone="white" weight="500" style={{ fontSize: 15 }}>{e.title}</Text>
        {a?.detail ? <Text tone="slate2" style={{ fontSize: 13.5 }}>{a.detail}</Text> : null}
        {e.details?.text ? <Text tone="slate2" style={{ fontSize: 13 }}>{e.details.text}</Text> : null}
        {waiting && !modifying ? (
          <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
            <Button title="Approve" onPress={() => handlers.onDecide!(a!.requestId, "approved")} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
            <Button title="Reject" variant="outline" onPress={() => handlers.onDecide!(a!.requestId, "denied")} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
            <Button title="Modify" variant="ghost" onPress={() => setModifying(true)} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
          </View>
        ) : null}
        {waiting && modifying ? (
          <View style={{ gap: 8, marginTop: 6 }}>
            <TextInput value={note} onChangeText={setNote} autoFocus multiline placeholder="How should Codaq do it instead?" placeholderTextColor={t.slate} accessibilityLabel="What to do instead" style={{ minHeight: 64, borderWidth: 1, borderColor: t.line, borderRadius: radius.lg, padding: 10, color: t.white, fontSize: 14, backgroundColor: t.obsidian, textAlignVertical: "top" }} />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button title="Back" variant="outline" onPress={() => setModifying(false)} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
              <Button title="Send change" disabled={!note.trim()} onPress={() => handlers.onDecide!(a!.requestId, "denied", note.trim())} style={{ flex: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} />
            </View>
          </View>
        ) : null}
        {waiting ? <Text tone="slate" style={{ fontSize: 11 }}>Codaq waits on this step. Without an answer in a few minutes it skips it and carries on.</Text> : null}
      </View>
    </Card>
  );
}

// ── E. Summary ────────────────────────────────────────────────────────────────────────────────

function SummaryCard({ event: e, handlers }: { event: BuildEvent; handlers: BoardHandlers }) {
  const t = useTheme();
  const s = e.details?.summary;
  const [showTests, setShowTests] = useState(false);
  if (!s) return null;
  const launchReady = s.launch?.ready === true;
  const failing = s.tested.filter((x) => !x.ok).length;
  const head = (title: string) => <Text tone="slate" weight="500" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>{title}</Text>;
  const list = (items: string[]) => (
    <View style={{ gap: 4 }}>
      {items.map((m, i) => (
        <View key={i} style={{ flexDirection: "row", gap: 6 }}>
          <Text tone="slate">•</Text>
          <Text tone="white" style={{ fontSize: 14, flex: 1, opacity: 0.9 }}>{m}</Text>
        </View>
      ))}
    </View>
  );
  return (
    <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.fill, overflow: "hidden" }} testID="build-summary">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
        <StatusIcon status={e.status} />
        <Text tone="white" weight="500" style={{ fontSize: 15 }}>{e.title}</Text>
      </View>
      <View style={{ padding: 14, gap: 14 }}>
        <View>
          {head("What was built")}
          <Markdown text={s.built.join("\n\n")} />
        </View>
        <View>
          {head("What was tested")}
          {s.tested.length && !showTests ? (
            <Pressable onPress={() => setShowTests(true)} accessibilityRole="button" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {failing ? <X size={14} color={t.danger} /> : <Check size={14} color={t.success} />}
              <Text tone="white" style={{ fontSize: 14, opacity: 0.9 }}>{failing ? `${failing} of ${s.tested.length} checks failed` : `All ${s.tested.length} checks passed`}</Text>
              <ChevronRight size={14} color={t.slate} />
            </Pressable>
          ) : s.tested.length ? (
            <View style={{ gap: 6 }}>
              {s.tested.map((x, i) => (
                <View key={i} style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ marginTop: 3 }}>{x.ok ? <Check size={14} color={t.success} /> : <X size={14} color={t.danger} />}</View>
                  <View style={{ flex: 1 }}>
                    <Text tone="white" style={{ fontSize: 14, opacity: 0.9 }}>{x.name}</Text>
                    {x.detail ? <Text tone="slate" style={{ fontSize: 12 }}>{x.detail}</Text> : null}
                  </View>
                </View>
              ))}
            </View>
          ) : (
            <Text tone="slate" style={{ fontSize: 13 }}>No automatic checks ran for this request.</Text>
          )}
        </View>
        {s.manual.length ? (
          <View>
            {head("Check manually")}
            {list(s.manual)}
          </View>
        ) : null}
        {s.limitations.length ? (
          <View>
            {head("Known limitations")}
            {list(s.limitations)}
          </View>
        ) : null}
        {s.launch ? (
          <View>
            {head("Ready to go live?")}
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{s.launch.headline}</Text>
            {list(s.launch.ready ? s.launch.owner : s.launch.open)}
            {!s.launch.ready ? <Text tone="slate" style={{ fontSize: 12, marginTop: 4 }}>{"Ask Codaq “is it ready to go live?” to run the full checks, or to fix what’s open."}</Text> : null}
          </View>
        ) : null}
      </View>
      {handlers.onPreview || (handlers.onPublish && launchReady) || handlers.onContinue ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 14, paddingBottom: 14 }}>
          {handlers.onPreview ? <Button title="Preview" variant="outline" icon={<Eye size={14} color={t.white} />} onPress={handlers.onPreview} style={{ flexGrow: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} /> : null}
          {handlers.onPublish && launchReady ? <Button title="Publish" icon={<Rocket size={14} color="#fff" />} onPress={handlers.onPublish} style={{ flexGrow: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} /> : null}
          {handlers.onContinue ? <Button title="Continue editing" variant="ghost" icon={<Pencil size={14} color={t.white} />} onPress={handlers.onContinue} style={{ flexGrow: 1, minHeight: 40, paddingVertical: 6 }} textStyle={{ fontSize: 13 }} /> : null}
        </View>
      ) : null}
    </View>
  );
}
