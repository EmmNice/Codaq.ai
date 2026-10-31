/**
 * Feature testing: a separate, small tester (its own model context, so the builder's stays clean)
 * uses the app the way a person would and reports which requested features really work.
 *
 * It exists for the failure every builder has: screens that look finished but don't work — a
 * search box that filters nothing, an "Add to cart" that adds nothing, a form that never submits,
 * tabs that don't switch. Rendering checks can't see that; only using the feature can.
 *
 * Each `try` starts from a fresh page load and runs a short list of actions (click, type, press),
 * then reports what is on screen, the controls, errors and failed requests. The tester decides
 * from the visible result whether the feature did what it promises, then calls `report`.
 */
import { ConverseCommand, type ContentBlock, type Message, type Tool } from "@aws-sdk/client-bedrock-runtime";
import { computeCharge, getModel, type MarkupRate } from "@codaq/core";
import { bedrock } from "../lib/bedrock.js";
import type { BrowserReport, BrowserRequest } from "./browser-check.js";

/** Fast and cheap: a test round costs about a cent. */
export const TESTER_MODEL = "claude-haiku-4-5" as const;
const MAX_TURNS = 10;
const MAX_TRIES = 12;
/** Actions per try (sign-in, navigation, a form and its submit). */
const MAX_ACTIONS = 24;

export interface FeatureResult {
  feature: string;
  works: boolean;
  /** What the tester saw (one line). */
  evidence: string;
  /** What's wrong, when it doesn't work, in words the builder can act on. */
  problem?: string;
}

export interface FeatureTestReport {
  results: FeatureResult[];
  /** The actions of a sign-in try that worked: replayed for signed-in screenshots (design review). */
  signIn?: BrowserRequest["actions"];
  tries: number;
  usage: { inputTokens: number; outputTokens: number; chargeMicro: number; rawMicro: number };
}

const SYSTEM = `You are a meticulous QA tester for a web app an AI just built. You test it like a real user, in a real browser.
You get the user's request and the app's planned features. Pick the 3-6 features that matter most to the user (search, filters, add to cart, forms, tabs, navigation to detail pages, sign-up flows, calculators…). For each one:
1. Call try with a short list of actions from a fresh page load. Use clickText with words on the control, or fill with a selector from the controls list, then press Enter or click the submit button.
2. Judge from what is visible afterwards whether the feature REALLY did its job: results changed, an item appeared in the cart, a detail page opened with the right content, a confirmation showed, the count went up. Looking right is not enough; it must react correctly.
3. If an action failed because you guessed wrong, try once more with the controls list; don't blame the app for your own wrong selector.
Ignore purely decorative things and things that need real payment, email or third-party accounts.
Sign-in: the preview runs the app with an in-browser demo backend. Use the demo sign-in details given in the request (for example a phone number and the code 123456); a demo OTP code counts as working sign-in, not a third-party account. Every try starts from a fresh page with empty storage, so start each try that needs an account with the sign-in actions. A try runs at most 24 actions: fill only the fields a form requires. Use fill for every kind of field, including dates (YYYY-MM-DD), times (HH:MM) and dropdowns (the option's text or value). Only test the features the request says are built.
When you're done, call report once with every feature you tested. Be honest and specific: "Searching 'goblin' still shows all 8 stories" is useful; "search broken" is not.`;

const TOOLS: Tool[] = [
  {
    toolSpec: {
      name: "try",
      description: "Load the app fresh, run the actions in order, and return what is on screen afterwards (visible text, route, controls, errors).",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            feature: { type: "string", description: "Which feature this tests" },
            viewport: { type: "string", enum: ["desktop", "mobile"] },
            actions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  type: { type: "string", enum: ["click", "clickText", "fill", "press", "wait", "route"] },
                  selector: { type: "string" },
                  text: { type: "string", description: "For clickText: words on the button/link (regex, case-insensitive)" },
                  value: { type: "string" },
                  key: { type: "string" },
                  ms: { type: "integer" },
                  path: { type: "string", description: "For route: an in-app path to open after signing in, e.g. /patients/new" },
                },
                required: ["type"],
              },
            },
          },
          required: ["feature", "actions"],
        },
      },
    },
  },
  {
    toolSpec: {
      name: "report",
      description: "Report the result of every feature tested. Call once, at the end.",
      inputSchema: {
        json: {
          type: "object",
          properties: {
            results: {
              type: "array",
              items: {
                type: "object",
                properties: { feature: { type: "string" }, works: { type: "boolean" }, evidence: { type: "string" }, problem: { type: "string" } },
                required: ["feature", "works", "evidence"],
              },
            },
          },
          required: ["results"],
        },
      },
    },
  },
];

