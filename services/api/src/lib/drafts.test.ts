import { describe, expect, it } from "vitest";
import { applyDraft, Checkpointer, draftDecision, filesSignature, requiredFailures, type Draft, type DraftMeta, type DraftStore } from "./drafts.js";
import { absorbUserEdits, mergeTaskChanges } from "./merge.js";
import { HttpError } from "./http.js";

const APP = {
  "index.html": '<div id="root"></div>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n",
};
const BROKEN = { ...APP, "src/App.jsx": "export default function App() { return <h1>Hi</h1>; \n" };

function memStore(): DraftStore & { items: Map<string, Draft> } {
  const items = new Map<string, Draft>();
  return {
    items,
    put: async (_o, d) => void items.set(d.draftId, structuredClone(d)),
    get: async (_o, _p, id) => (items.has(id) ? structuredClone(items.get(id)!) : null),
    meta: async (_p, id) => {
      const d = items.get(id);
      if (!d) return null;
      const { files: _f, ...m } = d;
      void _f;
      return m as DraftMeta;
    },
    list: async () => [...items.values()],
    remove: async (_o, _p, id) => void items.delete(id),
    mark: async (_p, id, kind) => {
      const d = items.get(id);
      if (!d) throw new Error("ConditionalCheckFailed");
      d.kind = kind;
    },
  };
}
const draft = (over: Partial<Draft> = {}): Draft => ({ draftId: "d-1", projectId: "p", generationId: "g", kind: "failed", baseVersion: 3, failures: ["x"], changed: [], prompt: "", sub: "u", createdAt: "t", updatedAt: "t", seq: 1, files: {}, ...over });

describe("required checks and the hold decision", () => {
  it("a broken build is a required failure; design advice isn't", () => {
    expect(requiredFailures(APP)).toEqual([]);
    expect(requiredFailures(BROKEN)[0]).toMatch(/^src\/App\.jsx: /);
    expect(requiredFailures(APP, { browser: { rendered: false, pageErrors: ["TypeError: x is undefined\n  at y"] }, designReview: { passed: false } })).toEqual([
      "The app renders nothing in the browser (blank page).",
      "runtime error: TypeError: x is undefined",
    ]);
    expect(requiredFailures({ "server/index.js": "x" }, { backend: { failures: ["GET /health returned 500"] } })).toEqual(["GET /health returned 500"]);
  });

  it("holds a failing result only when the last version worked", () => {
    expect(draftDecision({ startFiles: APP, files: BROKEN, userStopped: false }).hold).toBe(true);
    expect(draftDecision({ startFiles: APP, files: APP, userStopped: false }).hold).toBe(false);
    // already broken, or a brand-new project: nothing better to keep, so save as before
    expect(draftDecision({ startFiles: BROKEN, files: BROKEN, userStopped: false }).hold).toBe(false);
    expect(draftDecision({ startFiles: {}, files: BROKEN, userStopped: false }).hold).toBe(false);
    expect(draftDecision({ startFiles: APP, files: BROKEN, userStopped: true }).hold).toBe(false);
  });
});

describe("checkpoints", () => {
  it("save only when something changed, at most every interval, and on demand", async () => {
    let t = 0;
    const saved: number[] = [];
    let sig = "a";
    const cp = new Checkpointer(async (seq) => void saved.push(seq), () => sig, 10_000, () => t);
    expect(await cp.maybe()).toBe(true);
    expect(await cp.maybe()).toBe(false); // nothing changed
    sig = "b";
    t = 5_000;
    expect(await cp.maybe()).toBe(false); // too soon
    expect(await cp.maybe(true)).toBe(true); // forced (task end / crash)
    sig = "c";
    t = 20_000;
    expect(await cp.maybe()).toBe(true);
    expect(saved).toEqual([1, 2, 3]);
  });

  it("a failed save is retried next time", async () => {
    let fail = true;
    const cp = new Checkpointer(async () => {
      if (fail) throw new Error("S3 down");
    }, () => "x", 0);
    expect(await cp.maybe()).toBe(false);
    fail = false;
    expect(await cp.maybe()).toBe(true);
  });

  it("signature changes with content and deletions", () => {
    expect(filesSignature({ a: "1" }, ["a"])).not.toBe(filesSignature({ a: "2" }, ["a"]));
    expect(filesSignature({ a: "1" }, ["a", "b"])).not.toBe(filesSignature({ a: "1", b: "" }, ["a", "b"]));
  });
});

