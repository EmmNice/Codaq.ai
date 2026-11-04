// Public settings (no secrets: this file is sent to every browser).
export const API_URL = "";
export const APP_NAME = "Mama T Provisions";
export const SHOP = { address: "Shop 12, Ogba Market, Ikeja, Lagos", phone: "+2348000000000" };
export const CURRENCY = "NGN";
export const PAYMENT_METHODS = [
  { id: "cash", name: "Cash" },
  { id: "transfer", name: "Bank transfer" },
  { id: "pos_terminal", name: "POS terminal (card)" },
];
export const LOW_STOCK_DEFAULT = 5;