const summarize = (r: BrowserReport) => ({
  route: r.route,
  visibleText: (r.visibleText ?? r.text).slice(0, 1600),
  controls: (r.controls ?? []).slice(0, 40),
  actionErrors: r.actionErrors.slice(0, 4),
  pageErrors: r.pageErrors.slice(0, 3),
  failedRequests: r.failedRequests.slice(0, 4),
});

/** A sign-in or one-time-code screen (the first screen of a staff app, or a step that didn't get past it). */
export const looksLikeSignIn = (text: string) => /\b(sign in|log in|login|verification code|one-time code|enter (the |your )?(\d-digit )?code|send (me a |the )?code|otp)\b/i.test(text) && text.length < 1500;
/** Only apps that open on a sign-in screen need signed-in screenshots. */
const SIGNED_IN_FIRST = { test: (t: string) => looksLikeSignIn(t) };

export async function testFeatures(input: {
  request: string;
  plan: string[];
  files: Record<string, string>;
  browser: (req: BrowserRequest) => Promise<BrowserReport>;
  rate?: MarkupRate;
  deadline: number;
  /** More turns for apps where every try starts with signing in (phased builds). */
  maxTurns?: number;
}): Promise<FeatureTestReport | null> {
  const maxTurns = input.maxTurns ?? MAX_TURNS;
  // Tries that ended inside the app (past any sign-in page): the shortest one is replayed for
  // signed-in screenshots (live: replaying the try named "sign-in" stopped on the code screen).
  const inside: NonNullable<BrowserRequest["actions"]>[] = [];
  const signInSteps = () => (inside.length ? [...inside].sort((a, b) => a.length - b.length)[0] : undefined);
  const model = getModel(TESTER_MODEL);
  const usage = { inputTokens: 0, outputTokens: 0 };
  let tries = 0;
  // The first look: what's on the home screen and what can be clicked.
  const first = await input.browser({ files: input.files, viewport: { width: 1280, height: 800 } });
  const firstScreen = first.visibleText ?? first.text ?? "";
  const messages: Message[] = [
    {
      role: "user",
      content: [
        {
          text: `User's request:\n${input.request.slice(0, 2500)}\n\nPlanned features:\n${input.plan.map((p, i) => `${i + 1}. ${p}`).join("\n").slice(0, 2500) || "(none listed: infer them from the request)"}\n\nThe home screen right now:\n${JSON.stringify(summarize(first)).slice(0, 6000)}`,
        },
      ],
    },
  ];
  for (let turn = 0; turn < maxTurns && Date.now() < input.deadline; turn++) {
    // Near the end (time or turns), every try is refused so the tester reports what it found
    // instead of running out with no verdict (live: phased builds lost the whole test that way).
    const wrapUp = turn >= maxTurns - 2 || Date.now() > input.deadline - 30_000;
    const res = await bedrock.send(
      new ConverseCommand({ modelId: model.bedrockModelId, system: [{ text: SYSTEM }], messages, toolConfig: { tools: TOOLS }, inferenceConfig: { maxTokens: 1500, temperature: 0 } }),
    );
    usage.inputTokens += res.usage?.inputTokens ?? 0;
    usage.outputTokens += res.usage?.outputTokens ?? 0;
    const content = res.output?.message?.content ?? [];
    messages.push({ role: "assistant", content });
    const calls = content.filter((b): b is ContentBlock.ToolUseMember => "toolUse" in b && Boolean(b.toolUse));
    if (!calls.length) break;
    const results: ContentBlock[] = [];
    for (const c of calls) {
      const { name, toolUseId, input: args } = c.toolUse!;
      if (name === "report") {
        const raw = ((args as { results?: unknown[] })?.results ?? []) as Partial<FeatureResult>[];
        const charge = computeCharge(usage, model.pricing, input.rate);
        const steps = raw.some((r) => r?.works) ? signInSteps() : undefined;
        return {
          ...(steps ? { signIn: steps } : {}),
          results: raw
            .filter((r) => r && typeof r.feature === "string")
            .slice(0, 8)
            .map((r) => ({ feature: String(r.feature).slice(0, 80), works: Boolean(r.works), evidence: String(r.evidence ?? "").slice(0, 240), ...(r.works ? {} : { problem: String(r.problem ?? r.evidence ?? "").slice(0, 300) }) })),
          tries,
          usage: { ...usage, chargeMicro: charge.userChargeMicro, rawMicro: charge.rawCostMicro },
        };
      }
      let out: unknown;
      if (tries >= MAX_TRIES || wrapUp) out = { error: "No more tries left. Call report now with what you found." };
      else {
        tries++;
        const a = args as { actions?: BrowserRequest["actions"]; viewport?: string; feature?: string };
        // Sign-in plus a full form easily needs more than a dozen steps; extra ones used to be dropped
        // silently, so the submit never happened and the form "didn't work".
        const dropped = Math.max(0, (a.actions?.length ?? 0) - MAX_ACTIONS);
        const r = await input
          .browser({ files: input.files, viewport: a.viewport === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 800 }, actions: (a.actions ?? []).slice(0, MAX_ACTIONS) })
          .catch((e) => ({ error: (e as Error).message }) as never);
        const rep = r as BrowserReport;
        if (!("error" in (r as object)) && (a.actions?.length ?? 0) >= 2 && a.viewport !== "mobile" && rep.rendered && !rep.actionErrors?.length && SIGNED_IN_FIRST.test(firstScreen) && !looksLikeSignIn(rep.visibleText ?? rep.text ?? ""))
          inside.push(a.actions!.slice(0, MAX_ACTIONS));
        out = "error" in (r as object) ? r : { ...summarize(r as BrowserReport), ...(dropped ? { note: `Only the first ${MAX_ACTIONS} actions ran; ${dropped} were dropped. Use fewer actions (fill only the required fields).` } : {}) };
      }
      results.push({ toolResult: { toolUseId, content: [{ text: JSON.stringify(out).slice(0, 7000) }] } });
    }
    messages.push({ role: "user", content: results });
  }
  // Out of turns or time: one last call that must report what was found, so a long app (sign-in
  // first) still gets a verdict instead of none (phased acceptance, 2026-10-30: four phase attempts
  // ended "not tested" because the tester never reached its report).
  if (Date.now() < input.deadline + 30_000) {
    const last = messages.at(-1);
    const nudge = { text: "Time is up. Call report now with every planned feature: works=true only for what you actually saw working; for the rest, works=false with what you saw." };
    if (last?.role === "user") last.content = [...(last.content ?? []), nudge];
    else messages.push({ role: "user", content: [nudge] });
    const res = await bedrock
      .send(new ConverseCommand({ modelId: model.bedrockModelId, system: [{ text: SYSTEM }], messages, toolConfig: { tools: TOOLS, toolChoice: { tool: { name: "report" } } }, inferenceConfig: { maxTokens: 1500, temperature: 0 } }))
      .catch(() => null);
    if (res) {
      usage.inputTokens += res.usage?.inputTokens ?? 0;
      usage.outputTokens += res.usage?.outputTokens ?? 0;
      const call = (res.output?.message?.content ?? []).find((b): b is ContentBlock.ToolUseMember => "toolUse" in b && b.toolUse?.name === "report");
      if (call) {
        const raw = ((call.toolUse!.input as { results?: unknown[] })?.results ?? []) as Partial<FeatureResult>[];
        const charge = computeCharge(usage, model.pricing, input.rate);
        const results = raw
          .filter((r) => r && typeof r.feature === "string")
          .slice(0, 8)
          .map((r) => ({ feature: String(r.feature).slice(0, 80), works: Boolean(r.works), evidence: String(r.evidence ?? "").slice(0, 240), ...(r.works ? {} : { problem: String(r.problem ?? r.evidence ?? "").slice(0, 240) }) }));
        const steps = results.some((r) => r.works) ? signInSteps() : undefined;
        if (results.length) return { results, tries, ...(steps ? { signIn: steps } : {}), usage: { ...usage, chargeMicro: charge.userChargeMicro, rawMicro: charge.rawCostMicro } } as FeatureTestReport;
      }
    }
  }
  return null; // no verdict (never blocks the build)
}

/** Repair-round text for the builder: only features that don't work, in plain words. */
export function featureFailures(r: FeatureTestReport | null): string[] {
  return (r?.results ?? []).filter((x) => !x.works).map((x) => `Feature test (used the app like a visitor): "${x.feature}" doesn't work. ${x.problem ?? x.evidence} Make it really work (wire the handler and state, use real data flow), then check it again.`);
}