describe("live user edits during a task", () => {
  const base = { "a.js": "a0", "b.js": "b0", "c.js": "c0" };
  it("takes in files only the user changed, and the user wins on files both changed", () => {
    const ours = { "a.js": "a-agent", "b.js": "b0", "c.js": "c0", "new.js": "agent-new" };
    const theirs = { "a.js": "a-user", "b.js": "b-user", "c.js": "c0", "user.js": "u" };
    const r = absorbUserEdits(base, ours, theirs);
    expect(r.taken).toEqual(["b.js", "user.js"]);
    expect(r.conflicts).toEqual(["a.js"]);
    expect(r.setAside).toEqual({ "a.js": "a-agent" });
    expect(r.ours).toEqual({ "a.js": "a-user", "b.js": "b-user", "c.js": "c0", "new.js": "agent-new", "user.js": "u" });
    expect(r.base).toEqual({ "a.js": "a-user", "b.js": "b-user", "c.js": "c0", "user.js": "u" });
    // the final save onto the user's version then keeps everything: the user's edits and the agent's new work
    const final = mergeTaskChanges(r.base, { ...r.ours, "a.js": "a-user + agent" }, theirs);
    expect(final.conflicts).toEqual([]);
    expect(final.files).toEqual({ "a.js": "a-user + agent", "b.js": "b-user", "c.js": "c0", "new.js": "agent-new", "user.js": "u" });
  });

  it("a file the user deleted is deleted; identical edits aren't conflicts", () => {
    const r = absorbUserEdits(base, { ...base, "b.js": "same" }, { "a.js": "a0", "b.js": "same" });
    expect(r.ours).toEqual({ "a.js": "a0", "b.js": "same" });
    expect(r.conflicts).toEqual([]);
    expect(r.taken).toEqual(["c.js"]);
  });

  it("no user edits: nothing changes", () => {
    const r = absorbUserEdits(base, { ...base, "a.js": "x" }, base);
    expect(r.ours).toEqual({ ...base, "a.js": "x" });
    expect(r.taken).toEqual([]);
  });
});

describe("apply a draft", () => {
  it("replays the draft onto the latest version and keeps edits made since", async () => {
    const store = memStore();
    await store.put("o", draft({ baseVersion: 3, files: { "a.js": "a-draft", "b.js": "b0", "n.js": "new" } }));
    const saved: { files: Record<string, string>; v: number }[] = [];
    const r = await applyDraft("o", "p", "d-1", {
      drafts: store,
      current: async () => ({ version: 5, files: { "a.js": "a0", "b.js": "b-user" } }),
      versionFiles: async () => ({ "a.js": "a0", "b.js": "b0" }),
      save: async (files, v) => (saved.push({ files, v }), 6),
      isConflict: () => false,
    });
    expect(r).toEqual({ version: 6, conflicts: [], applied: ["a.js", "n.js"] });
    expect(saved[0]).toEqual({ files: { "a.js": "a-draft", "b.js": "b-user", "n.js": "new" }, v: 5 });
    expect(store.items.has("d-1")).toBe(false);
  });

  it("retries on a concurrent save, and reports conflicts (the user's version wins)", async () => {
    const store = memStore();
    await store.put("o", draft({ baseVersion: 1, files: { "a.js": "a-draft" } }));
    let version = 1;
    let calls = 0;
    const conflict = new Error("conflict");
    const r = await applyDraft("o", "p", "d-1", {
      drafts: store,
      current: async () => ({ version, files: { "a.js": version === 1 ? "a0" : "a-user" } }),
      versionFiles: async () => ({ "a.js": "a0" }),
      save: async (_f, v) => {
        if (++calls === 1) {
          version = 2; // someone saved in between
          throw conflict;
        }
        return v + 1;
      },
      isConflict: (e) => e === conflict,
    });
    expect(r.conflicts).toEqual(["a.js"]);
    expect(r.version).toBe(3);
  });

  it("an unknown draft is a 404", async () => {
    await expect(applyDraft("o", "p", "nope", { drafts: memStore(), current: async () => ({ version: 0, files: {} }), versionFiles: async () => ({}), save: async () => 1, isConflict: () => false })).rejects.toBeInstanceOf(HttpError);
  });
});
