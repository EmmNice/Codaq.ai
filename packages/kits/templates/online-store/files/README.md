# Lagos Pantry: online store

A fast, phone-first online store for Nigerian businesses: product catalogue, cart, delivery areas, payment online (Paystack or Flutterwave) or on delivery, order tracking by code and phone number, WhatsApp/SMS updates and an owner dashboard.

Built from the Codaq **online-store** template (see `codaq.kit.json` for the module versions).

## What's inside

| Part | Where |
|---|---|
| Storefront, cart, tracking, owner dashboard | `src/pages/` |
| Products and categories (seed data) | `src/data/catalog.js` |
| Delivery areas and fees, business name | `src/config.js` |
| Order rules (pricing, stock, status flow) | `shared/store-rules.js` |
| API server | `server/index.js`, `server/store/` |
| Payments, sign-in, messages | `server/payments/`, `server/auth/`, `server/notify/` |
| Database tables | `server/db/migrations/` |

All amounts are whole kobo (₦1,500 = `150000`), so totals are always exact.

## Try it

The preview runs in **demo mode**: sample data on your device and a simulated checkout. To open the owner dashboard in demo mode, sign in at `/#/admin` with **0800 000 0000** and code **123456**.

## Run the server

```bash
cd server
npm install
npm start          # http://localhost:8080, creates the tables and seeds the products
```

Without a database setting it uses a built-in development database. For production, add Codaq's managed database (ask Codaq to "add a database") or set `DATABASE_URL`.

Then set `API_URL` in `src/config.js` to the server's address and `CORS_ORIGINS` on the server to the store's address.

## Go live checklist

1. **Payments**: add `PAYSTACK_SECRET_KEY` (start with the `sk_test_` key). Set the webhook URL in Paystack to `https://<your-api>/api/payments/webhooks/paystack`. When test orders work end to end, switch to the live key and set `PAYMENTS_MODE=live`.
   Flutterwave instead: `PAYMENTS_PROVIDER=flutterwave`, `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_HASH`.
2. **Owner sign-in**: `ADMIN_PHONES=+234...` (your number) and `OTP_SECRET` (32+ random characters).
3. **Messages**: `NOTIFY_PROVIDER=termii` with `TERMII_API_KEY` and `TERMII_SENDER_ID` (or Twilio / Africa's Talking). `APP_NAME=Lagos Pantry`.
4. **Addresses**: `PUBLIC_APP_URL` (the store) and `PUBLIC_API_URL` (the server).

Secrets are stored encrypted in the project's settings. Never put them in code or in `src/config.js`.

## How payments stay safe

- The server prices every order from its own database. The browser never sends an amount.
- An order is marked paid only after the server asks Paystack/Flutterwave and the amount and currency match exactly.
- Webhooks are signature-checked and each event is processed once.
- Stock is reserved when the order is placed and returned if it's cancelled or never paid (after 60 minutes).

## Customize

- Products: edit `src/data/catalog.js` before the first server start, then manage prices and stock from the dashboard.
- Colours: `--brand` in `src/styles.css`.
- Message wording: `server/notify/templates.js`.
