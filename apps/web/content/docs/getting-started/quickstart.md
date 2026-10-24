This walk-through takes you from a new account to a published app. It assumes you'll use the agent, which is included on the paid plans. On Free you can follow the same steps and Codaq will answer in chat instead of building.

## 1. Create an account

Go to the Codaq home page and choose **Start building**. Enter your email and a password (at least 10 characters with upper and lower case letters and a number), then enter the 6-digit code we email you. You're signed in straight away with $5 of free credit. Details are in [Creating an account](/docs/account/create-account).

A short welcome flow asks for your name, a username, how you heard about Codaq and what describes you best. You can skip ahead and change all of it later in **Settings → Profile**.

## 2. Choose a plan

On **Plans & credits** (the billing page, also linked from the account menu at the bottom of the sidebar), choose Pro, Scale or Team. Each plan gives you monthly credit, the agent and more features, and you pay on a secure checkout page. See [Plans and what they include](/docs/billing/plans).

Once you're on a plan, Plans & credits also offers [Pay as you go](/docs/billing/pay-as-you-go): extra credit you can buy if the month's credit runs out before your plan renews.

> **Important:** If the billing page says paid plans are launching soon, plans can't be bought yet; you can keep using your free credit.

## 3. Describe your app

On **Home**, type what you want in the prompt box. Be specific about who it's for, the pages, the data and the style:

```
A booking site for a hair salon. A home page with services and prices, a
booking page where customers pick a service, a stylist and a time, and an
admin page listing bookings. Warm, modern look with soft colours.
```

Leave the model on **Auto** unless you have a reason to pick one. Press **Generate App**.

## 4. Watch it build

Codaq opens the project. The agent panel shows the plan and each step as it happens (files written, commands run, browser checks). The **Preview** tab updates as files arrive. A counter shows the credit this task has used so far.

You can type into the chat while the agent works to steer it ("use a dark header instead"); it reads your message before its next step. **Stop** ends the task; you're only charged for work already done.

## 5. Change it

When the task finishes, ask for changes the same way: "make the booking form ask for a phone number", "the prices on mobile overlap, fix it". You can also open the **Code** tab and edit any file yourself; your edits save automatically.

If the preview shows an error, choose **Fix with AI**. Every change creates a version; use **Restore** next to an earlier message to go back.

## 6. Publish

Choose **Publish** in the top bar. Codaq builds the app, checks it renders without errors and puts it on a public HTTPS address. Publish again to update it. See [Publishing to Codaq](/docs/publishing/publish), or [deploy to Vercel or Netlify](/docs/publishing/deploy) instead.

## Where to go next

- [Writing good requests](/docs/getting-started/writing-prompts)
- [API keys and environment variables](/docs/building/secrets-and-env) if your app talks to a payment, email or AI provider
- [Credits and how usage is charged](/docs/billing/credits-and-usage)
