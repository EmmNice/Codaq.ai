# How the leading agent builders plan, build and debug, and what Codaq should take from them

Researched 2026-10-26. Sources are linked; everything is paraphrased.

## What each one does well

| Product | Planning | Building | Checking its own work | Debugging |
|---|---|---|---|---|
| **Devin** (Cognition) | Drafts a plan you can edit before it starts. On a backlog it posts a confidence score (green, yellow, red), the files involved and open questions for each ticket. | Long sessions in its own VM. Big jobs split across parallel "managed Devins". Reusable **playbooks** for repeated tasks, plus team **knowledge**. | Runs tests, then opens a PR and answers review comments. | Reproduces, fixes, reruns the tests. Reads the docs in its browser. |
| **Replit Agent 3** | Builds from a plan. | Up to 200+ minutes on its own. | **Self-testing in a real browser** to catch "Potemkin interfaces": screens that look finished but whose buttons, data or links don't work. The test is a **separate sub-agent**, so the builder's context stays clean. It writes Playwright *code* in a persistent notebook (not one click per tool call) and gets a trimmed DOM, client/server logs and read-only DB queries. Median cost about $0.20 per session. | Same loop: test, see what's broken, fix, test again. |
| **v0** (Vercel) | Plans its tasks itself. | **Dynamic system prompt**: notices what the request is about (an SDK, a framework) and injects up-to-date versions and curated examples, instead of trusting web search. | **Fixes while it streams** ("LLM Suspense"), for example swapping a lucide icon that doesn't exist for the closest real one in under 100 ms, with no model call. **Autofixers** after streaming: adds missing package.json dependencies, wraps react-query in its provider, repairs common JSX/TS errors, all in under 250 ms. | Recovers from its own build errors. Web search with citations. |
| **Lovable** | **Plan mode**: reads code and logs, asks questions and writes a plan without changing anything. One click turns it into a build. | Build mode shows visible tasks. A **Details view** has a timeline of every step and a Changes tab. Follow-up messages mid-build are picked up at the next step. | Browser tests, frontend tests, backend checks. | Reads console and network logs itself. **"Try to fix"** is free. Advice for stubborn bugs: stop blind retries and find the root cause in Plan mode first. **Credit check-ins** pause expensive tasks. |
| **Bolt** | **Plan mode** button in the chat box. Costs less because it changes nothing. | Standard and Max agents. | Diagnose in Plan mode, then fix in Build mode. | Free version restore. |
| **Cursor** | Ask (read-only), Plan (edits only after you approve), Agent. | Checkpoints. | | **Debug mode**: writes several hypotheses, adds logging to test them, asks you to reproduce, fixes from the real runtime data (often a 2-3 line change), asks you to check again, then removes the logging. |
| **Kiro** | **Specs**: requirements (user stories with acceptance criteria), then a design, then numbered tasks, each reviewed before code. | Runs the task list one task at a time, linked back to the requirements. **Steering** files are lasting project rules. **Hooks** run the agent on events (save, create, commit). Autopilot or supervised. | Each task is checked against its acceptance criteria. Checkpoints. | Bug-fix specs: what's wrong, the expected behaviour, and what must not change. |

