/**
 * Server-side build and validation for publishing and bring-your-own-cloud deploys.
 *
 * The client used to send the final HTML, which the platform stored verbatim — so anyone could
 * publish arbitrary HTML on the apps domain (audit 2026-10-23). Now the server always builds the
 * single-file app itself from the project's saved files with the same builder the preview uses,
 * and refuses to publish anything that fails the build or has a HIGH security finding.
 */
import { scanFiles, type Finding } from "@codaq/core";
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
export function buildPublishArtifact(files: FileMap): PublishArtifact {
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
  return { html: previewDocument(build, { reportErrors: false }), warnings: findings.filter((f) => f.severity !== "HIGH") };
}
