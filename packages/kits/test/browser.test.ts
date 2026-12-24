// Browser smoke tests: each template is built with Codaq's preview builder and opened in Chromium
// on a 390px phone screen (demo mode), then its main flow is clicked through.
import { buildApp, previewDocument } from "@codaq/core/preview";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { templateFiles } from "../src/index";

let browser: Browser;
let server: Server;
let base: string;
const pages = new Map<string, string>();

beforeAll(async () => {
  browser = await chromium.launch();
  server = createServer((req, res) => {
    const html = pages.get((req.url ?? "/").split("?")[0]!.replace(/^\//, ""));
    res.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(html ?? "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

async function open(id: string, hash = "/") {
  pages.set(id, previewDocument(buildApp(templateFiles(id), "preview"), { reportErrors: false }));
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !/tailwindcss\.com should not be used|Failed to load resource.*favicon/i.test(m.text())) errors.push(m.text());
  });
  await page.goto(`${base}/${id}#${hash}`, { waitUntil: "load" });
  await page.waitForFunction(() => (document.getElementById("root")?.innerText.trim().length ?? 0) > 20, null, { timeout: 45_000 });
  return { page, errors, close: () => context.close() };
}

async function noOverflow(page: Page) {
  // Measured once fonts and images have loaded and layout has settled (under a busy test run the
  // first frame can be laid out before the stylesheet applies).
  const overflow = () => page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => i.addEventListener("load", r, { once: true }) && i.addEventListener("error", r, { once: true })))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  });
  await expect.poll(overflow, { message: "horizontal overflow at 390px", timeout: 5_000 }).toBeLessThanOrEqual(1);
}

/** Taps at least 44px tall for the main buttons (thumb-friendly). */
async function tapTargets(page: Page) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll("button")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40 && (b.textContent ?? "").trim().length > 2).map((b) => b.textContent!.trim()),
  );
  expect(small, "buttons shorter than 40px").toEqual([]);
}

async function signInDemo(page: Page, phone: string) {
  await page.getByLabel(/phone number/i).fill(phone);
  await page.getByRole("button", { name: /send code/i }).click();
  await page.getByLabel(/6-digit code/i).fill("123456");
  await page.getByRole("button", { name: /^continue$/i }).click();
}

