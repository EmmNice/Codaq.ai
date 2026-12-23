"use client";

import { useEffect, useState } from "react";
import { ArrowUpLeft, Code2, MousePointerClick, X, MessageSquare } from "lucide-react";
import {
  FONT_SIZES,
  FONT_WEIGHTS,
  PALETTE,
  RADII,
  readVisualProps,
  SEMANTIC_COLORS,
  SHADES,
  SPACING_SCALE,
  type AvtNode,
  type VisualChanges,
  type VisualProp,
} from "@codaq/core/visual";
import { cn } from "@codaq/ui";

export type InspectorEdit = { op: "style"; set: VisualChanges; variant: string } | { op: "text"; text: string } | { op: "classes"; className: string };

const VARIANTS = [
  { id: "", label: "All sizes" },
  { id: "sm", label: "≥ 640px" },
  { id: "md", label: "≥ 768px" },
  { id: "lg", label: "≥ 1024px" },
] as const;

type Option = { value: string; label: string };
const opts = (values: readonly string[], prefix: string): Option[] => values.map((v) => ({ value: `${prefix}${v}`, label: v }));
const spacing = (prefix: string, auto = false): Option[] => [...opts(SPACING_SCALE, `${prefix}-`), ...(auto ? [{ value: `${prefix}-auto`, label: "auto" }] : [])];
const colorGroups = (prefix: "bg" | "text"): { label: string; options: Option[] }[] => [
  { label: "Basic", options: ["white", "black", "transparent", ...(prefix === "text" ? ["current"] : [])].map((c) => ({ value: `${prefix}-${c}`, label: c })) },
  { label: "Theme (shadcn/ui)", options: SEMANTIC_COLORS.map((c) => ({ value: `${prefix}-${c}`, label: c })) },
  ...PALETTE.map((p) => ({ label: p, options: SHADES.map((s) => ({ value: `${prefix}-${p}-${s}`, label: `${p}-${s}` })) })),
];

const DISPLAY: Option[] = ["block", "flex", "inline-flex", "grid", "inline-block", "inline", "hidden"].map((v) => ({ value: v, label: v }));
const DIRECTION: Option[] = [
  { value: "flex-row", label: "Row →" },
  { value: "flex-col", label: "Column ↓" },
  { value: "flex-row-reverse", label: "Row ←" },
  { value: "flex-col-reverse", label: "Column ↑" },
];
const WRAP: Option[] = [
  { value: "flex-wrap", label: "Wrap" },
  { value: "flex-nowrap", label: "No wrap" },
];
const JUSTIFY: Option[] = ["start", "center", "end", "between", "around", "evenly"].map((v) => ({ value: `justify-${v}`, label: v }));
const ITEMS: Option[] = ["start", "center", "end", "stretch", "baseline"].map((v) => ({ value: `items-${v}`, label: v }));
const GRID_COLS: Option[] = Array.from({ length: 12 }, (_, i) => ({ value: `grid-cols-${i + 1}`, label: String(i + 1) }));
const ALIGN: Option[] = ["left", "center", "right", "justify"].map((v) => ({ value: `text-${v}`, label: v }));
const WIDTH: Option[] = ["auto", "full", "fit", "screen", "1/2", "1/3", "2/3", "1/4", "3/4"].map((v) => ({ value: `w-${v}`, label: v }));
const MAX_WIDTH: Option[] = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "full", "prose", "screen-xl"].map((v) => ({ value: `max-w-${v}`, label: v }));
const RADIUS: Option[] = RADII.map((r) => ({ value: r ? `rounded-${r}` : "rounded", label: r || "default" }));

