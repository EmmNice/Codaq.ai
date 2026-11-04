// Public settings (no secrets: this file is sent to every browser).
export const API_URL = "";
export const APP_NAME = "Ajo Circle";
export const CURRENCY = "NGN";
export const FREQUENCIES = [
  { id: "weekly", name: "Every week", days: 7 },
  { id: "biweekly", name: "Every 2 weeks", days: 14 },
  { id: "monthly", name: "Every month", months: 1 },
];
export const MAX_MEMBERS = 30;
/** The organizer's fee on each payout, in basis points (0 = none, 100 = 1%). */
export const ORGANIZER_FEE_BP = 0;
