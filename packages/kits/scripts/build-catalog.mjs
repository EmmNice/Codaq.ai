// Packs modules/ and templates/ into src/catalog.generated.json (bundled into the API) and writes
// each assembled template to .assembled/<id>/ for the tests.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const readTree = (dir) => {
  try {
    return Object.fromEntries(walk(dir).sort().map((p) => [relative(dir, p).split("\\").join("/"), readFileSync(p, "utf8")]));
  } catch {
    return {};
  }
};
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

const modules = {};
for (const id of readdirSync(join(root, "modules")).sort()) {
  const dir = join(root, "modules", id);
  const manifest = JSON.parse(readFileSync(join(dir, "module.json"), "utf8"));
  if (manifest.id !== id) throw new Error(`module ${id}: id mismatch`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error(`module ${id}: version must be semver`);
  const files = readTree(join(dir, "files"));
  const scaffold = readTree(join(dir, "scaffold"));
  modules[id] = { ...manifest, scaffold: undefined, files, scaffoldFiles: scaffold, hashes: Object.fromEntries(Object.entries(files).map(([p, c]) => [p, sha(c)])) };
}
for (const m of Object.values(modules)) for (const r of m.requires ?? []) if (!modules[r]) throw new Error(`module ${m.id} requires unknown module ${r}`);

/** Module ids in install order (dependencies first). */
function resolve(ids) {
  const out = [];
  const visit = (id, path = []) => {
    if (path.includes(id)) throw new Error(`module cycle: ${[...path, id].join(" → ")}`);
    if (out.includes(id)) return;
    for (const r of modules[id].requires ?? []) visit(r, [...path, id]);
    out.push(id);
  };
  ids.forEach((id) => visit(id));
  return out;
}

const merge = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = v && typeof v === "object" && !Array.isArray(v) && typeof out[k] === "object" ? merge(out[k], v) : v;
  return out;
};

const templates = {};
rmSync(join(root, ".assembled"), { recursive: true, force: true });
for (const id of readdirSync(join(root, "templates")).sort()) {
  const dir = join(root, "templates", id);
  const manifest = JSON.parse(readFileSync(join(dir, "template.json"), "utf8"));
  if (manifest.id !== id) throw new Error(`template ${id}: id mismatch`);
  const own = readTree(join(dir, "files"));
  const order = resolve(manifest.modules ?? []);
  const files = {};
  const packages = {};
  for (const mid of order) {
    Object.assign(files, modules[mid].files);
    for (const [p, v] of Object.entries(modules[mid].packages ?? {})) packages[p] = merge(packages[p] ?? {}, v);
  }
  for (const [p, c] of Object.entries(own)) {
    if (p.endsWith("package.json")) packages[p] = merge(packages[p] ?? {}, JSON.parse(c));
    else files[p] = c;
  }
  for (const [p, v] of Object.entries(packages)) files[p] = JSON.stringify(v, null, 2) + "\n";
  const kit = { template: { id, version: manifest.version }, modules: Object.fromEntries(order.map((m) => [m, modules[m].version])) };
  files["codaq.kit.json"] = JSON.stringify(kit, null, 2) + "\n";
  const size = Object.values(files).reduce((s, c) => s + c.length, 0);
  if (Object.keys(files).length > 150 || size > 1_200_000) throw new Error(`template ${id} is too big (${Object.keys(files).length} files, ${size} bytes)`);
  templates[id] = { ...manifest, modules: order, files };
  for (const [p, c] of Object.entries(files)) {
    const out = join(root, ".assembled", id, p);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, c);
  }
}

// Every module together, for the module tests.
{
  const all = {};
  for (const mid of resolve(Object.keys(modules))) Object.assign(all, modules[mid].files, modules[mid].scaffoldFiles);
  const packages = {};
  for (const mid of resolve(Object.keys(modules))) for (const [p, v] of Object.entries(modules[mid].packages ?? {})) packages[p] = merge(packages[p] ?? {}, v);
  for (const [p, v] of Object.entries(packages)) all[p] = JSON.stringify(v, null, 2) + "\n";
  for (const [p, c] of Object.entries(all)) {
    const out = join(root, ".assembled", "_modules", p);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, c);
  }
}

writeFileSync(join(root, "src", "catalog.generated.json"), JSON.stringify({ modules, templates }) + "\n");
console.log(`catalog: ${Object.keys(modules).length} modules, ${Object.keys(templates).length} templates`);
