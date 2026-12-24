import { describe, expect, it } from "vitest";
import { showsBadge, withBadge } from "./publish-build.js";

describe('"Made with Codaq" badge', () => {
  it("is always shown on Free, even if hidden was requested", () => {
    expect(showsBadge("FREE", { hideBadge: true })).toBe(true);
  });
  it("is shown on paid plans until the owner hides it", () => {
    expect(showsBadge("PRO", {})).toBe(true);
    expect(showsBadge("PRO", { hideBadge: true })).toBe(false);
    expect(showsBadge("SCALE", { hideBadge: true })).toBe(false);
  });
  it("is inserted once, before </body>", () => {
    const html = withBadge("<html><body><div id=root></div></body></html>");
    expect(html.indexOf('id="codaq-badge"')).toBeLessThan(html.indexOf("</body>"));
    expect(withBadge(html).match(/codaq-badge/g)?.length).toBe(1);
    expect(withBadge("<div>no body</div>")).toContain("Made with Codaq");
  });
});
