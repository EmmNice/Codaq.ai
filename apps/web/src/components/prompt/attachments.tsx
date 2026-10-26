"use client";

import { useCallback, useRef, useState } from "react";
import { Film, Loader2, Paperclip, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@codaq/ui";

export interface PendingAttachment {
  localId: string;
  id?: string;
  name: string;
  kind: "image" | "video";
  preview?: string;
  progress: number;
  error?: string;
}

const MAX_FILES = 4;
const IMAGE_MAX_SIDE = 1600;
const IMAGE_MAX_BYTES = 3_500_000;
const VIDEO_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Photos are shrunk in the browser (longest side 1600 px, JPEG) before upload: faster on slow
 * networks and within the model's image limit. GIFs and small images are sent as they are.
 */
async function shrinkImage(file: File): Promise<Blob> {
  if (file.type === "image/gif" || (file.size < 600_000 && file.type !== "image/heic")) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
  return blob && blob.size < file.size ? blob : file;
}

function put(url: string, body: Blob, type: string, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.send(body);
  });
}

/** Files attached to the next message: uploaded straight to Codaq's private storage. */
export function useAttachments() {
  const [items, setItemsState] = useState<PendingAttachment[]>([]);
  const count = useRef(0);
  const setItems = (fn: (l: PendingAttachment[]) => PendingAttachment[]) =>
    setItemsState((l) => {
      const next = fn(l);
      count.current = next.length;
      return next;
    });
  const patch = (localId: string, p: Partial<PendingAttachment>) => setItems((list) => list.map((i) => (i.localId === localId ? { ...i, ...p } : i)));

  const add = useCallback(async (files: FileList | File[]) => {
    const picked = [...files].slice(0, MAX_FILES);
    for (const file of picked) {
      const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : null;
      const localId = Math.random().toString(36).slice(2);
      if (!kind) continue;
      if (count.current >= MAX_FILES) break;
      count.current++;
      setItems((list) => [...list, { localId, name: file.name, kind, progress: 0, preview: kind === "image" ? URL.createObjectURL(file) : undefined }]);
      try {
        const body = kind === "image" ? await shrinkImage(file) : file;
        const type = body === file ? file.type || "video/mp4" : "image/jpeg";
        if (body.size > (kind === "image" ? IMAGE_MAX_BYTES : VIDEO_MAX_BYTES)) throw new Error(kind === "image" ? "Image is too large" : "Videos can be up to 200 MB");
        const name = body === file ? file.name : file.name.replace(/\.\w+$/, "") + ".jpg";
        const r = await api<{ id: string; uploadUrl: string }>("/attachments", { method: "POST", body: { name, contentType: type, size: body.size } });
        await put(r.uploadUrl, body, type, (p) => patch(localId, { progress: p }));
        patch(localId, { id: r.id, progress: 1 });
      } catch (e) {
        patch(localId, { error: (e as Error).message });
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remove = (localId: string) => setItems((list) => list.filter((i) => i.localId !== localId));
  const clear = () => setItems(() => []);
  const ready = items.filter((i) => i.id && !i.error).map((i) => i.id!);
  const uploading = items.some((i) => !i.id && !i.error);
  return { items, add, remove, clear, ready, uploading };
}

export function AttachButton({ onFiles, disabled, count }: { onFiles: (f: FileList) => void; disabled?: boolean; count: number }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={disabled || count >= MAX_FILES}
        className="inline-flex rounded-full p-2 text-slate transition hover:bg-white/5 hover:text-white disabled:opacity-40"
        aria-label="Attach images or a video"
        title="Attach screenshots, photos or a video (Codaq can see them)"
      >
        <Paperclip className="size-4" />
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </>
  );
}

export function AttachmentChips({ items, onRemove }: { items: PendingAttachment[]; onRemove: (localId: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2 px-1">
      {items.map((a) => (
        <div key={a.localId} className={cn("relative flex h-14 items-center gap-2 overflow-hidden rounded-lg border bg-charcoal pr-7", a.error ? "border-danger/50" : "border-line")}>
          {a.preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.preview} alt="" className="h-14 w-14 object-cover" />
          ) : (
            <span className="flex h-14 w-14 items-center justify-center bg-white/5">
              <Film className="size-5 text-slate-2" />
            </span>
          )}
          <span className="max-w-[9rem] text-[11px] leading-tight">
            <span className="block truncate text-white">{a.name}</span>
            <span className={cn("block", a.error ? "text-danger" : "text-slate")}>
              {a.error ?? (a.id ? "Ready" : <span className="inline-flex items-center gap-1"><Loader2 className="size-3 animate-spin" /> {Math.round(a.progress * 100)}%</span>)}
            </span>
          </span>
          <button type="button" onClick={() => onRemove(a.localId)} className="absolute top-1 right-1 rounded-full p-0.5 text-slate hover:bg-white/10 hover:text-white" aria-label={`Remove ${a.name}`}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
