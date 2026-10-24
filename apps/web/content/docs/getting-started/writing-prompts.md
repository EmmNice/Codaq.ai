The agent builds what you describe, so a clear request saves time and credit. You don't need technical language; you need specifics.

## Say who it's for and what they do

Start with the people using the app and the main things they do in it. "A recipe app" leaves almost everything to guesswork. "A recipe app where home cooks save recipes from links, tag them, and plan meals for the week" tells the agent which pages and data it needs.

## List pages, data and rules

Mention the screens you expect, the information you store and any rules:

- pages: home, product list, product page, cart, checkout, admin
- data: products have a name, price, photos and stock count
- rules: "hide products with no stock", "only admins can edit prices"

## Describe the look

Give a style and, if you have them, colours or a reference: "clean and minimal, lots of white space, navy and coral". The agent can find stock photos and design a logo for you; see [Images and logos](/docs/building/images-and-logos).

## Mention services and keys up front

If the app uses a payment, email or AI provider, say so ("take payments with Stripe"). When the agent needs a key it shows a secure box where you paste it. Never paste keys into the chat; see [API keys and environment variables](/docs/building/secrets-and-env).

## Build in steps

Large requests work best in stages. Get the main flow working first, then add features one or two at a time. Smaller tasks finish faster, cost less and are easier to check. Each task has a credit budget and a time limit (see [How the agent works](/docs/building/how-the-agent-works)), so a very large request may stop part way; ask it to continue.

## Steer while it works

You can send messages while a task runs. The agent reads them before its next step, so you can correct course early ("keep the existing colours", "skip the admin page for now").

## When something's wrong

Be concrete: what you did, what you expected and what happened. "On mobile, tapping Book does nothing" is much easier to fix than "booking is broken". If the preview shows an error, **Fix with AI** sends the error text to the agent for you.

## Asking questions

Questions don't change your project. "How would you add user accounts?" gets an explanation; "add user accounts" starts building. If Codaq asks you a clarifying question, answer it in the chat and it carries on.
