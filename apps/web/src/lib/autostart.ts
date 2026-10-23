/** Hands a first prompt from the dashboard to the workspace, which starts it on load. */
const key = (projectId: string) => `codaq:autostart:${projectId}`;

export function queueAutostart(projectId: string, v: { prompt: string; model: string }) {
  try {
    sessionStorage.setItem(key(projectId), JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

export function takeAutostart(projectId: string): { prompt: string; model: string } | null {
  try {
    const raw = sessionStorage.getItem(key(projectId));
    if (!raw) return null;
    sessionStorage.removeItem(key(projectId));
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
