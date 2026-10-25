/**
 * Scanner Lambda: runs Gitleaks, Opengrep and OSV-Scanner (core) or Trivy (iac) on the files it
 * is given and returns normalized findings. The binaries come from Lambda layers in /opt/scanners
 * (pinned, checksum-verified by infra/scripts/fetch-scanners.mjs). No customer data is stored:
 * files are written to /tmp for the scan and deleted afterwards.
 */
import type { GateTool } from "@codaq/core";
import { runScanners } from "./scanners.js";

interface Event {
  files: Record<string, string>;
  tools?: GateTool[];
}

const ALLOWED: Record<string, GateTool[]> = {
  core: ["gitleaks", "opengrep", "osv"],
  iac: ["trivy"],
};

export const main = async (event: Event) => {
  const allowed = ALLOWED[process.env.SCANNER_KIND ?? "core"] ?? [];
  if (!event?.files || typeof event.files !== "object") throw new Error("files required");
  const tools = (event.tools ?? allowed).filter((t) => allowed.includes(t));
  const started = Date.now();
  const out = await runScanners({ files: event.files, tools, timeoutMs: Number(process.env.SCANNER_TOOL_TIMEOUT_MS ?? 50_000) });
  console.log(JSON.stringify({ event: "SCAN", files: Object.keys(event.files).length, ms: Date.now() - started, tools: out.tools.map((t) => `${t.tool}:${t.ok ? "ok" : "fail"}:${t.findings}`) }));
  return out;
};
