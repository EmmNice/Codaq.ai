// Public settings (no secrets: this file is sent to every browser).
export const API_URL = "";
export const APP_NAME = "Iya Basira's Kitchen";
export const KITCHEN = { address: "21 Allen Avenue, Ikeja, Lagos", phone: "+2348000000000" };
export const CURRENCY = "NGN";
export const TZ_OFFSET = "+01:00";
/** Opening hours per weekday (0 = Sunday), local time. null = closed. */
export const OPENING_HOURS = { 0: ["12:00", "20:00"], 1: ["09:00", "21:00"], 2: ["09:00", "21:00"], 3: ["09:00", "21:00"], 4: ["09:00", "21:00"], 5: ["09:00", "22:00"], 6: ["10:00", "22:00"] };
export const DELIVERY_ZONES = [
  { id: "ikeja", name: "Ikeja / Allen / Opebi", feeMinor: 100000, minutes: 30 },
  { id: "maryland", name: "Maryland / Ojota / Magodo", feeMinor: 180000, minutes: 45 },
  { id: "yaba", name: "Yaba / Surulere", feeMinor: 250000, minutes: 60 },
  { id: "pickup", name: "Pick up at the kitchen", feeMinor: 0, minutes: 20 },
];
export const MIN_ORDER_MINOR = 300000;
