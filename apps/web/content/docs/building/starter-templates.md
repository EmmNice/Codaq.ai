Codaq comes with tested building blocks for businesses in Nigeria and across Africa. When you ask for something they fit, the agent starts from them and adapts them to your business, instead of writing payments or sign-in from scratch.

## Starter templates

Ask for one of these and the agent starts from a complete, working app, then changes the name, products, prices, colours and wording to match what you asked for:

| Template | Good for |
|---|---|
| **Online store** | Shops selling products: catalogue, cart, delivery areas, pay online or on delivery, order tracking, owner dashboard |
| **Service booking** | Salons, barbers, clinics, spas and other appointments: time slots, deposits, reminders, staff schedule |
| **School portal** | Results, report cards and school fees: parents, teachers and the school office each see their part |
| **Point of sale and inventory** | Counter sales and stock for shops, kiosks and pharmacies, including sales made offline |
| **Ajo / esusu savings group** | Rotating savings (ajo, esusu, adashe, chama): contributions, fair payout order, shared ledger |
| **Food and delivery ordering** | Restaurants and vendors: menu, kitchen board, riders who confirm delivery with the customer's code |

Each template includes its own server, phone sign-in, SMS/WhatsApp messages and a README with a go-live checklist. The preview runs in **demo mode**: sample data on your device and a simulated checkout, so you can click through everything before connecting real accounts.

## Modules

For other apps, the agent adds the parts you need in one step:

- **Payments**: Paystack and Flutterwave. Naira by default, plus cedi, shilling, rand and US dollar.
- **Phone sign-in**: one-time codes by SMS, with email as a fallback.
- **SMS and WhatsApp**: Termii, Twilio or Africa's Talking, with ready message templates for orders, bookings and payments.
- **Money and validation**: exact amounts in kobo, correct ₦ formatting, Nigerian phone numbers and bank account numbers (NUBAN) checked.

The project's `codaq.kit.json` file lists the modules and their versions. When a module is updated, files you haven't changed can be upgraded. Files you changed are never overwritten.

## How payments are kept safe

- The server works out every amount from its own data. Prices sent from the browser are ignored.
- A payment counts only after Codaq's server code checks it with Paystack or Flutterwave and the amount and currency match exactly.
- Payment notifications (webhooks) are signature-checked and processed once, even if they arrive twice.
- Refunds need an admin, can't add up to more than was paid, and are safe to retry.
- **Test mode is the default.** With no keys, a labelled test checkout stands in for the payment page. Live mode refuses test keys, and test mode refuses live keys.

## Going live

When you're ready, the agent asks for your keys in a secure box (for example your Paystack secret key). Keys are stored encrypted with your project and never shown in chat or code. See [API keys and environment variables](/docs/building/secrets-and-env). Then follow the checklist in your app's README: set the webhook address in your Paystack or Flutterwave dashboard, add your phone number as the owner, connect an SMS provider, and switch payments to live.
