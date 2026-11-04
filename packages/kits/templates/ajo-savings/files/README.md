# Ajo Circle: rotating savings groups

For ajo, esusu, adashe, susu, chama and stokvel groups. An organizer sets how much each member pays and how often, members join with an invite code, the payout order is drawn fairly, and everyone sees the same record of who has paid and who has been paid.

Built from the Codaq **ajo-savings** template (module versions in `codaq.kit.json`).

## How a group runs

1. The organizer creates the group (amount, frequency, first due date, number of members) and shares the invite code.
2. Members join with the code and their phone number, and add the bank account their payout should go to (checked with the NUBAN check digit).
3. The organizer starts the group. The payout order is drawn at random with a cryptographic shuffle (or kept in join order).
4. Each round, members pay online with Bachs (card, bank transfer or mobile money) or the organizer records cash/transfer payments.
5. When everyone has paid, the organizer sends the payout by bank transfer and records the reference. The next round opens.

SMS reminders go to members who haven't paid, two days before each due date.

## Rules the server enforces

- Only members can see a group; bank details are visible only to the organizer and the account owner.
- One contribution per member per round (a database unique key), whether paid online or recorded.
- Online contributions are counted only after the payment provider confirms the exact amount.
- A payout can be recorded only when the round is fully paid, the recipient has a bank account, and only once per round.
- The ledger (collected, paid out, held) is computed from the records, never typed in.

Amounts are whole kobo (₦5,000 = `500000`). `ORGANIZER_FEE_BP` in `src/config.js` takes a fee from each payout (100 = 1%).

## Try it

Demo mode has a sample group, "Ogba market women", in round 2. Sign in as the organizer with **0800 000 0000** (or as a member with **0801 111 1111**), code **123456**.

## Run the server

```bash
cd server && npm install && npm start     # http://localhost:8080
```

Set `API_URL` in `src/config.js` and `CORS_ORIGINS` on the server.

## Go live checklist

1. `BACHS_SECRET_KEY` (your `sk_sandbox_` key first). In Bachs, add the webhook `https://<api>/api/payments/webhooks/bachs` and store its signing secret as `BACHS_WEBHOOK_SECRET`. Then the `sk_live_` key and `PAYMENTS_MODE=live`.
2. `OTP_SECRET`, and SMS: `NOTIFY_PROVIDER=termii`, `TERMII_API_KEY`, `TERMII_SENDER_ID`, `APP_NAME`.
3. A managed database (Codaq's, or `DATABASE_URL`).
4. Payouts are sent by the organizer and recorded here. Automatic payouts need Bachs payouts to be enabled for the business; add them only after that, with two-person approval.
5. Check the rules for collecting money for groups in your country before charging a fee.
