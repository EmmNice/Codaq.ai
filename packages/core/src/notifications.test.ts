import { describe, expect, it } from "vitest";
import { mayEmail, notificationPrefs } from "./notifications.js";
import { exportReady, weeklyRecap } from "./email/templates.js";

describe("notification preferences", () => {
  it("everything is on by default", () => {
    expect(notificationPrefs(undefined)).toEqual({ productEmails: true, agentRunEmail: true, recapEmail: true, promoEmails: true, topics: { updates: true, tips: true, offers: true, events: true } });
    expect(mayEmail(undefined, "recap")).toBe(true);
  });
  it("each switch turns its email off; the master switch turns off both", () => {
    expect(mayEmail({ recapEmail: false }, "recap")).toBe(false);
    expect(mayEmail({ recapEmail: false }, "agentRun")).toBe(true);
    expect(mayEmail({ productEmails: false }, "agentRun")).toBe(false);
    expect(mayEmail({ productEmails: false }, "recap")).toBe(false);
  });
  it("an export the customer asked for is always delivered", () => {
    expect(mayEmail({ productEmails: false }, "export")).toBe(true);
  });
});

describe("recap and export emails", () => {
  it("escape the AI's text and link to the notification settings", () => {
    const e = weeklyRecap({ weekLabel: "week of 19 Oct", highlights: ["Built <b>Maison</b>"], nextSteps: ["Add a cart"], stats: [["Agent tasks", "3"]], appUrl: "https://x/home", preferencesUrl: "https://x/settings?tab=notifications" });
    expect(e.html).toContain("Built &lt;b&gt;Maison&lt;/b&gt;");
    expect(e.html).toContain("https://x/settings?tab=notifications");
    expect(e.text).toContain("Add a cart");
  });
  it("the export email says how long the link works", () => {
    const e = exportReady({ count: 4, url: "https://x/settings?tab=data&export=abc", expiresOn: "Sun, 01 Nov 2026" });
    expect(e.subject).toMatch(/ready to download/);
    expect(e.text).toContain("Sun, 01 Nov 2026");
  });
});
