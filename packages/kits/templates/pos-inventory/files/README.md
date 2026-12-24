# Mama T Provisions: point of sale and stock

A till for shops, kiosks, pharmacies and provision stores that works on a phone or tablet, even when the network drops. Cashiers sell; the owner sees the day's sales and profit, restocks, and adds cashiers by phone number.

Built from the Codaq **pos-inventory** template (module versions in `codaq.kit.json`).

## What's inside

| Part | Where |
|---|---|
| Till, today's report, stock, cashiers | `src/pages/` |
| Opening products (SKU, price, cost, stock, reorder level) | `src/data/products.js` |
| Shop name, payment methods | `src/config.js` |
| Sale rules (pricing, cash and change, stock) | `shared/pos-rules.js` |
| Offline sale queue | `src/lib/pos-api.js` |
| API server | `server/index.js`, `server/pos/` |

Amounts are whole kobo (₦850 = `85000`).

## Offline sales

If the network is down, the sale is saved on the device with a unique id and sent when the connection returns. Sending it twice can never record it twice. Offline sales are accepted even if the server's stock count was lower (the goods were already handed over), and are flagged in the report so the owner can recount.

## Roles

- **Owner** (`ADMIN_PHONES`): everything, including cost prices, profit, stock changes and cashiers.
- **Cashier** (added by the owner): sells and sees today's totals; can't see costs or change prices and stock.

Every stock change (sale, restock, write-off, count) is recorded in `stock_movements`.

## Try it

Demo mode: owner **0800 000 0000**, cashier **0801 111 1111**, code **123456**.

## Run the server

```bash
cd server && npm install && npm start     # http://localhost:8080
```

Set `API_URL` in `src/config.js` and `CORS_ORIGINS` on the server.

## Go live checklist

1. `ADMIN_PHONES` (the owner's number) and `OTP_SECRET` (32+ random characters).
2. SMS for sign-in codes and receipts: `NOTIFY_PROVIDER=termii`, `TERMII_API_KEY`, `TERMII_SENDER_ID`, `APP_NAME`.
3. A managed database (Codaq's, or `DATABASE_URL`).
4. Card payments here are recorded from a separate POS terminal. To take online payments too, ask Codaq to add the payments module.
