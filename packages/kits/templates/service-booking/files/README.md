# Glow Studio: salon, clinic and service booking

Customers choose a service, a person (or anyone available) and a free time, pay a small deposit to hold it, and get a WhatsApp/SMS confirmation and a reminder the day before. Staff see the day's schedule and mark bookings completed, no-show or cancelled.

Built from the Codaq **service-booking** template (module versions in `codaq.kit.json`). Works for salons, barbers, spas, clinics, physiotherapy, car washes, photographers and other appointment businesses.

## What's inside

| Part | Where |
|---|---|
| Services, prices, durations, staff | `src/data/services.js` |
| Opening hours, slot length, deposit %, cancellation window, time zone | `src/config.js` |
| Booking rules (availability, opening hours, deposits) | `shared/booking-rules.js` |
| Booking, my booking, staff schedule pages | `src/pages/` |
| API server | `server/index.js`, `server/booking/` |

Prices are whole kobo (₦15,000 = `1500000`).

## How it stays correct

- **No double booking**: every 30-minute slot a booking uses is a row keyed by (staff, time). Two people can't hold the same one, even at the same instant.
- **Deposits**: the slot is held for 20 minutes (`HOLD_MINUTES`) while the customer pays. Unpaid holds are released automatically. A deposit that arrives late re-claims the slot if it's still free, or the booking is flagged for a refund.
- The deposit amount is worked out on the server from the service price. The booking is confirmed only after the payment provider confirms the exact amount.
- Customers can cancel online up to `CANCEL_HOURS` before; after that they're asked to call.

## Try it

The preview runs in demo mode with a simulated deposit payment. Staff page: `/#/staff`, sign in with **0800 000 0000** and code **123456**.

## Run the server

```bash
cd server && npm install && npm start     # http://localhost:8080
```

Then set `API_URL` in `src/config.js` and `CORS_ORIGINS` on the server.

## Go live checklist

1. `BACHS_SECRET_KEY` (your `sk_sandbox_` key first). In Bachs, add the webhook `https://<api>/api/payments/webhooks/bachs` and store its signing secret as `BACHS_WEBHOOK_SECRET`. Then the `sk_live_` key and `PAYMENTS_MODE=live`. Set `DEPOSIT_PERCENT = 0` in `src/config.js` for no deposits.
2. `ADMIN_PHONES` (the owner) and `OTP_SECRET`. The owner adds staff by phone number with `PUT /api/admin/staff` (role `staff`).
3. Messages: `NOTIFY_PROVIDER=termii` + `TERMII_API_KEY` + `TERMII_SENDER_ID`, and `APP_NAME`.
4. `PUBLIC_APP_URL`, `PUBLIC_API_URL`, and a managed database (`DATABASE_URL` or Codaq's).

Clinics: keep the booking note free of medical details unless you've agreed how to protect them; it's visible to all staff.
