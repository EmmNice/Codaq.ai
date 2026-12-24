import { describe, expect, it } from "vitest";
import { ASSEMBLED } from "./helpers";

const M = `${ASSEMBLED}_modules/`;
const money = await import(`${M}shared/money.js`);
const v = await import(`${M}shared/validation.js`);

describe("money (integer minor units)", () => {
  it("formats each supported currency with its symbol", () => {
    expect(money.formatMoney(150050, "NGN")).toBe("₦1,500.50");
    expect(money.formatMoney(150050, "GHS")).toBe("GH₵1,500.50");
    expect(money.formatMoney(150050, "KES")).toMatch(/^Ksh\s?1,500\.50$/);
    expect(money.formatMoney(150050, "ZAR")).toMatch(/^R\s?1\s?500,50$/);
    expect(money.formatMoney(150050, "USD")).toBe("$1,500.50");
    expect(money.formatMoney(0, "NGN")).toBe("₦0.00");
    expect(money.formatMoney(-2500, "NGN")).toMatch(/-₦25\.00|₦-25\.00/);
    expect(money.formatMoney(150000, "NGN", { compact: true })).toBe("₦1,500");
  });
  it("defaults to naira", () => {
    expect(money.DEFAULT_CURRENCY).toBe("NGN");
    expect(money.formatMoney(100)).toBe("₦1.00");
  });
  it("parses what people type, without floating point", () => {
    expect(money.parseAmount("₦1,500.50")).toBe(150050);
    expect(money.parseAmount("1500")).toBe(150000);
    expect(money.parseAmount("1,500.5")).toBe(150050);
    expect(money.parseAmount("0.1")).toBe(10);
    expect(money.parseAmount("1 500,50", "ZAR")).toBe(150050);
    expect(money.parseAmount("GH₵ 20", "GHS")).toBe(2000);
    expect(money.parseAmount("19.999")).toBeNull();
    expect(money.parseAmount("abc")).toBeNull();
    expect(money.parseAmount("")).toBeNull();
    expect(money.parseAmount("99999999999999999999")).toBeNull();
  });
  it("converts to and from major units exactly", () => {
    expect(money.toMajorString(150050, "NGN")).toBe("1500.50");
    expect(money.toMajorString(5, "NGN")).toBe("0.05");
    expect(money.fromMajor(1500.5, "NGN")).toBe(150050);
    expect(money.fromMajor("0.29", "NGN")).toBe(29); // 0.29 * 100 = 28.999… with floats
  });
  it("adds, multiplies and splits exactly", () => {
    expect(money.add(10, 20, 30)).toBe(60);
    expect(money.multiply(33333, 3)).toBe(99999);
    expect(money.lineTotal([{ unitMinor: 950000, quantity: 2 }, { unitMinor: 70000, quantity: 3 }])).toBe(2110000);
    expect(money.allocate(1000, 3)).toEqual([334, 333, 333]);
    expect(money.allocate(100, 3, [1, 1, 2])).toEqual([25, 25, 50]);
    expect(money.allocate(10, 3, [0, 1, 1])).toEqual([0, 5, 5]);
    expect(money.allocate(1001, 4).reduce((a: number, b: number) => a + b, 0)).toBe(1001);
    expect(money.percent(100000, 7.5)).toBe(7500);
  });
  it("refuses fractional minor units and unknown currencies", () => {
    expect(() => money.formatMoney(10.5, "NGN")).toThrow(/whole number/);
    expect(() => money.add(1, 0.5)).toThrow();
    expect(() => money.multiply(100, 1.5)).toThrow(/Quantity/);
    expect(() => money.formatMoney(100, "EUR")).toThrow(/Unsupported/);
  });
});

describe("phone numbers", () => {
  it.each([
    ["08031234567", "+2348031234567"],
    ["0803 123 4567", "+2348031234567"],
    ["+234 803 123 4567", "+2348031234567"],
    ["2348031234567", "+2348031234567"],
    ["002348031234567", "+2348031234567"],
    ["0701-234-5678", "+2347012345678"],
    ["09112345678", "+2349112345678"],
    ["8031234567", "+2348031234567"],
  ])("normalizes Nigerian %s", (input, e164) => expect(v.normalizePhone(input)).toBe(e164));
  it.each(["0803123456", "080312345678", "06031234567", "+1 415 555 0100", "hello", "", "0803123456a"])("rejects %s", (input) => expect(v.normalizePhone(input)).toBeNull());
  it("understands Ghana, Kenya and South Africa", () => {
    expect(v.normalizePhone("024 123 4567", "GH")).toBe("+233241234567");
    expect(v.normalizePhone("0712 345678", "KE")).toBe("+254712345678");
    expect(v.normalizePhone("082 123 4567", "ZA")).toBe("+27821234567");
    expect(v.normalizePhone("+254712345678")).toBe("+254712345678");
  });
  it("formats and masks for display and logs", () => {
    expect(v.formatPhone("+2348031234567")).toBe("0803 123 4567");
    expect(v.maskPhone("+2348031234567")).toBe("+234803***4567");
  });
});

describe("Nigerian bank accounts (NUBAN)", () => {
  it("matches the CBN worked example (First Bank 011, 0000014579)", () => {
    expect(v.nubanCheckDigit("011", "000001457")).toBe(9);
    expect(v.isValidNuban("0000014579", "011")).toBe(true);
    expect(v.isValidNuban("0000014578", "011")).toBe(false);
  });
  it("supports 6-digit institution codes and rejects bad input", () => {
    expect(v.nubanCheckDigit("090267", "123456789")).toBeTypeOf("number");
    expect(v.isValidNuban("12345", "011")).toBe(false);
    expect(v.isValidNuban("abcdefghij", "011")).toBe(false);
    expect(v.nubanCheckDigit("11", "000001457")).toBeNull();
  });
  it("finds which listed banks an account number could belong to", () => {
    const banks = v.possibleBanks("0000014579");
    expect(banks.map((b: { cbnCode: string }) => b.cbnCode)).toContain("011");
    for (const b of banks) expect(v.isValidNuban("0000014579", b.cbnCode)).toBe(true);
  });
});

describe("other input", () => {
  it("validates emails and cleans text", () => {
    expect(v.normalizeEmail(" Ada@Example.COM ")).toBe("ada@example.com");
    expect(v.isValidEmail("not-an-email")).toBe(false);
    expect(v.cleanText("  hi\u0000 there  ", 5)).toBe("hi th");
    expect(v.cleanText(42)).toBe("");
  });
});
