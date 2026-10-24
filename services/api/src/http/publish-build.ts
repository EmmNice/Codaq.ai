/**
 * Server-side build and validation for publishing and bring-your-own-cloud deploys.
 *
 * The client used to send the final HTML, which the platform stored verbatim — so anyone could
 * publish arbitrary HTML on the apps domain (audit 2026-10-23). Now the server always builds the
 * single-file app itself from the project's saved files with the same builder the preview uses,
 * and refuses to publish anything that fails the build or has a HIGH security finding.
 */
import { limitsFor, scanFiles, type Finding } from "@codaq/core";
import { buildApp, previewDocument, type FileMap } from "@codaq/core/preview";

export class PublishValidationError extends Error {
  constructor(
    readonly code: "BUILD_FAILED" | "NO_WEB_ENTRY" | "INSECURE",
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

export interface PublishArtifact {
  html: string;
  /** HIGH findings are fatal; these are the MEDIUM/LOW ones, surfaced to the user. */
  warnings: Finding[];
}

/** Builds the publishable HTML from saved files, or throws PublishValidationError. */
/** Small "Made with Codaq" link, bottom-right. Plain HTML/CSS (no script), so it works under the apps CSP. */
export const BADGE_HTML = `<a href="https://getcodaq.com/?ref=badge" target="_blank" rel="noopener" id="codaq-badge" style="position:fixed;right:12px;bottom:12px;z-index:2147483647;display:inline-flex;align-items:center;gap:6px;padding:6px 10px 6px 8px;border-radius:999px;background:#0B0B0E;color:#fff;font:600 12px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.12)"><span style="display:inline-block;width:14px;height:14px;border-radius:4px;background:linear-gradient(135deg,#FF5BE6,#FF13F0 55%,#D10FC4)"></span>Made with Codaq</a>`;

/** Adds the badge just before </body> (or at the end when there is no body tag). */
export function withBadge(html: string): string {
  if (html.includes('id="codaq-badge"')) return html;
  const i = html.lastIndexOf("</body>");
  return i >= 0 ? `${html.slice(0, i)}${BADGE_HTML}${html.slice(i)}` : `${html}${BADGE_HTML}`;
}

/** Whether a project's published output carries the badge: always on Free; off only when a paid plan chose to hide it. */
export function showsBadge(plan: string | undefined, project: { hideBadge?: boolean }): boolean {
  return !(limitsFor(plan).removeBadge && project.hideBadge === true);
}

export function buildPublishArtifact(files: FileMap, opts: { badge?: boolean } = {}): PublishArtifact {
  const build = buildApp(files, "publish");
  if (!build.entry) {
    throw new PublishValidationError("NO_WEB_ENTRY", "This project has no web app to publish (expected src/main.jsx or src/App.jsx).");
  }
  if (build.errors.length) {
    throw new PublishValidationError(
      "BUILD_FAILED",
      "The app doesn't build, so it can't be published. Fix these and try again.",
      build.errors.map((e) => `${e.file}: ${e.message}`),
    );
  }
  const findings = scanFiles(files);
  const high = findings.filter((f) => f.severity === "HIGH");
  if (high.length) {
    throw new PublishValidationError(
      "INSECURE",
      "The app has security issues that must be fixed before it can go live.",
      high.map((f) => `${f.file}:${f.line} ${f.message}`),
    );
  }
  const html = previewDocument(build, { reportErrors: false });
  return { html: opts.badge === false ? html : withBadge(html), warnings: findings.filter((f) => f.severity !== "HIGH") };
}
