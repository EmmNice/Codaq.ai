# Iya Basira's Kitchen: food ordering and delivery

Customers order from the menu on their phone, pay online or on delivery, and get WhatsApp/SMS updates as the order is accepted, cooked and sent out. The kitchen works from a live board; riders see only their own deliveries and confirm each one with the customer's 4-digit code.

Built from the Codaq **delivery-orders** template (module versions in `codaq.kit.json`). Also suits bakeries, canteens, water and gas refills, laundry pick-up and other order-and-deliver businesses.

## What's inside

| Part | Where |
|---|---|
| Menu and prices | `src/data/menu.js` |
| Opening hours, delivery areas and fees, minimum order, contact | `src/config.js` |
| Ordering rules (prices, sold out, status flow, opening hours) | `shared/delivery-rules.js` |
| Menu, checkout, tracking, kitchen and rider pages | `src/pages/` |
| API server | `server/index.js`, `server/delivery/` |

Prices are whole kobo (₦3,500 = `350000`).

## Order flow

`received` → `accepted` → `cooking` → `ready` → `on the way` (rider assigned) → `delivered`, or `collected` for pick-up orders. Online orders start as `awaiting payment` and become `received` once the payment provider confirms the exact amount; unpaid online orders are cancelled after 30 minutes.

**Proof of delivery**: when the order is placed, the customer gets a 4-digit delivery code by SMS. The rider can mark the order delivered only with that code (stored as a hash, 5 tries per hour), so "delivered" means the customer really has it.

## Try it

Demo mode shows the delivery code on screen (there's no SMS). Kitchen: `/#/kitchen` with **0800 000 0000**; rider: `/#/rider` with **0802 222 2222**; code **123456**.

## Run the server

```bash
cd server && npm install && npm start     # http://localhost:8080
```

Set `API_URL` in `src/config.js` and `CORS_ORIGINS` on the server.

## Go live checklist

1. `BACHS_SECRET_KEY` (your `sk_sandbox_` key first). In Bachs, add the webhook `https://<api>/api/payments/webhooks/bachs` and store its signing secret as `BACHS_WEBHOOK_SECRET`. Then the `sk_live_` key and `PAYMENTS_MODE=live`.
2. `ADMIN_PHONES` (owner) and `OTP_SECRET` (also protects delivery codes). The owner adds kitchen staff (role `kitchen`) and riders (role `rider`) with `PUT /api/admin/staff`.
3. WhatsApp/SMS: `NOTIFY_PROVIDER=termii`, `TERMII_API_KEY`, `TERMII_SENDER_ID`, `APP_NAME`. WhatsApp updates need approved templates; SMS is used when WhatsApp fails.
4. `PUBLIC_APP_URL`, `PUBLIC_API_URL`, and a managed database (Codaq's or `DATABASE_URL`).