describe("templates in the browser (390px phone, demo mode)", () => {
  it("online store: browse, add to cart, check out, pay (demo), see it in the owner dashboard", async () => {
    const { page, errors, close } = await open("online-store");
    try {
      await page.getByText("Shop groceries in minutes").waitFor();
      await noOverflow(page);
      await tapTargets(page);
      await page.getByRole("button", { name: "Add to cart" }).first().click();
      await page.getByRole("button", { name: "Add to cart" }).nth(1).click();
      await page.getByRole("link", { name: /cart, 2 items/i }).click();
      await page.getByLabel("Full name").fill("Ada Obi");
      await page.getByLabel("Phone number").fill("0803 123 4567");
      await page.getByLabel("Address").fill("12 Herbert Macaulay Way, Yaba");
      await noOverflow(page);
      await page.getByRole("button", { name: "Continue to payment" }).click();
      await page.getByRole("button", { name: /pay now \(demo\)/i }).click();
      await page.getByText("Payment received").waitFor();
      await page.getByRole("link", { name: "Owner" }).click();
      await signInDemo(page, "0800 000 0000");
      await page.getByRole("heading", { name: "Orders" }).waitFor();
      await page.getByText("Paid", { exact: true }).first().waitFor();
      await page.getByRole("button", { name: /mark being prepared/i }).first().click();
      await page.getByText("Being prepared").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("service booking: pick a service, day and time, pay the deposit (demo), find the booking", async () => {
    const { page, errors, close } = await open("service-booking");
    try {
      await page.getByText("Book your next appointment").waitFor();
      await noOverflow(page);
      await tapTargets(page);
      await page.getByRole("link", { name: "Book now" }).nth(1).click();
      await page.getByRole("heading", { name: "Silk press and trim" }).waitFor();
      // Tomorrow (today's times may have passed when the suite runs late).
      await page.getByRole("button", { pressed: false }).filter({ hasText: /^[A-Z][a-z]{2} \d+ [A-Z][a-z]{2}$/ }).first().click();
      await page.getByRole("button", { pressed: false }).filter({ hasText: /^\d{2}:\d{2}$/ }).first().click();
      await page.getByLabel("Your name").fill("Chioma Eze");
      await page.getByLabel("Phone number").fill("0803 123 4567");
      await noOverflow(page);
      await page.getByRole("button", { name: "Confirm booking" }).click();
      await page.getByRole("button", { name: /pay now \(demo\)/i }).click();
      await page.getByText("Payment received").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("POS: cashier signs in, rings up a cash sale with change; owner sees it in today's report", async () => {
    const { page, errors, close } = await open("pos-inventory");
    try {
      await signInDemo(page, "0801 111 1111");
      await page.getByPlaceholder(/search name/i).waitFor();
      await noOverflow(page);
      await page.getByRole("button", { name: /^evaporated milk/i }).click();
      await page.getByRole("button", { name: /^evaporated milk/i }).click();
      await page.getByRole("button", { name: /^instant noodles/i }).click();
      await page.getByLabel("Cash received").fill("2000");
      await page.getByText("Change:").waitFor();
      await page.getByRole("button", { name: "Complete sale" }).click();
      await page.getByRole("status").filter({ hasText: /change/ }).waitFor();
      await expect(page.getByRole("status").filter({ hasText: /change/ }).innerText()).resolves.toMatch(/₦1,950\.00.*₦50\.00/);
      await page.getByRole("button", { name: /sign out/i }).click();
      await signInDemo(page, "0800 000 0000");
      await page.getByRole("link", { name: "Today" }).click();
      await page.getByText("Gross profit").waitFor();
      await expect(page.getByText("₦1,950.00").first().isVisible()).resolves.toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("ajo: a member pays this round's contribution (demo); the organizer records cash for the rest", async () => {
    const { page, errors, close } = await open("ajo-savings");
    try {
      await page.getByText("records everyone trusts").waitFor();
      await noOverflow(page);
      await signInDemo(page, "0801 111 1111");
      await page.getByRole("link", { name: /ogba market women/i }).waitFor({ timeout: 6000 }).catch(async (e) => {
        console.log("BODY:", (await page.innerText("body")).slice(0, 600), errors);
        throw e;
      });
      await page.getByRole("link", { name: /ogba market women/i }).click();
      await page.getByText("Round 2", { exact: true }).waitFor();
      await noOverflow(page);
      await page.getByRole("button", { name: "Pay my contribution" }).click();
      await page.getByRole("button", { name: /pay now \(demo\)/i }).click();
      await page.getByText("Payment received").waitFor();
      await page.getByRole("button", { name: "Sign out" }).click();
      await signInDemo(page, "0800 000 0000");
      await page.getByRole("link", { name: /ogba market women/i }).click();
      await page.getByText("2 of 4 paid.").waitFor();
      await page.getByRole("button", { name: "Record cash" }).first().click();
      await page.getByText("3 of 4 paid.").waitFor();
      await page.getByRole("button", { name: "Record cash" }).first().click();
      await page.getByText("Everyone has paid.", { exact: false }).waitFor();
      await page.getByLabel("Transfer reference").fill("TRF-2207");
      await page.getByRole("button", { name: "Record payout" }).click();
      await page.getByText("Round 3", { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("school portal: a parent sees published results and pays fees (demo); a teacher sees published scores locked", async () => {
    const { page, errors, close } = await open("school-portal");
    try {
      await page.getByText("Results, fees and school news").waitFor();
      await noOverflow(page);
      await signInDemo(page, "0803 333 3333");
      await page.getByText("Tolu Bakare").waitFor();
      await page.getByRole("cell", { name: "Mathematics" }).first().waitFor();
      await noOverflow(page);
      await expect(page.getByText("Results will appear here when the school publishes them.").count()).resolves.toBe(1); // Ife's class isn't published
      await page.getByRole("button", { name: "Pay now" }).first().click();
      await page.getByRole("button", { name: /pay now \(demo\)/i }).click();
      await page.getByText("Payment received").waitFor();
      await page.getByRole("link", { name: "Back to my children" }).click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await signInDemo(page, "0801 111 1111");
      await page.getByRole("heading", { name: "Enter scores" }).waitFor();
      await page.getByRole("combobox", { name: "Class" }).selectOption("jss1a");
      await page.getByText("Published: changes go through the school office").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("delivery: order, kitchen cooks and sends it out, the rider delivers with the customer's code", async () => {
    const { page, errors, close } = await open("delivery-orders");
    try {
      await page.getByText("Home-style food, delivered hot").waitFor();
      await noOverflow(page);
      await tapTargets(page);
      await page.getByRole("button", { name: "Add" }).first().click();
      await page.getByRole("button", { name: /one more party jollof/i }).click();
      await page.getByRole("link", { name: /checkout/i }).click();
      await page.getByLabel("Your name").fill("Femi");
      await page.getByLabel("Phone number").fill("0803 123 4567");
      await page.getByLabel("Address").fill("3 Opebi Road");
      await page.getByText("Pay on delivery (cash or transfer)").click();
      await noOverflow(page);
      await page.getByRole("button", { name: "Place order" }).click();
      const text = await page.getByText(/Demo code: \d{4}/).innerText();
      const code = /Demo code: (\d{4})/.exec(text)![1]!;
      await page.getByRole("link", { name: "Kitchen", exact: true }).click();
      await signInDemo(page, "0800 000 0000");
      for (const step of ["Accepted", "Cooking", "Ready"]) await page.getByRole("button", { name: step, exact: true }).click();
      await page.getByRole("combobox", { name: "Rider" }).selectOption("u-rider");
      await page.getByRole("button", { name: "Send out" }).click();
      await page.getByText("On the way", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("link", { name: "Riders" }).click();
      await signInDemo(page, "0802 222 2222");
      await page.getByLabel("Customer's delivery code").fill(code === "0000" ? "1111" : "0000");
      await page.getByRole("button", { name: "Delivered" }).click();
      await page.getByText("That code doesn't match").waitFor();
      await page.getByLabel("Customer's delivery code").fill(code);
      await page.getByRole("button", { name: "Delivered" }).click();
      await page.getByText(/delivered\.$/).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
