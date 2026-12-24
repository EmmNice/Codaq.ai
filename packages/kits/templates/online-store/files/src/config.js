// Public settings for the store (no secrets here: this file is sent to every browser).
// API_URL: this app's server address once it runs (empty = demo mode on sample data).
export const API_URL = "";
export const APP_NAME = "Lagos Pantry";
export const TAGLINE = "Fresh groceries and home essentials, delivered across Lagos.";
export const CURRENCY = "NGN";
/** Owner's WhatsApp number in international format, for the "Chat with us" button. */
export const WHATSAPP = "+2348000000000";
/** Delivery zones and fees (minor units: 150000 = ₦1,500). The server uses the same list. */
export const DELIVERY_ZONES = [
  { id: "mainland", name: "Lagos Mainland", feeMinor: 150000 },
  { id: "island", name: "Lagos Island / Lekki", feeMinor: 250000 },
  { id: "pickup", name: "Pick up at our store (Yaba)", feeMinor: 0 },
];
