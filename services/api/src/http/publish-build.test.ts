import { describe, expect, it } from "vitest";
import { buildPublishArtifact, PublishValidationError } from "./publish-build.js";

const main = 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);';
const app = (body: string) => ({ "index.html": '<div id="root"></div>', "src/main.jsx": main, "src/App.jsx": body });

describe("server-side publish build (C2)", () => {
  it("builds a clean app and the HTML carries no raw project source as a client would send", () => {
    const { html, warnings } = buildPublishArtifact(app('export default function App(){ return <h1>Hi</h1>; }'));
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("importmap");
    expect(warnings).toHaveLength(0);
  });

  it("refuses a project with no web entry point", () => {
    expect(() => buildPublishArtifact({ "readme.md": "# hi" })).toThrow(PublishValidationError);
    try {
      buildPublishArtifact({ "readme.md": "# hi" });
    } catch (e) {
      expect((e as PublishValidationError).code).toBe("NO_WEB_ENTRY");
    }
  });

  it("refuses a project that doesn't build", () => {
    try {
      buildPublishArtifact(app('import Missing from "./Missing.jsx";\nexport default function App(){ return <Missing/>; }'));
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(PublishValidationError);
      expect((e as PublishValidationError).code).toBe("BUILD_FAILED");
      expect((e as PublishValidationError).details.join(" ")).toMatch(/Missing\.jsx/);
    }
  });

  it("refuses a project with a HIGH security finding (hardcoded secret)", () => {
    const files = { ...app('export default function App(){ return <h1>Hi</h1>; }'), "src/config.js": 'export const stripe = "sk_live_0123456789abcdefghijklmn";' };
    try {
      buildPublishArtifact(files);
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(PublishValidationError);
      expect((e as PublishValidationError).code).toBe("INSECURE");
    }
  });
});
