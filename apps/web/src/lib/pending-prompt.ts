/**
 * A prompt typed on the landing page survives the sign-up redirect so the user lands in
 * their dashboard with the build already queued.
 */
const KEY = "codaq:pending-prompt";

export interface PendingPrompt {
  prompt: string;
  model: string;
  category?: string;
  createdAt: number;
}

export function savePendingPrompt(p: Omit<PendingPrompt, "createdAt">) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...p, createdAt: Date.now() }));
  } catch {
    /* storage unavailable (private mode) — the user can retype */
  }
}

export function takePendingPrompt(): PendingPrompt | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const p = JSON.parse(raw) as PendingPrompt;
    // Ignore stale prompts (older than 1 hour).
    return Date.now() - p.createdAt < 3_600_000 ? p : null;
  } catch {
    return null;
  }
}