function Field({ label, prop, value, options, groups, onSet }: { label: string; prop: VisualProp; value?: string; options?: Option[]; groups?: { label: string; options: Option[] }[]; onSet: (prop: VisualProp, v: string | null) => void }) {
  const known = (options ?? groups?.flatMap((g) => g.options) ?? []).some((o) => o.value === value);
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span className="w-20 shrink-0 text-slate">{label}</span>
      <select
        aria-label={label}
        className="min-w-0 flex-1 rounded-md border border-line bg-obsidian px-2 py-1 font-mono text-[11px] text-white outline-none focus:border-pink/70"
        value={value ?? ""}
        onChange={(e) => onSet(prop, e.target.value || null)}
      >
        <option value="">—</option>
        {value && !known && <option value={value}>{value}</option>}
        {options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        {groups?.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function HexField({ label, prefix, onSet }: { label: string; prefix: "bg" | "text"; onSet: (v: string) => void }) {
  const [hex, setHex] = useState("#");
  const ok = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex);
  return (
    <form
      className="flex items-center gap-2 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onSet(`${prefix}-[${hex.toLowerCase()}]`);
      }}
    >
      <span className="w-20 shrink-0 text-slate">{label}</span>
      <input value={hex} onChange={(e) => setHex(e.target.value.trim().slice(0, 9))} aria-label={`${label} hex colour`} className="min-w-0 flex-1 rounded-md border border-line bg-obsidian px-2 py-1 font-mono text-[11px] text-white outline-none focus:border-pink/70" />
      <span className="size-5 shrink-0 rounded border border-line" style={{ background: ok ? hex : "transparent" }} />
      <button type="submit" disabled={!ok} className="btn-ghost px-2 py-1 text-[11px]">
        Set
      </button>
    </form>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5 border-t border-line-soft px-3 py-3">
      <p className="text-[10px] font-semibold tracking-wider text-slate uppercase">{title}</p>
      {children}
    </div>
  );
}

/**
 * The visual editor's property panel for one selected element. Every change is reported as an
 * edit for the selected element; the workspace turns it into a source patch, applies, records
 * undo and saves.
 */
