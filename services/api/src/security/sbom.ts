/**
 * Dependency inventory for vulnerability scanning: exact versions from lockfiles when present,
 * otherwise the lowest version each manifest range allows (marked approximate). Produces a
 * CycloneDX 1.5 SBOM for Amazon Inspector and an npm-style lockfile list for OSV-Scanner.
 */

export interface Dependency {
  name: string;
  version: string;
  ecosystem: "npm" | "PyPI" | "Go";
  file: string;
  /** From a range in a manifest, not a lockfile. */
  approximate: boolean;
  /** The manifest range, when approximate (used to resolve the real version). */
  range?: string;
}

/** "^4.17.15" → "4.17.15"; ">=2,<3" → "2"; "*" / "latest" / git URLs → null. */
export function lowestVersion(range: string): string | null {
  const r = String(range).trim();
  if (!r || /^(\*|latest|x|next)$/i.test(r) || /^(file:|link:|git|https?:|github:|workspace:|npm:)/.test(r)) return null;
  const m = /(\d+(?:\.\d+){0,2}(?:-[\w.]+)?)/.exec(r.split("||")[0]!);
  return m ? m[1]! : null;
}

/** Build tools: they run while the app is built (on Codaq or the customer's machine), never in it. */
const BUILD_TOOLS = /^(vite|@vitejs\/.+|esbuild|rollup|@rollup\/.+|webpack(-.+)?|parcel|typescript|tailwindcss|@tailwindcss\/.+|postcss(-.+)?|autoprefixer|eslint(-.+)?|@eslint\/.+|prettier|vitest|jest|@types\/.+|nodemon|ts-node|tsx|concurrently|launch-editor(-middleware)?)$/;

/**
 * npm packages that only take part in building or testing the app, not in what visitors or the
 * server run: devDependencies (manifest or lockfile "dev": true) and well-known build tools. Their
 * advisories (dev-server path tricks, Windows-only CLI quirks) are reported, but don't block.
 */
export function devOnlyPackages(files: Record<string, string>): Set<string> {
  const runtime = new Set<string>();
  const dev = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    try {
      if (/(^|\/)package\.json$/.test(path) && !/node_modules\//.test(path)) {
        const pkg = JSON.parse(content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        for (const n of Object.keys(pkg.dependencies ?? {})) runtime.add(n);
        for (const n of Object.keys(pkg.devDependencies ?? {})) dev.add(n);
      } else if (/(^|\/)package-lock\.json$/.test(path)) {
        const lock = JSON.parse(content) as { packages?: Record<string, { dev?: boolean }> };
        for (const [key, p] of Object.entries(lock.packages ?? {})) if (key && p.dev) dev.add(key.replace(/^.*node_modules\//, ""));
      }
    } catch {
      /* unreadable: treated as runtime */
    }
  }
  const out = new Set<string>();
  for (const n of dev) if (!runtime.has(n) || BUILD_TOOLS.test(n)) out.add(n);
  for (const n of runtime) if (BUILD_TOOLS.test(n)) out.add(n);
  return out;
}

export function dependencies(files: Record<string, string>): Dependency[] {
  const out = new Map<string, Dependency>();
  const add = (d: Dependency) => {
    const key = `${d.ecosystem}:${d.name}@${d.version}`;
    if (!out.has(key) || (out.get(key)!.approximate && !d.approximate)) out.set(key, d);
  };
  const locked = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)package-lock\.json$/.test(path)) continue;
    try {
      const lock = JSON.parse(content) as { packages?: Record<string, { version?: string; dev?: boolean }>; dependencies?: Record<string, { version?: string }> };
      for (const [key, p] of Object.entries(lock.packages ?? {})) {
        if (!key || !p.version) continue;
        const name = key.replace(/^.*node_modules\//, "");
        add({ name, version: p.version, ecosystem: "npm", file: path, approximate: false });
      }
      for (const [name, p] of Object.entries(lock.dependencies ?? {})) if (p.version) add({ name, version: p.version, ecosystem: "npm", file: path, approximate: false });
      locked.add(path.replace(/package-lock\.json$/, ""));
    } catch {
      /* unreadable lockfile: fall back to the manifest */
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)package\.json$/.test(path) || /node_modules\//.test(path)) continue;
    if (locked.has(path.replace(/package\.json$/, ""))) continue;
    try {
      const pkg = JSON.parse(content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      for (const [name, range] of Object.entries({ ...(pkg.devDependencies ?? {}), ...(pkg.dependencies ?? {}) })) {
        const v = lowestVersion(range);
        if (v) add({ name, version: v, ecosystem: "npm", file: path, approximate: true });
      }
    } catch {
      /* invalid manifest is reported elsewhere */
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)requirements(-[\w]+)?\.txt$/.test(path)) continue;
    for (const raw of content.split("\n")) {
      const line = raw.replace(/#.*/, "").trim();
      const m = /^([A-Za-z0-9_.\-[\]]+?)\s*(==|>=|~=)\s*([\w.]+)/.exec(line);
      if (m) add({ name: m[1]!.replace(/\[.*\]/, "").toLowerCase(), version: m[3]!, ecosystem: "PyPI", file: path, approximate: m[2] !== "==" });
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (!/(^|\/)go\.mod$/.test(path)) continue;
    for (const m of content.matchAll(/^\s*([\w.\-/]+\.[\w.\-/]+)\s+v([\w.\-+]+)/gm)) add({ name: m[1]!, version: m[2]!, ecosystem: "Go", file: path, approximate: false });
  }
  return [...out.values()].slice(0, 2000);
}

const PURL: Record<Dependency["ecosystem"], string> = { npm: "npm", PyPI: "pypi", Go: "golang" };
const purl = (d: Dependency) => {
  const name = d.ecosystem === "npm" && d.name.startsWith("@") ? `%40${d.name.slice(1)}` : d.name;
  return `pkg:${PURL[d.ecosystem]}/${name}@${d.version}`;
};

export function cycloneDx(deps: Dependency[]): Record<string, unknown> {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    components: deps.map((d) => ({ type: "library", name: d.name, version: d.version, purl: purl(d), "bom-ref": purl(d) })),
  };
}

/** A minimal npm v3 lockfile OSV-Scanner understands, for dependencies without a real lockfile. */
export function syntheticNpmLock(deps: Dependency[]): string {
  const packages: Record<string, unknown> = { "": { name: "codaq-scan", version: "0.0.0" } };
  for (const d of deps.filter((x) => x.ecosystem === "npm")) packages[`node_modules/${d.name}`] = { version: d.version, resolved: `https://registry.npmjs.org/${d.name}/-/${d.name.split("/").pop()}-${d.version}.tgz` };
  return JSON.stringify({ name: "codaq-scan", version: "0.0.0", lockfileVersion: 3, requires: true, packages }, null, 2);
}
