## Signing in

**The verification or reset code doesn't arrive.** Wait a minute, check spam and promotions folders, then use **Resend code**. Use the newest code; older ones stop working.

**"Incorrect email or password."** Reset your password from **Forgot password?**. The message doesn't say which part was wrong, for security.

**Two-factor codes are rejected.** Set your phone's clock to update automatically and use the current code. If you've lost the authenticator, contact support from your account's email.

**"This account has been closed."** It was closed from Settings or by support. Email support@getcodaq.com within 14 days of closing to restore it.

## Building

**Codaq answers but doesn't build.** On Free, Codaq only chats. Buy pay-as-you-go credit or choose a plan to use the agent. On other plans, say plainly what to build or change ("add a contact form to the home page").

**"You're out of credits."** Your balance is below $0.10. See [Credits](/docs/billing/credits-and-usage#when-credit-runs-out).

**"Codaq is at capacity right now."** The service's daily AI limit was reached. It resets at 00:00 UTC; nothing was charged.

**"Another generation is still running."** Your plan's limit of tasks at once is reached. Wait or press Stop on the other task.

**The task stopped before finishing.** It hit its credit budget, time or step limit. The files written so far are saved; send "continue" or a smaller next step.

**"The same step failed 5 times."** The agent was stuck on one error. Describe the problem in more detail, or try a stronger model.

**A model I want is locked.** The lock shows the plan that includes it. Choose Auto, or upgrade.

## Preview

**The preview is blank.** Open the Code tab and check `src/main.jsx` or `src/App.jsx` exists and that the app renders something. Choose **Fix with AI** if errors are listed.

**A package doesn't load in the preview.** The preview loads packages from a CDN for React 18. Packages that need Node.js or a build step won't run there; ask the agent to use a browser-friendly alternative.

**Backend code isn't in the preview.** That's expected: the preview runs the front-end. Run backends in the **Console**.

## Console

**"No backend to run."** Codaq looks in `server/`, `backend/`, `api/` and the root for a Python, Node or Go server. See [Running backends](/docs/building/running-code).

**The run stopped.** Runs stop after 5 minutes idle or 30 minutes in total, or when the day's minutes are used.

## Publishing and deploying

**"The app renders a blank page… so it wasn't published."** Fix it in the preview first.

**"Free accounts can publish up to 3 apps."** Delete a published project or upgrade.

**Vercel says "User not found" or the token is rejected.** Create a new token at vercel.com/account/settings/tokens and connect it again. Team-scoped tokens work.

**Railway rejects the token.** Use an account token (choose "No workspace") or a workspace token, not a project token.

**Railway says "Project set up" but nothing is live.** Connect the service to your Git repository in Railway to deploy.

## Billing

**I paid but my plan didn't change.** Wait a few minutes and reload Plans & credits; Paystack's confirmation can be delayed. If it still hasn't changed, contact support with the payment reference from Paystack's email.

**My renewal failed.** See [When a payment fails](/docs/billing/subscriptions#when-a-payment-fails).

**I closed my account and was charged.** Closing doesn't cancel a plan. Email support from the account's email; see [Closing your account](/docs/account/close-account).

**"Paid plans are launching soon."** Payments aren't switched on for this Codaq service yet.
