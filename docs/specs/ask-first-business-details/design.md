# Ask first: business details (spec)

Capability `askBusinessDetails` (on for lab, off for dev and prod until verified there).

## Problem
Building a business website, the agent invented a brand name, an address, a phone number and opening hours ("The Golden Crumb", "14 Bakery Lane, Covent Garden") without asking.

## Requirements
1. **Ask first.** When a build is a business's own website and the request is missing its name, address or phone, the agent asks before writing any code. It asks for the business name, address, phone, email and opening hours. Values already in the request are pre-filled.
2. **Countdown.**
   - The card shows a 15-second countdown, a "Use these details" button and a "Keep building / Skip" button.
   - Typing pauses the countdown. The server gives up to 90 seconds more, once, and never into the task's finishing reserve.
   - If nobody is watching the task, it doesn't wait at all.
3. **Fallback.** Skip, timeout and autonomous mode all use the fixed placeholders in `@codaq/core` `PLACEHOLDER_BUSINESS`, for the missing fields only. The values are visibly generic: "Your Business Name", a 555-01xx number and example.com. Nothing else is invented. The agent is told not to make up addresses, phone numbers, emails, hours, founding years, staff, awards, reviews or testimonials.
4. **Central config.**
   - All values live in one file in the generated app, `src/config/business.json`, together with a `placeholders` list. The app imports that file.
   - A banner above the preview names the fields that are still placeholders.
   - "Add real details" rewrites only that file. It's a normal versioned save and needs no AI run.

## Design
- `packages/core/src/business-details.ts` holds the fields, placeholders, prompt detection (`looksLikeBusinessSite`, `detailsFromPrompt`), the file format, `updateBusinessFile` and the agent brief.
- `services/api/src/agent/business-ask.ts` holds the ask/wait/fallback logic, with dependencies injected so it can be unit-tested. `worker/agent-run.ts` calls it before the agent loop: for builds only, not continuations or fixes, and only when no `business.json` exists yet.
- **Protocol.** The server sends `details_request {requestId, fields, seconds, expiresAt}` and later `details_resolved {outcome}`. The client sends `{action: "details", values | skip | hold}`. Answers are stored as `PERM#gen / DETAILS#id` items, owner-checked, first answer wins. Values are cleaned on the server: control characters are removed, lengths are capped, and phone and email formats are checked. A pending request is replayed on resume.
- **Web.** `DetailsCard` lives in `agent-panel.tsx` and `BusinessBanner` in `business-banner.tsx`.

## Tests
- Unit: `business-details.test.ts` (core) and `business-ask.test.ts` (answer, timeout, skip, hold, no-ask cases, WebSocket schema).
- UI: `apps/web/scripts/verify-business-details-ui.ts`, with a real WebSocket server playing the agent.
- Live (Bedrock): `services/api/scripts/business-live.ts` runs the production agent loop on the bakery prompt. It checks that the app imports the config, builds, and invents no phone, address, email or brand name.

## Not covered
- The mobile app doesn't show the card yet. It falls back to placeholders after 15 seconds and has no banner.
- Change requests to existing apps aren't asked again; the user edits the banner or the file.
