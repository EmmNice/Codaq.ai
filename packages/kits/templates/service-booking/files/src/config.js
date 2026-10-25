// Public settings (no secrets: this file is sent to every browser).
export const API_URL = "";
export const APP_NAME = "Glow Studio";
export const BUSINESS = { address: "14 Admiralty Way, Lekki Phase 1, Lagos", phone: "+2348000000000" };
export const CURRENCY = "NGN";
/** The business's time zone as a fixed UTC offset (Nigeria has no daylight saving). */
export const TZ_OFFSET = "+01:00";
/** Opening hours per weekday (0 = Sunday). null = closed. */
export const OPENING_HOURS = { 0: null, 1: ["09:00", "18:00"], 2: ["09:00", "18:00"], 3: ["09:00", "18:00"], 4: ["09:00", "19:00"], 5: ["09:00", "19:00"], 6: ["08:00", "17:00"] };
export const SLOT_MINUTES = 30;
/** How many days ahead customers can book. */
export const BOOK_AHEAD_DAYS = 21;
/** Share of the price paid upfront to hold the booking (0 = no deposit). */
export const DEPOSIT_PERCENT = 20;
/** Customers can cancel up to this many hours before the start. */
export const CANCEL_HOURS = 4;
/** Unpaid deposits release the slot after this many minutes. */
export const HOLD_MINUTES = 20;
