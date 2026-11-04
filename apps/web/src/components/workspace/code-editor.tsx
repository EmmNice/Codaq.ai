"use client";

import Editor, { type Monaco } from "@monaco-editor/react";
import { Spinner } from "@codaq/ui";
import { useTheme } from "@/lib/theme";

function language(path: string | null) {
  if (!path) return "plaintext";
  if (/\.(jsx?|mjs)$/.test(path)) return "javascript";
  if (/\.tsx?$/.test(path)) return "typescript";
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".css")) return "css";
  if (path.endsWith(".html")) return "html";
  if (path.endsWith(".md")) return "markdown";
  return "plaintext";
}

function defineTheme(monaco: Monaco) {
  monaco.editor.defineTheme("codaq", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "FF7AF5" },
      { token: "string", foreground: "7EE7B8" },
      { token: "number", foreground: "FFB547" },
      { token: "comment", foreground: "6B6B76", fontStyle: "italic" },
      { token: "type", foreground: "7DD3FC" },
    ],
    colors: {
      "editor.background": "#0B0B0E",
      "editor.lineHighlightBackground": "#16161D",
      "editorLineNumber.foreground": "#3A3A48",
      "editorLineNumber.activeForeground": "#8A8A93",
      "editor.selectionBackground": "#FF13F033",
      "editorCursor.foreground": "#FF13F0",
      "editorIndentGuide.background1": "#1C1C25",
      "editorWidget.background": "#16161D",
      "editorWidget.border": "#2A2A36",
    },
  });
  monaco.editor.defineTheme("codaq-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "B00092" },
      { token: "string", foreground: "067A52" },
      { token: "number", foreground: "A04B00" },
      { token: "comment", foreground: "8A8A93", fontStyle: "italic" },
      { token: "type", foreground: "0369A1" },
    ],
    colors: { "editor.background": "#FFFFFF", "editor.lineHighlightBackground": "#F4F4F7", "editor.selectionBackground": "#FF13F026", "editorCursor.foreground": "#D10FC4" },
  });
  // The generated apps are JSX; tell Monaco so it doesn't flag JSX as errors.
  const ts = monaco.languages.typescript;
  for (const d of [ts.javascriptDefaults, ts.typescriptDefaults]) {
    d.setCompilerOptions({ jsx: ts.JsxEmit.Preserve, allowJs: true, allowNonTsExtensions: true, target: ts.ScriptTarget.ES2020 });
    d.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  }
}

export function CodeEditor({ path, value, onChange, readOnly }: {
  path: string | null;
  value: string;
  onChange: (v: string) => void;
  readOnly?: boolean;
}) {
  const [, , resolved] = useTheme();
  return (
    <Editor
      path={path ?? "untitled"}
      language={language(path)}
      value={value}
      theme={resolved === "light" ? "codaq-light" : "codaq"}
      beforeMount={defineTheme}
      onChange={(v) => onChange(v ?? "")}
      loading={<Spinner />}
      options={{
        readOnly,
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 13,
        lineHeight: 21,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        renderLineHighlight: "line",
        padding: { top: 12 },
        tabSize: 2,
        automaticLayout: true,
        wordWrap: "on",
      }}
    />
  );
}
