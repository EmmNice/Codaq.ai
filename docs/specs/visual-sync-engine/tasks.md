# Visual Sync Engine: tasks

Each phase ships behind its capability flag (off for dev/prod, on for lab) and leaves `npm test`, `typecheck` and `lint` green.

## Phase 1: core sync engine (`@codaq/core/visual`)
- [x] 1.1 `jsx-scan.ts`: element scanner on Sucrase's tokenizer (R1.4)
- [x] 1.2 `avt.ts`: AVT types, `parseAvt`, `findNode`, `hashSource`
- [x] 1.3 `tailwind.ts`: visual props, classify, cover rules, variants, safe values (R2.3, R2.5)
- [x] 1.4 `patch.ts`: `applyVisualPatches` with STALE, DYNAMIC_CLASSNAME, NO_STATIC_TEXT and UNSAFE_VALUE (R2.2, R2.4, R2.7)
- [x] 1.5 `history.ts`: undo/redo with conflict checks (R2.6)
- [x] 1.6 `buildApp({visualEdit})` source-location injection; publish and default output unchanged (R1.1–R1.3)
- [x] 1.7 Unit tests for 1.1–1.6

## Phase 2: visual editor in the web app
- [x] 2.1 Preview runtime bridge: hover, select, highlight (R7.4)
- [x] 2.2 `Preview` props `visualEdit`, `onSelect`, `highlight`, and a strict message check
- [x] 2.3 `VisualInspector` panel (layout, spacing, colour, type, radius, text, className, parent, breakpoint, Ask Codaq)
- [x] 2.4 Workspace wiring: apply, history, debounced save with `baseVersion`, 409 handling, disabled while streaming or for viewers (R2.8, R2.9)
- [x] 2.5 Capabilities in `GET /me` and the `Me` type; four new flags in `env.ts` and `stages.ts` (R8.1)
- [x] 2.6 Playwright checks: `scripts/verify-visual.ts` (pipeline in Chromium) and `scripts/verify-workspace-ui.ts` (the real workspace page, API mocked)

## Phase 3: Figma import
- [x] 3.1 `@codaq/core/figma`: `parseFigmaUrl`, types, `figmaToReact`, `figmaAppFiles` (R3.4, R3.5)
- [x] 3.2 Converter golden tests; the generated app passes `buildApp`
- [x] 3.3 `lib/figma.ts`: verify, token, fetch with timeout, cap and error mapping (R3.1–R3.3)
- [x] 3.4 Figma as an integration provider in `http/deploy.ts`, through the existing `PUT /integrations/{provider}`
- [x] 3.5 `POST /import/figma` in `http/import.ts` + route in `platform-api.ts` (ApiRoutes nested stack)
- [x] 3.6 Web: Figma on the Integrations page; an "Import from Figma" dialog in the workspace
- [x] 3.7 Unit tests for the API error mapping and limits

## Phase 4: visual self-healing
- [x] 4.1 browser-check: `textIssues` (clipped, wrapped) and the `compareTo` screenshot diff (R4.1)
- [x] 4.2 `visual-defects.ts`: Bedrock vision detector with a zod-validated output (R4.2)
- [x] 4.3 `visual-heal.ts`: `healFailures`, `judgeHeal` (R4.3, R4.4)
- [x] 4.4 `agent-run.ts` `verify()` integration: snapshot, heal round, verify, accept or revert, charges (R4.5)
- [x] 4.5 Unit tests

## Phase 5: component docs over MCP
- [x] 5.1 Platform config `docsServers` with validation
- [x] 5.2 `mcp-docs.ts`: Streamable-HTTP client, allowlist, caps, redaction (R5)
- [x] 5.3 `component_docs` tool, gated by capability and configuration
- [x] 5.4 Unit tests with a mocked fetch

## Phase 6: shadcn/ui defaults
- [x] 6.1 `ui-shadcn` kit module (R6.1)
- [x] 6.2 Theme preset applied when `components.json` exists (R6.2)
- [x] 6.3 Prompt guidance gated by `visualEditor` (R6.3)
- [x] 6.4 Kit catalog tests

## Phase 7: verification and rollout
- [x] 7.1 `npm run typecheck`, `npm run lint`, `npm test` at the root; `cdk synth` + stack-size check
- [x] 7.2 Live Bedrock check of the defect detector (lab account, with approval)
- [ ] 7.3 Deploy `CodaqLab` (`-c lab=true`) and smoke test (with approval; never dev/prod)
- [x] 7.4 Report: completed, test results, limitations, remaining work

## Remaining (not in this delivery)
- [ ] 7.3 Lab deploy and live smoke test with a real Figma file and token (needs approval and a Figma token)
- [ ] Console UI for `docsServers` (the API and audited settings save support it; there is no form yet)
- [ ] Mobile app: visual editing is desktop-only by design; Figma import from mobile is not built
- [ ] Figma OAuth app (only personal access tokens today)
- [ ] Canvas drag-to-reorder and resize handles