Sources:
- [Devin docs](https://docs.devin.ai/get-started/first-run), [playbooks](https://docs.devin.ai/product-guides/creating-playbooks), [backlog planning](https://docs.devin.ai/use-cases/gallery/bulk-plan-backlog), [advanced mode](https://docs.devin.ai/work-with-devin/advanced-mode)
- [Replit self-testing](https://replit.com/blog/automated-self-testing), [App Testing](https://docs.replit.com/features/agent/app-testing)
- [How v0 became an effective agent](https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent)
- [Lovable Build mode](https://docs.lovable.dev/features/agent-mode), [Lovable debugging](https://docs.lovable.dev/prompting/prompting-debugging)
- [Bolt Plan mode](https://support.bolt.new/prompting/plan-mode)
- [Cursor Debug mode](https://cursor.com/blog/debug-mode)
- [Kiro](https://kiro.dev/blog/introducing-kiro/), [specs deep dive](https://kiro.dev/blog/from-chat-to-specs-deep-dive/)

## Where Codaq stands

**Codaq already has these, roughly at their level:**
- a tool agent with a visible plan;
- build checks and a browser check that clicks through the app;
- a design review on screenshots (paid plans);
- platform checks for overlapping elements, empty bands and buttons that do nothing;
- repair rounds;
- security checks with free fixes;
- messages mid-task, and "Ask first" or "Autonomous";
- versions with restore;
- tested templates and modules;
- managed databases;
- pull requests on linked repositories.

**Missing or weaker:**

| Gap | Who does it | Effect on Codaq users |
|---|---|---|
| 1. **Plan mode** (read-only plan, then "Build this") | Lovable, Bolt, Cursor, Kiro, Devin | People with big ideas can't agree a plan before spending credit. Today a vague request goes to chat and we ask "does this sound good?" in plain text, with no button. |
| 2. **A separate testing sub-agent** with a persistent browser script, DOM, logs and DB reads | Replit | Our browser check runs a fixed list of actions inside the builder's context: expensive, and it misses features that look done but don't work. |
| 3. **Instant deterministic autofixers** (missing deps, unknown lucide icons, missing providers, bad imports) | v0 | Small mistakes cost a whole repair round (a model call) or reach the user as a broken preview. This hurts most on Free (Haiku, 30 calls). |
| 4. **Debug mode**: hypotheses, then logging, then reproduce, then the smallest fix, then confirm | Cursor, Lovable | Our debug prompt is three lines ("reproduce, fix, rerun"). Hard bugs get big speculative rewrites. |
| 5. **Project memory / rules** ("always use our brand colours", "this app is for nurses") | Kiro steering, Devin knowledge, Lovable knowledge | Users repeat themselves every task. |
| 6. **Current library knowledge injected per request** | v0 | The model's training data picks old versions (the vite 5 we saw). |
| 7. **Details timeline**: every step plus a per-task diff | Lovable, Kiro | We now fold steps into one line, but there's no "what exactly changed" view per task. |
| 8. **Specs for big builds**: requirements, design, tasks | Kiro | Full-stack apps run as one long task. When the steps run out, the user can't see what was planned versus done. |
| 9. **Credit check-in** with "continue or wrap up" | Lovable | We stop at the budget. The user can't choose to continue. |

## What to build, in order

1. **Instant autofixers (gap 3).** Cheapest, and helps Free the most. After each `write_file` and before `check_build`:
   - add missing npm dependencies (exact current versions) to package.json;
   - swap lucide icon names that don't exist for the closest real one;
   - fix import paths that differ only by case or extension;
   - wrap react-query and router hooks in their providers;
   - replace image URLs that aren't from `find_images` or generated images with a themed block.

   Deterministic, no model call.
2. **Plan mode (gap 1).**
   - A "Plan" toggle next to "Ask first". The agent reads the project and returns a short plan as a card: what it will build, the screens, the data, open questions.
   - A **Build this plan** button that starts the build with the plan attached.
   - Vague requests open Plan mode automatically instead of a text question. Plan messages are cheap (chat model, no sandbox).
3. **Testing sub-agent (gap 2).**
   - Give `check_in_browser` a "test this flow" mode: a fresh, small model context gets the flow list from the plan, writes a Playwright script in a persistent page, and sees a trimmed DOM, console and network errors and API responses.
   - It reports back only what works and what's broken.
   - It targets features that look done but don't work: buttons without handlers, mocked data, links that go nowhere.
4. **Debug mode (gap 4).** For the debug intent, a fixed loop:
   - reproduce (preview errors, server logs, http_request);
   - write 2-3 hypotheses;
   - add temporary logging and run;
   - make the smallest fix;
   - rerun the reproduction;
   - remove the logging.

   The user sees the hypotheses and the evidence in the steps.
5. **Project memory (gap 5).** A "Project rules" box in Tools, which Codaq can also offer to fill ("Remember this?"). Rules are added to every task's context.
6. **Library knowledge (gap 6).** A maintained manifest of current versions and short usage notes (React, router, recharts, lucide, Tailwind, Stripe/Bachs, Supabase/DSQL), added to the prompt only when the request needs it. Also refreshes the package rules.
7. **Details timeline (gap 7).** "Details" on each turn opens the full step list and the files changed with diffs. Default stays folded and simple.
8. **Specs for heavy builds (gap 8)** and **credit check-ins (gap 9)**, once 1-7 land.

## How we'll know it's working

- Re-run the quality evals (`eval/quality*`) and `eval/live-resume.ts` on Free (Haiku) and Plus, before and after each step.
- Measure:
  - first-try preview success;
  - broken images per build;
  - buttons that do nothing per build;
  - repair rounds used;
  - cost per build;
  - share of requests that build without a confirm round-trip.
