// Input validation for African apps: phone numbers (E.164), Nigerian bank accounts (NUBAN), email.
// Codaq module: validation. Shared by the browser app and the server; the server always re-checks.

const COUNTRIES = {
  NG: { dial: "234", nsn: 10, mobile: /^(70|71|80|81|90|91)\d{8}$/ },
  GH: { dial: "233", nsn: 9, mobile: /^(2[0-9]|5[0-9])\d{7}$/ },
  KE: { dial: "254", nsn: 9, mobile: /^(7\d|1[01])\d{7}$/ },
  ZA: { dial: "27", nsn: 9, mobile: /^[6-8]\d{8}$/ },
};

/**
 * Normalizes a phone number to E.164 ("+2348031234567"), or returns null when it isn't a valid
 * mobile number. Accepts local ("08031234567"), international ("2348031234567", "+234 803 123 4567")
 * and spaced/dashed forms. `country` is the default for local numbers.
 */
export function normalizePhone(input, country = "NG") {
  if (typeof input !== "string" && typeof input !== "number") return null;
  let s = String(input).trim().replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  let c = COUNTRIES[country];
  if (!c) return null;
  let nsn;
  if (s.startsWith("+")) {
    const digits = s.slice(1);
    const match = Object.entries(COUNTRIES).find(([, v]) => digits.startsWith(v.dial));
    if (!match) return null;
    c = match[1];
    nsn = digits.slice(c.dial.length);
  } else if (s.startsWith(c.dial) && s.length === c.dial.length + c.nsn) {
    nsn = s.slice(c.dial.length);
  } else if (s.startsWith("0") && s.length === c.nsn + 1) {
    nsn = s.slice(1);
  } else if (s.length === c.nsn) {
    nsn = s;
  } else {
    return null;
  }
  if (!/^\d+$/.test(nsn) || nsn.length !== c.nsn || !c.mobile.test(nsn)) return null;
  return `+${c.dial}${nsn}`;
}

export function isValidPhone(input, country = "NG") {
  return normalizePhone(input, country) !== null;
}

/** "+2348031234567" → "0803 123 4567" (Nigeria) for display; other numbers stay in E.164. */
export function formatPhone(e164) {
  const m = /^\+234(\d{3})(\d{3})(\d{4})$/.exec(e164 ?? "");
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : e164 ?? "";
}

/** Masks a phone for messages and logs: "+234803***4567". */
export function maskPhone(e164) {
  return typeof e164 === "string" && e164.length > 8 ? `${e164.slice(0, 7)}***${e164.slice(-4)}` : "***";
}

export function isValidEmail(input) {
  return typeof input === "string" && input.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.trim());
}

export function normalizeEmail(input) {
  return isValidEmail(input) ? input.trim().toLowerCase() : null;
}

/**
 * Common Nigerian banks with their CBN codes (3 digits for deposit money banks). The NUBAN check
 * digit proves an account number is well-formed for a bank; only the bank (or a provider's
 * "resolve account" API) can confirm it exists and whose it is.
 */
export const NIGERIAN_BANKS = [
  { name: "Access Bank", cbnCode: "044" },
  { name: "Citibank Nigeria", cbnCode: "023" },
  { name: "Ecobank Nigeria", cbnCode: "050" },
  { name: "Fidelity Bank", cbnCode: "070" },
  { name: "First Bank of Nigeria", cbnCode: "011" },
  { name: "First City Monument Bank (FCMB)", cbnCode: "214" },
  { name: "Globus Bank", cbnCode: "103" },
  { name: "Guaranty Trust Bank (GTBank)", cbnCode: "058" },
  { name: "Jaiz Bank", cbnCode: "301" },
  { name: "Keystone Bank", cbnCode: "082" },
  { name: "Polaris Bank", cbnCode: "076" },
  { name: "Providus Bank", cbnCode: "101" },
  { name: "Stanbic IBTC Bank", cbnCode: "221" },
  { name: "Standard Chartered Bank", cbnCode: "068" },
  { name: "Sterling Bank", cbnCode: "232" },
  { name: "SunTrust Bank", cbnCode: "100" },
  { name: "Titan Trust Bank", cbnCode: "102" },
  { name: "Union Bank of Nigeria", cbnCode: "032" },
  { name: "United Bank for Africa (UBA)", cbnCode: "033" },
  { name: "Unity Bank", cbnCode: "215" },
  { name: "Wema Bank", cbnCode: "035" },
  { name: "Zenith Bank", cbnCode: "057" },
];

const NUBAN_WEIGHTS = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3];

/**
 * NUBAN check digit (CBN scheme). `bankCode` is the 3-digit CBN code of a deposit money bank or
 * the 6-digit code of other institutions; `serial` is the first 9 digits of the account number.
 */
export function nubanCheckDigit(bankCode, serial) {
  if (!/^\d{3}$|^\d{6}$/.test(String(bankCode)) || !/^\d{9}$/.test(String(serial))) return null;
  const digits = (String(bankCode).padStart(6, "0") + String(serial)).split("").map(Number);
  const sum = digits.reduce((s, d, i) => s + d * NUBAN_WEIGHTS[i], 0);
  const check = 10 - (sum % 10);
  return check === 10 ? 0 : check;
}

/** True when the 10-digit account number is a well-formed NUBAN for that bank code. */
export function isValidNuban(accountNumber, bankCode) {
  const acct = String(accountNumber ?? "").replace(/\s/g, "");
  if (!/^\d{10}$/.test(acct)) return false;
  return nubanCheckDigit(bankCode, acct.slice(0, 9)) === Number(acct[9]);
}

/** The listed banks for which this account number is well-formed (helps users pick their bank). */
export function possibleBanks(accountNumber, banks = NIGERIAN_BANKS) {
  return banks.filter((b) => isValidNuban(accountNumber, b.cbnCode));
}

/** Trims and limits free text from users (names, addresses, notes). */
export function cleanText(input, max = 200) {
  if (typeof input !== "string") return "";
  // Strip control characters, keep normal whitespace.
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}
