## Capacity limits

Codaq caps total AI spend per day, with a lower cap for Free accounts, so a sudden surge can't take the service down. When a cap is reached, new requests get "Codaq is at capacity right now. Please try again later." or "Free capacity for today is used up." Caps reset at 00:00 UTC. Nothing is charged for a refused request.

## Maintenance switches

Codaq can switch off parts of the service for maintenance: sign-ups, AI generation, the code runner (Console tab), publishing to Codaq hosting, and deploys to Vercel, Netlify and Railway. While one is off you'll see its name with a maintenance message, for example "Publishing to Codaq hosting: This feature is temporarily unavailable. Please try again soon." Everything else keeps working.

## What's live and what isn't yet

As of October 2026:

| Area | Status |
| --- | --- |
| Building, chat, preview, Console, publishing, deploys, import | Live |
| Managed databases, image generation, logo kit, safety screening | Live |
| Card payments for plans and Pay-as-you-go credit (Paystack) | Built; switched on once Codaq's Paystack account is connected. Until then the billing page says paid plans are launching soon. |
| Codaq's own emails (receipts, failed-payment and plan notices, invitations, support replies) | Built; not yet switched on. Verification and password reset codes are delivered. |
| Newer models (Claude 5.5 family, Claude Fable, GPT-6 family) | Waiting for AWS to enable them; they appear automatically when it does |
| Sign-in with Google, GitHub, X and Apple | Not available yet |
| Custom domains for Codaq-hosted apps | Not available yet |
| Pushing to GitHub or GitLab | Not available yet |
| Running automated test suites | Not available yet |
| PDF invoices | Not available yet |
| Personal API keys | Not available yet |

There's no public status page yet. If something seems down, ask the assistant or email support@getcodaq.com.
