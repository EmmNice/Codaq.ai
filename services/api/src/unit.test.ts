import { describe, expect, it } from "vitest";
import { parseAgentOutput, projectContext } from "./agent/prompt.js";
import { validatePath } from "./lib/projects.js";
import { signSignup, verifySignup } from "./lib/secrets.js";

describe("agent output parser", () => {
  it("extracts message, complete files and deletes", () => {
    const out = parseAgentOutput(
      'I will build a counter.\n<file path="src/App.jsx">\nexport default function App() {}\n</file>\n<delete path="src/old.jsx" />',
    );
    expect(out.message).toBe("I will build a counter.");
    expect(out.files).toEqual({ "src/App.jsx": "export default function App() {}\n" });
    expect(out.deletes).toEqual(["src/old.jsx"]);
  });

  it("discards an unterminated file (generation stopped mid-stream)", () => {
    const out = parseAgentOutput('<file path="a.js">\nok\n</file>\n<file path="b.js">\nhalf');
    expect(Object.keys(out.files)).toEqual(["a.js"]);
  });

  it("strips stray markdown fences", () => {
    const out = parseAgentOutput('<file path="a.js">\n```jsx\nx\n```\n</file>');
    expect(out.files["a.js"]).toBe("x\n");
  });

  it("caps context size", () => {
    const big = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`f${i}.js`, "x".repeat(10_000)]));
    const ctx = projectContext(big);
    expect(ctx.length).toBeLessThan(170_000);
    expect(ctx).toContain("Omitted for length");
  });
});

describe("path validation", () => {
  it("rejects traversal and absolute paths", () => {
    expect(validatePath("./src/App.jsx")).toBe("src/App.jsx");
    for (const bad of ["../etc/passwd", "src/../../x", ".git/config", "a\\b", ""]) {
      expect(() => validatePath(bad)).toThrow();
    }
  });
});

describe("sign-up token", () => {
  it("verifies only for the same email, key and within 10 minutes", () => {
    const t = signSignup("k", "A@x.com", "1.2.3.4");
    expect(verifySignup("k", "a@x.com", t)).toEqual({ ip: "1.2.3.4" });
    expect(verifySignup("k", "b@x.com", t)).toBeNull();
    expect(verifySignup("other", "a@x.com", t)).toBeNull();
    const old = signSignup("k", "a@x.com", "1.2.3.4", Date.now() - 11 * 60_000);
    expect(verifySignup("k", "a@x.com", old)).toBeNull();
    expect(verifySignup("k", "a@x.com", "garbage")).toBeNull();
  });
});

describe("structured agent output", () => {
  it("extracts plan steps, files and summary", () => {
    const out = parseAgentOutput(
      '<plan>\n- Set up layout\n- Add product grid\n</plan>\n<file path="src/App.jsx">\nx\n</file>\n<summary>\nBuilt a store.\n</summary>',
    );
    expect(out.plan).toEqual(["Set up layout", "Add product grid"]);
    expect(out.message).toBe("Built a store.");
    expect(Object.keys(out.files)).toEqual(["src/App.jsx"]);
  });
  it("falls back to prose when there is no summary", () => {
    expect(parseAgentOutput("Sure, here it is.\n<file path=\"a.js\">\n1\n</file>").message).toBe("Sure, here it is.");
  });
});
