/**
 * The "Made with Codaq" badge. Shown on published and deployed apps, and in the editor preview, so
 * the preview matches the live app. Free projects always carry it; paid plans may hide it per project.
 * Plain HTML/CSS (no script), so it works under the apps CSP. The agent's own browser checks build
 * their page without it, so it never gets in the way of the agent's screenshots or clicks.
 */
export const BADGE_HTML = `<a href="https://getcodaq.com/?ref=badge" target="_blank" rel="noopener" id="codaq-badge" style="position:fixed;right:12px;bottom:12px;z-index:2147483647;display:inline-flex;align-items:center;gap:6px;padding:6px 10px 6px 8px;border-radius:999px;background:#0B0B0E;color:#fff;font:600 12px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.12)"><span style="display:inline-block;width:14px;height:14px;border-radius:4px;background:linear-gradient(135deg,#FF5BE6,#FF13F0 55%,#D10FC4)"></span>Made with Codaq</a>`;

/** Adds the badge just before </body> (or at the end when there is no body tag). */
export function withBadge(html: string): string {
  if (html.includes('id="codaq-badge"')) return html;
  const i = html.lastIndexOf("</body>");
  return i >= 0 ? `${html.slice(0, i)}${BADGE_HTML}${html.slice(i)}` : `${html}${BADGE_HTML}`;
}

