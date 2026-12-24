#!/usr/bin/env node
// Downloads the pinned security scanners for the scanner Lambdas (and for local tests), verifying
// each file against the SHA-256 published by its project. Cached in infra/.scanners/<arch>/.
//   node scripts/fetch-scanners.mjs            → arm64 (Lambda)
//   node scripts/fetch-scanners.mjs host       → this machine's architecture (tests)
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { arch as hostArch } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", ".scanners");
const want = process.argv[2] === "host" ? (hostArch() === "arm64" ? "arm64" : "x64") : "arm64";

// Versions and checksums: update together (from each release's published checksums).
const TOOLS = {
  arm64: [
    { layer: "core", bin: "gitleaks", url: "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_arm64.tar.gz", sha256: "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080", tar: true },
    { layer: "core", bin: "opengrep", url: "https://github.com/opengrep/opengrep/releases/download/v1.32.0/opengrep_manylinux_aarch64", sha256: "dc6229319c0d68948733053786a5614873947e5ec1d4669cc0e94ae9038cb99d" },
    { layer: "core", bin: "osv-scanner", url: "https://github.com/google/osv-scanner/releases/download/v2.7.0/osv-scanner_linux_arm64", sha256: "4061ef4c021ed3c47f203b818f337e351336cc5cd67c0274fc36bd1dfc728dd7" },
    { layer: "iac", bin: "trivy", url: "https://github.com/aquasecurity/trivy/releases/download/v0.76.1/trivy_0.76.1_Linux-ARM64.tar.gz", sha256: "e174dff2a6dba5e3ae41f8d0537a6324405bd08132497340304c6b20e0f16a1f", tar: true },
  ],
  x64: [
    { layer: "core", bin: "gitleaks", url: "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz", sha256: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb", tar: true },
    { layer: "core", bin: "opengrep", url: "https://github.com/opengrep/opengrep/releases/download/v1.32.0/opengrep_manylinux_x86", sha256: "7360d60174880bd9214f2dfbe439b7bce82b7a3d44cfe945ba833c85cc8bda75" },
    { layer: "core", bin: "osv-scanner", url: "https://github.com/google/osv-scanner/releases/download/v2.7.0/osv-scanner_linux_amd64", sha256: "160c6253e2922e9e0a6a9771c5c4c40a4b3c6090b34a3cdd5e80c96cc2e4218b" },
    { layer: "iac", bin: "trivy", url: "https://github.com/aquasecurity/trivy/releases/download/v0.76.1/trivy_0.76.1_Linux-64bit.tar.gz", sha256: "c7cbe3137fb8a48a17574bede3dd6beb16742d1e9772929940fc90082c39d9c0", tar: true },
  ],
};

for (const t of TOOLS[want]) {
  // Lambda layers are unpacked under /opt: <layer>/scanners/<bin> → /opt/scanners/<bin>.
  const dir = join(root, want, t.layer, "scanners");
  const target = join(dir, t.bin);
  const stamp = `${target}.sha256`;
  if (existsSync(target) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === t.sha256) continue;
  mkdirSync(dir, { recursive: true });
  process.stdout.write(`fetching ${t.bin} (${want})… `);
  const res = await fetch(t.url);
  if (!res.ok) throw new Error(`${t.url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sum = createHash("sha256").update(buf).digest("hex");
  if (sum !== t.sha256) throw new Error(`${t.bin}: checksum mismatch (got ${sum}). Refusing to use it.`);
  if (t.tar) {
    const tmp = join(dir, `.${t.bin}.tgz`);
    writeFileSync(tmp, buf);
    execFileSync("tar", ["xzf", tmp, "-C", dir, t.bin]);
    rmSync(tmp);
  } else {
    writeFileSync(`${target}.part`, buf);
    renameSync(`${target}.part`, target);
  }
  chmodSync(target, 0o755);
  writeFileSync(stamp, t.sha256);
  console.log("ok");
}
console.log(`scanners ready in ${join(root, want)}`);
