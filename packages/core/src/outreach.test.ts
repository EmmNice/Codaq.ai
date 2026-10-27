import { describe, expect, it } from "vitest";
import { cleanValue, excludedBecause, interpolate, renderOutreach, templateProblems } from "./outreach.js";
import { hasPermission, permissionsForRoles } from "./admin-roles.js";

const legal = { companyName: "ENICE Technology Limited", postalAddress: "12 Example Street\nLagos" };

describe("outreach templates", () => {
  it("fills placeholders per recipient, with fallbacks", () => {
    expect(interpolate("Hi {{first_name|there}}, from {{ sender_first_name }}", { first_name: "Ada", sender_first_name: "Michael" })).toBe("Hi Ada, from Michael");
    expect(interpolate("Hi {{first_name|there}}", {})).toBe("Hi there");
    expect(interpolate("Hi {{first_name}}!", {})).toBe("Hi !");
  });
  it("values can't inject headers, lines or new placeholders", () => {
    expect(cleanValue("Ada\r\nBcc: x@evil.com")).toBe("Ada Bcc: x@evil.com");
    expect(interpolate("Hi {{first_name}}", { first_name: "{{user_id}}" })).toBe("Hi user_id");
    const r = renderOutreach({ subject: "Hello {{first_name}}", body: "x" }, { first_name: "A\nB" }, legal, "https://u");
    expect(r.subject).toBe("Hello A B");
  });
  it("rejects unknown placeholders, multi-line subjects and DIY unsubscribe text", () => {
    expect(templateProblems("Hi", "Hello {{firstname}}")[0]).toMatch(/Unknown placeholder: \{\{firstname\}\}/);
    expect(templateProblems("Hi\nthere", "x").join(" ")).toMatch(/single line/);
    expect(templateProblems("Hi", "Click to unsubscribe").join(" ")).toMatch(/adds the unsubscribe/);
    expect(templateProblems("Hi {{first_name}}", "Hello {{first_name|there}}, I'm {{sender_first_name}}.")).toEqual([]);
  });
  it("always adds the unsubscribe link and the postal address", () => {
    const r = renderOutreach({ subject: "Hi", body: "Hello {{first_name}}\n\n\n\nThanks" }, { first_name: "Ada" }, legal, "https://codaq.example/unsubscribe?t=abc");
    expect(r.text).toContain("Hello Ada\n\nThanks");
    expect(r.text).toContain("Unsubscribe from these emails: https://codaq.example/unsubscribe?t=abc");
    expect(r.text).toContain("ENICE Technology Limited, 12 Example Street, Lagos");
  });
});

describe("outreach audience", () => {
  const now = Date.parse("2026-10-27T00:00:00Z");
  const c = { sub: "s", email: "a@b.co", plan: "PRO", status: "ACTIVE", createdAt: "2026-10-20T00:00:00Z", customerId: "cdq_abc" };
  it("filters by plan, signup age and explicit list", () => {
    expect(excludedBecause(c, {}, now)).toBeNull();
    expect(excludedBecause(c, { plans: ["FREE"] }, now)).toBe("other plan");
    expect(excludedBecause(c, { signedUpMaxDays: 3 }, now)).toBe("signed up too long ago");
    expect(excludedBecause(c, { signedUpMinDays: 3 }, now)).toBeNull();
    expect(excludedBecause(c, { only: ["CDQ_ABC"] }, now)).toBeNull();
    expect(excludedBecause(c, { only: ["other@x.co"] }, now)).toBe("not in the list");
  });
  it("never includes opted-out or inactive accounts", () => {
    expect(excludedBecause({ ...c, optedOut: true }, {}, now)).toBe("opted out");
    expect(excludedBecause({ ...c, status: "BANNED" }, {}, now)).toBe("account not active");
  });
});

describe("outreach permission", () => {
  it("growth admins and super admins can send; other roles can't", () => {
    expect(hasPermission(permissionsForRoles(["GROWTH_ADMIN"]), "outreach:send")).toBe(true);
    expect(hasPermission(permissionsForRoles(["SUPER_ADMIN"]), "outreach:send")).toBe(true);
    expect(hasPermission(permissionsForRoles(["CUSTOMER_SUPPORT_ADMIN"]), "outreach:send")).toBe(false);
    expect(hasPermission(permissionsForRoles(["GROWTH_ADMIN"]), "staff:manage")).toBe(false);
  });
});

describe("starter templates", () => {
  it("every starter is valid and reads like a personal note", async () => {
    const { OUTREACH_STARTERS } = await import("./outreach.js");
    expect(OUTREACH_STARTERS.length).toBeGreaterThanOrEqual(5);
    for (const t of OUTREACH_STARTERS) {
      expect(templateProblems(t.subject, t.body), t.id).toEqual([]);
      expect(t.body.length).toBeLessThan(900);
      expect(t.body).toMatch(/\{\{sender_first_name\}\}\s*$/);
      expect(t.body).not.toMatch(/—/);
    }
  });
});
