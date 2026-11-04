import { describe, expect, it } from "vitest";
import {
  billingNotice,
  buildComplete,
  buildFailed,
  creditAlert,
  loginCode,
  maintenanceNotice,
  passwordReset,
  securityAlert,
  securityChange,
  supportConfirmation,
  verifyEmailCode,
  welcome,
  type EmailContent,
} from "./templates.js";

const links = { appUrl: "https://app.getcodaq.com", supportEmail: "support@getcodaq.com" };

/** Every template must produce a subject, a responsive HTML doc, and a plain-text alternative. */
function assertWellFormed(e: EmailContent) {
  expect(e.subject.length).toBeGreaterThan(3);
  expect(e.subject.length).toBeLessThanOrEqual(120);
  expect(e.html).toMatch(/^<!doctype html>/i);
  expect(e.html).toContain("Codaq");
  expect(e.html).toContain("viewport"); // responsive
  expect(e.html).toContain("display:none"); // hidden preheader
  expect(e.text.length).toBeGreaterThan(20);
  expect(e.text).not.toMatch(/<[a-z]+[ >]/i); // text has no HTML tags
  // Footer identity + support contact present in both parts.
  expect(e.text).toContain("getcodaq.com");
}

const all: [string, EmailContent][] = [
  ["verifyEmailCode", verifyEmailCode({ code: "483921" }, links)],
  ["loginCode", loginCode({ code: "771002" }, links)],
  ["passwordReset", passwordReset({ resetUrl: "https://app.getcodaq.com/reset?token=abc" }, links)],
  ["securityChange", securityChange({ change: "Password changed", whenIso: "2026-10-23T12:00:00Z", ip: "1.2.3.4" }, links)],
  ["welcome", welcome({ name: "Sam" }, links)],
  ["buildComplete", buildComplete({ projectName: "Brew & Co", projectUrl: "https://app.getcodaq.com/p/1", previewUrl: "https://preview/1", summary: "Added checkout." }, links)],
  ["buildFailed", buildFailed({ projectName: "Brew & Co", reason: "The app renders a blank page.", projectUrl: "https://app.getcodaq.com/p/1" }, links)],
  ["creditAlert-low", creditAlert({ kind: "low", balanceUsd: "$1.20", upgradeUrl: "https://app.getcodaq.com/billing" }, links)],
  ["creditAlert-out", creditAlert({ kind: "exhausted", balanceUsd: "$0.00", upgradeUrl: "https://app.getcodaq.com/billing" }, links)],
  ["billing-ok", billingNotice({ kind: "payment_succeeded", plan: "Pro", amountUsd: "$20.00", invoiceUrl: "https://inv" }, links)],
  ["billing-failed", billingNotice({ kind: "payment_failed", amountUsd: "$20.00", nextAttempt: "Oct 25" }, links)],
  ["billing-sub", billingNotice({ kind: "subscription_updated", plan: "Scale" }, links)],
  ["securityAlert", securityAlert({ title: "New sign-in from a new device", detail: "A new device signed in.", actionUrl: "https://app.getcodaq.com/security" }, links)],
  ["supportConfirmation", supportConfirmation({ ticketId: "8F2A", subject: "Can't deploy" }, links)],
  ["maintenance", maintenanceNotice({ title: "Scheduled maintenance", detail: "Brief downtime expected.", windowText: "Sun 02:00–03:00 UTC" }, links)],
];

describe("branded email templates", () => {
  it.each(all)("%s is well-formed (subject, responsive HTML, plain text)", (_name, email) => {
    assertWellFormed(email);
  });

  it("verification/reset emails embed the code/link but never a password", () => {
    const v = verifyEmailCode({ code: "483921" }, links);
    expect(v.html).toContain("483921");
    expect(v.text).toContain("483921");
    const r = passwordReset({ resetUrl: "https://app.getcodaq.com/reset?token=SECRET" }, links);
    expect(r.html).toContain("token=SECRET"); // link present
    expect(r.text).toContain("token=SECRET");
    for (const [, e] of all) expect(e.html.toLowerCase()).not.toContain("password:"); // never a literal password
  });

  it("plain text renders links as 'label (url)' and buttons as 'label: url'", () => {
    const r = passwordReset({ resetUrl: "https://app.getcodaq.com/reset?token=abc" }, links);
    expect(r.text).toContain("Reset password: https://app.getcodaq.com/reset?token=abc");
  });

  it("escapes untrusted content in both HTML and text (no injection)", () => {
    const e = buildFailed({ projectName: "<script>alert(1)</script>", reason: "<b>boom</b>", projectUrl: "https://x" }, links);
    expect(e.html).not.toContain("<script>alert(1)</script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.text).toContain("<script>alert(1)</script>"); // text is literal (not executable) and tag-free of our markup
  });

  it("security emails route to the security address and warn clearly", () => {
    const e = securityAlert({ title: "Suspicious activity", detail: "Multiple failed logins." }, links);
    expect(e.html).toContain("security@getcodaq.com");
    expect(e.subject.toLowerCase()).toContain("security alert");
  });

  it("uses the injected app/support links, not hard-coded ones", () => {
    const e = welcome({ name: "Sam" }, { appUrl: "https://custom.example", supportEmail: "help@custom.example" });
    expect(e.html).toContain("https://custom.example");
    expect(e.html).toContain("help@custom.example");
  });
});