export function VisualInspector({
  node,
  problem,
  canParent,
  onEdit,
  onSelectParent,
  onAsk,
  onClose,
}: {
  node: AvtNode | null;
  /** Why the selection can't be edited right now (stale preview, not found). */
  problem: string | null;
  canParent: boolean;
  onEdit: (edit: InspectorEdit) => void;
  onSelectParent: () => void;
  onAsk: (change: string) => void;
  onClose: () => void;
}) {
  const [variant, setVariant] = useState("");
  const [text, setText] = useState("");
  const [classes, setClasses] = useState("");
  const [ask, setAsk] = useState("");
  const className = node && node.className.kind !== "none" && node.className.kind !== "dynamic" ? node.className.value : "";
  const nodeText = node?.text ? node.text.value.trim() : "";
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setText(nodeText);
    setClasses(className);
  }, [node?.id, nodeText, className]);

  const props = readVisualProps(className, variant);
  const set = (prop: VisualProp, v: string | null) => onEdit({ op: "style", set: { [prop]: v }, variant });
  const editable = node && node.className.kind !== "dynamic";

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col overflow-y-auto border-l border-line-soft bg-charcoal" aria-label="Visual editor">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <p className="text-sm font-medium text-white">Design</p>
        <button type="button" className="btn-ghost p-1" aria-label="Close visual editor" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>

      {!node ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-slate">
          <MousePointerClick className="size-6 text-line" />
          {problem ?? "Click an element in the preview to edit its layout, spacing, colours and text."}
        </div>
      ) : (
        <>
          <div className="space-y-2 px-3 pb-3">
            <div className="flex items-center gap-2">
              <span className="rounded bg-pink/15 px-1.5 py-0.5 font-mono text-[11px] text-pink">&lt;{node.tag}&gt;</span>
              <span className="truncate font-mono text-[11px] text-slate" title={`${node.file}:${node.line}`}>
                {node.file}:{node.line}
              </span>
            </div>
            <div className="flex gap-1.5">
              <button type="button" disabled={!canParent} onClick={onSelectParent} className="btn-ghost px-2 py-1 text-[11px]">
                <ArrowUpLeft className="size-3.5" /> Parent
              </button>
              <select value={variant} onChange={(e) => setVariant(e.target.value)} aria-label="Screen size" className="min-w-0 flex-1 rounded-md border border-line bg-obsidian px-2 py-1 text-[11px] text-white">
                {VARIANTS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            {problem && <p className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-[11px] text-warning">{problem}</p>}
          </div>

          {!editable ? (
            <Section title="Styles">
              <p className="text-xs text-slate">This element&apos;s classes are computed in code, so they can&apos;t be changed safely here. Describe the change and Codaq will make it in {node.file}.</p>
            </Section>
          ) : (
            <>
              <Section title="Layout">
                <Field label="Display" prop="display" value={props.display} options={DISPLAY} onSet={set} />
                {(props.display === "flex" || props.display === "inline-flex") && (
                  <>
                    <Field label="Direction" prop="direction" value={props.direction} options={DIRECTION} onSet={set} />
                    <Field label="Wrap" prop="wrap" value={props.wrap} options={WRAP} onSet={set} />
                  </>
                )}
                {(props.display === "grid" || props.display === "inline-grid") && <Field label="Columns" prop="gridCols" value={props.gridCols} options={GRID_COLS} onSet={set} />}
                <Field label="Justify" prop="justify" value={props.justify} options={JUSTIFY} onSet={set} />
                <Field label="Align" prop="items" value={props.items} options={ITEMS} onSet={set} />
                <Field label="Gap" prop="gap" value={props.gap} options={spacing("gap")} onSet={set} />
              </Section>
              <Section title="Spacing">
                <Field label="Padding" prop="p" value={props.p} options={spacing("p")} onSet={set} />
                <Field label="Padding X" prop="px" value={props.px} options={spacing("px")} onSet={set} />
                <Field label="Padding Y" prop="py" value={props.py} options={spacing("py")} onSet={set} />
                <Field label="Margin" prop="m" value={props.m} options={spacing("m", true)} onSet={set} />
                <Field label="Margin X" prop="mx" value={props.mx} options={spacing("mx", true)} onSet={set} />
                <Field label="Margin Y" prop="my" value={props.my} options={spacing("my", true)} onSet={set} />
              </Section>
              <Section title="Size">
                <Field label="Width" prop="width" value={props.width} options={WIDTH} onSet={set} />
                <Field label="Max width" prop="maxWidth" value={props.maxWidth} options={MAX_WIDTH} onSet={set} />
                <Field label="Radius" prop="rounded" value={props.rounded} options={RADIUS} onSet={set} />
              </Section>
              <Section title="Colour">
                <Field label="Background" prop="bg" value={props.bg} groups={colorGroups("bg")} onSet={set} />
                <HexField label="Custom bg" prefix="bg" onSet={(v) => set("bg", v)} />
                <Field label="Text" prop="textColor" value={props.textColor} groups={colorGroups("text")} onSet={set} />
                <HexField label="Custom text" prefix="text" onSet={(v) => set("textColor", v)} />
              </Section>
              <Section title="Typography">
                <Field label="Size" prop="fontSize" value={props.fontSize} options={opts(FONT_SIZES, "text-")} onSet={set} />
                <Field label="Weight" prop="fontWeight" value={props.fontWeight} options={opts(FONT_WEIGHTS, "font-")} onSet={set} />
                <Field label="Align" prop="textAlign" value={props.textAlign} options={ALIGN} onSet={set} />
              </Section>
            </>
          )}

          <Section title="Text">
            {node.text ? (
              <form
                className="space-y-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  onEdit({ op: "text", text });
                }}
              >
                <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={5000} aria-label="Element text" className="block w-full resize-y rounded-md border border-line bg-obsidian px-2 py-1.5 text-xs text-white outline-none focus:border-pink/70" />
                <button type="submit" className="btn-outline px-2.5 py-1 text-[11px]">
                  Apply text
                </button>
              </form>
            ) : (
              <p className="text-xs text-slate">The content here is built from other elements or code; select a text element to edit it.</p>
            )}
          </Section>

          {editable && (
            <Section title="Classes">
              <form
                className="space-y-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  onEdit({ op: "classes", className: classes });
                }}
              >
                <textarea value={classes} onChange={(e) => setClasses(e.target.value)} rows={2} spellCheck={false} aria-label="Tailwind classes" className="block w-full resize-y rounded-md border border-line bg-obsidian px-2 py-1.5 font-mono text-[11px] text-white outline-none focus:border-pink/70" />
                <button type="submit" className="btn-ghost px-2.5 py-1 text-[11px]">
                  <Code2 className="size-3.5" /> Apply classes
                </button>
              </form>
            </Section>
          )}

          <Section title="Ask Codaq">
            <form
              className="space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (ask.trim()) onAsk(ask.trim());
                setAsk("");
              }}
            >
              <textarea value={ask} onChange={(e) => setAsk(e.target.value)} rows={2} placeholder="e.g. make this a 3-column card grid on desktop" aria-label="Describe a change for this element" className="block w-full resize-y rounded-md border border-line bg-obsidian px-2 py-1.5 text-xs text-white outline-none placeholder:text-slate focus:border-pink/70" />
              <button type="submit" disabled={!ask.trim()} className={cn("btn-primary px-2.5 py-1 text-[11px]")}>
                <MessageSquare className="size-3.5" /> Ask Codaq to change this
              </button>
            </form>
          </Section>
        </>
      )}
    </aside>
  );
}
