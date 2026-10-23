"use client";

import { useMemo, useState } from "react";
import { ChevronRight, File, FileCode2, FileJson, FileType2, Folder, Loader2 } from "lucide-react";
import { cn } from "@codaq/ui";

interface Node {
  name: string;
  path: string;
  children?: Node[];
}

function buildTree(paths: string[]): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const p of [...paths].sort()) {
    const parts = p.split("/");
    let cur = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      const isFile = i === parts.length - 1;
      cur.children ??= [];
      let next = cur.children.find((c) => c.name === part && Boolean(c.children) === !isFile);
      if (!next) {
        next = isFile ? { name: part, path } : { name: part, path, children: [] };
        cur.children.push(next);
      }
      cur = next;
    });
  }
  const sort = (nodes: Node[]): Node[] =>
    nodes
      .sort((a, b) => (a.children && !b.children ? -1 : !a.children && b.children ? 1 : a.name.localeCompare(b.name)))
      .map((n) => (n.children ? { ...n, children: sort(n.children) } : n));
  return sort(root.children ?? []);
}

function icon(name: string) {
  if (/\.(jsx?|tsx?|mjs)$/.test(name)) return FileCode2;
  if (name.endsWith(".json")) return FileJson;
  if (/\.(css|html|md)$/.test(name)) return FileType2;
  return File;
}

export function FileTree({ paths, active, onOpen, changed, writing }: {
  paths: string[];
  active: string | null;
  onOpen: (p: string) => void;
  changed: Set<string>;
  writing: string | null;
}) {
  const tree = useMemo(() => buildTree(paths), [paths]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const render = (nodes: Node[], depth: number): React.ReactNode =>
    nodes.map((n) => {
      if (n.children) {
        const isCollapsed = collapsed.has(n.path);
        return (
          <li key={n.path}>
            <button
              type="button"
              onClick={() =>
                setCollapsed((s) => {
                  const next = new Set(s);
                  if (next.has(n.path)) next.delete(n.path);
                  else next.add(n.path);
                  return next;
                })
              }
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] text-slate-2 hover:bg-white/[0.04]"
              style={{ paddingLeft: 8 + depth * 12 }}
              aria-expanded={!isCollapsed}
            >
              <ChevronRight className={cn("size-3.5 text-slate transition", !isCollapsed && "rotate-90")} />
              <Folder className="size-3.5 text-slate" />
              {n.name}
            </button>
            {!isCollapsed && <ul>{render(n.children, depth + 1)}</ul>}
          </li>
        );
      }
      const Icon = icon(n.name);
      return (
        <li key={n.path}>
          <button
            type="button"
            onClick={() => onOpen(n.path)}
            className={cn(
              "flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[13px] transition",
              active === n.path ? "bg-pink/10 text-white" : "text-slate-2 hover:bg-white/[0.04]",
            )}
            style={{ paddingLeft: 22 + depth * 12 }}
          >
            <Icon className={cn("size-3.5", active === n.path ? "text-pink" : "text-slate")} />
            <span className="truncate">{n.name}</span>
            {writing === n.path ? (
              <Loader2 className="ml-auto size-3 animate-spin text-pink" />
            ) : changed.has(n.path) ? (
              <span className="ml-auto size-1.5 rounded-full bg-pink" title="Changed" />
            ) : null}
          </button>
        </li>
      );
    });

  if (paths.length === 0) return <p className="px-3 py-2 text-xs text-slate">No files yet — describe your app to start.</p>;
  return <ul className="py-1">{render(tree, 0)}</ul>;
}
