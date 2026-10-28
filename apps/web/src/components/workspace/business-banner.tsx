"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { BUSINESS_FIELDS, BUSINESS_FILE, readBusinessFile, updateBusinessFile, type BusinessField, type FileMap } from "@codaq/core";

/**
 * Shown above the preview while the app still uses placeholder business details (from
 * src/config/business.json). The user can type the real ones here: only that file changes, the
 * app reads it, and no AI run is needed.
 */
export function BusinessBanner({ files, disabled, onSave }: { files: FileMap; disabled: boolean; onSave: (next: FileMap) => void }) {
  const biz = readBusinessFile(files);
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Partial<Record<BusinessField, string>>>({});
  if (!biz || biz.placeholders.length === 0) return null;
  const fields = BUSINESS_FIELDS.filter((f) => biz.placeholders.includes(f.key));
  const names = fields.map((f) => f.label.toLowerCase());

  return (
    <div role="status" className="border-b border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">
          Placeholder details in use: {names.join(", ")}. Visitors would see these. <span className="font-mono text-[11px] opacity-80">{BUSINESS_FILE}</span>
        </span>
        <button type="button" disabled={disabled} onClick={() => setOpen((o) => !o)} className="rounded-md border border-warning/50 px-2 py-0.5 hover:bg-warning/15">
          {open ? "Close" : "Add real details"}
        </button>
      </div>
      {open && (
        <form
          className="mt-2 grid gap-2 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v && v.trim()));
            if (!Object.keys(given).length) return;
            onSave({ ...files, [BUSINESS_FILE]: updateBusinessFile(files, given) });
            setValues({});
            setOpen(false);
          }}
        >
          {fields.map((f) => (
            <label key={f.key} className="block">
              <span className="text-[11px] text-slate-2">{f.label}</span>
              <input
                value={values[f.key] ?? ""}
                placeholder={biz.details[f.key]}
                maxLength={200}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className="mt-0.5 w-full rounded-md border border-line bg-obsidian px-2 py-1 text-xs text-white outline-none placeholder:text-slate focus:border-pink/70"
              />
            </label>
          ))}
          <div className="flex items-end">
            <button type="submit" disabled={disabled} className="btn-primary px-3 py-1 text-xs">
              Save details
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
