/**
 * Amazon Inspector (Layer 2): the project's dependency list is sent as a CycloneDX SBOM to the
 * Inspector Scan API, which matches it against AWS's vulnerability intelligence. No repository or
 * code leaves Codaq: only package names and versions. Used when publishing/deploying and on the
 * weekly rescan of published apps (new vulnerabilities are found after an app ships).
 */
import { InspectorScanClient, ScanSbomCommand } from "@aws-sdk/client-inspector-scan";
import { fingerprintOf, severityFromCvss, severityFromWord, type GateFinding, type GateSeverity } from "@codaq/core";
import { cycloneDx, type Dependency } from "./sbom.js";

const client = new InspectorScanClient({});

interface CdxVuln {
  id: string;
  ratings?: { severity?: string; score?: number; source?: { name?: string } }[];
  description?: string;
  advisories?: { url?: string }[];
  affects?: { ref: string }[];
  properties?: { name: string; value: string }[];
}

export async function inspectSbom(deps: Dependency[], send: (cmd: ScanSbomCommand) => Promise<unknown> = (c) => client.send(c)): Promise<GateFinding[]> {
  if (!deps.length) return [];
  const res = (await send(new ScanSbomCommand({ sbom: cycloneDx(deps) as never, outputFormat: "CYCLONE_DX_1_5" }))) as { sbom?: { vulnerabilities?: CdxVuln[]; components?: { "bom-ref"?: string; name?: string; version?: string; purl?: string }[] } };
  const vulns = res.sbom?.vulnerabilities ?? [];
  const byRef = new Map(deps.map((d) => [`pkg:${d.ecosystem === "PyPI" ? "pypi" : d.ecosystem === "Go" ? "golang" : "npm"}/${d.ecosystem === "npm" && d.name.startsWith("@") ? `%40${d.name.slice(1)}` : d.name}@${d.version}`, d]));
  // Inspector renumbers bom-refs in its answer ("comp-1"); its components carry the purl back.
  const refToPurl = new Map((res.sbom?.components ?? []).filter((c) => c["bom-ref"] && c.purl).map((c) => [c["bom-ref"]!, c.purl!]));
  const out: GateFinding[] = [];
  for (const v of vulns) {
    for (const a of v.affects ?? []) {
      const purl = refToPurl.get(a.ref) ?? a.ref;
      const d = byRef.get(purl) ?? deps.find((x) => purl.includes(`${x.name.replace("@", "%40")}@${x.version}`));
      if (!d) continue;
      const scores = (v.ratings ?? []).map((r) => r.score).filter((s): s is number => typeof s === "number");
      const word = (v.ratings ?? []).map((r) => r.severity).find((s) => s && s !== "none");
      const severity: GateSeverity = scores.length ? severityFromCvss(Math.max(...scores)) : severityFromWord(word, "medium");
      const fixed = (v.properties ?? []).find((p) => /fixed_version/.test(p.name))?.value?.split(/[;,]/)[0]?.replace(/^.*?:/, "");
      const base = {
        tool: "inspector" as const,
        rule: `inspector.${v.id}`,
        severity,
        category: "dependency" as const,
        file: d.file,
        line: 1,
        title: `${d.name}@${d.version}: ${v.id}`,
        explanation: `${d.name} ${d.version} is affected by ${v.id}${v.description ? `: ${v.description.slice(0, 200)}` : "."}`,
        fix: fixed ? `Upgrade ${d.name} to ${fixed} or later.` : `Upgrade ${d.name} to a patched version.`,
        package: { name: d.name, version: d.version, ecosystem: d.ecosystem, ...(fixed ? { fixedIn: fixed } : {}) },
        ids: [v.id],
      };
      out.push({ ...base, fingerprint: fingerprintOf(base) });
    }
  }
  return out;
}
