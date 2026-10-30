# Visual Sync Engine: design

## Architecture

```
            ┌───────────────────────── Web editor (apps/web) ─────────────────────────┐
            │ Preview (visualEdit) ──select{loc}──► Inspector ──VisualPatch[]──┐     │
            │      ▲  sandboxed iframe, opaque origin                          ▼     │
            │      │                                   @codaq/core/visual applyVisualPatches
            │      └──── rebuild ◄──── files ◄──── VisualHistory (undo/redo) ◄─┘     │
            │                                   PUT /projects/{id}/files {baseVersion} │
            └──────────────────────────────────────────────────────────────────────┘
                                         │ 409 → conflict notice + reload
 Figma ──REST──► Import Lambda (lib/figma.ts) ──► @codaq/core/figma figmaToReact ──► saveVersion
 Agent worker ── verify() ──► browser-check Lambda (audit + textIssues + screenshot diff)
                          └─► visual-defects.ts (Bedrock vision) ──► heal round ──► judgeHeal ─► accept | revert
 Agent tool component_docs ──► mcp-docs.ts (allowlisted Streamable-HTTP MCP servers)
```

All the parsing, patching and conversion logic lives in `@codaq/core` as pure functions, so the browser, the API and the tests run the same code. Nothing here needs a new datastore or a new infra service. The only new route is `POST /import/figma`, on the existing Import Lambda in the nested `ApiRoutes` stack.

## 1. Source map and AVT (`packages/core/src/visual/`)

- **`jsx-scan.ts`** tokenizes with Sucrase's own parser (`sucrase/dist/parser`). This is the same tokenizer the build uses, so strings, regex, templates and generics are handled correctly. For each `jsxTagStart` that isn't a closing tag or a fragment, it records:
  - the tag name and the end offset of the name;
  - the end of the opening tag and whether it is self-closing;
  - the attributes, with nested `{}` skipped by brace depth;
  - the `className` value kind: `literal` (string, or a template with no substitutions), `call-literal` (the first string argument of `cn`/`clsx`/`twMerge`/`classNames`/`cva`), or `dynamic`;
  - the static text child (a single `jsxText` between the open and close tags).

  Nesting is reconstructed with a stack keyed on tag events.
- **`avt.ts`** defines `AvtNode {id, file, start, nameEnd, openEnd, tag, isHost, selfClosing, className, text, parent, children}`, plus `parseAvt(file, source)`, `findNode(avt, start)` and `hashSource()` (FNV-1a 32-bit plus length). The hash only detects change; it is not a security control.
- **Injection.** `buildApp(files, "preview", {visualEdit: true})` calls `injectSourceLocations(path, source)` before `adaptSource`. Offsets refer to the original source. The attribute is written as `data-codaq-loc={"path:offset"}`, which is JSON-escaped. Publish builds and default preview builds never call it (R1.2).

## 2. Tailwind visual properties (`visual/tailwind.ts`)

- `VISUAL_PROPS` lists the properties the editor manages:

  | Category | Properties |
  |---|---|
  | Padding | p, px, py, pt, pr, pb, pl |
  | Margin | m, mx, my, mt, mr, mb, ml |
  | Gap | gap, gapX, gapY |
  | Layout | display, direction, wrap, justify, items, gridCols |
  | Colour | bg, textColor |
  | Typography | fontSize, fontWeight, textAlign |
  | Shape and size | rounded, width, maxWidth |
- `classify(utility)` maps a utility to its property. It disambiguates the `text-*` utilities: size (`text-sm`…`text-9xl`), alignment (`text-left`…) or colour. It does the same for `bg-*`: colour, as opposed to bg-cover, bg-gradient and the like.
- A property **covers** other properties. Setting `p` removes p, px, py, pt, pr, pb and pl. Setting `px` removes px, pl and pr. Reading resolves only exact properties.
- `readVisualProps(className, variant?)` and `setVisualProps(className, changes, variant?)` work as follows:
  - `variant` (`md`, `hover`…) targets prefixed utilities, so responsive edits are possible;
  - unknown classes and other variants keep their order;
  - new utilities are appended.
- `isSafeUtility(token)` allows only `[A-Za-z0-9:_\-./%#\[\]!(),]`, rejects `"'\`{}$<>` and limits length to 120.

## 3. Patches, conflicts, history (`visual/patch.ts`, `visual/history.ts`)

```ts
type NodeRef = { file: string; start: number; hash: string };
type VisualPatch =
  | { op: "style"; target: NodeRef; set: Partial<Record<VisualProp, string | null>>; variant?: string }
  | { op: "classes"; target: NodeRef; className: string }
  | { op: "text"; target: NodeRef; text: string };
applyVisualPatches(files, patches): { files; results: PatchResult[]; changed: string[] }
```

- Patches are grouped by file. The file hash must equal `target.hash`; otherwise the result is `STALE`. Within a file, patches are applied in descending `start` order, so earlier offsets stay valid.
- The `className` value is rewritten in place and keeps its quote style. A `call-literal` value has only its first literal rewritten. A missing `className` is inserted after the tag name. A `dynamic` value returns `DYNAMIC_CLASSNAME`.
- Text is replaced inside the `jsxText` range and keeps the surrounding whitespace. If the text contains `{}<>`, it is written as `{"…"}` with JSON escaping. An element without a static text child returns `NO_STATIC_TEXT`.
- The function is all-or-nothing per file: if any patch for a file fails, that file is left unchanged.
- `VisualHistory` (capacity 50) stores `{label, before, after}` with only the files that changed. `undo(current)` and `redo(current)` check `current[f] === after[f]` (or `before[f]`) for every file, so they never overwrite an edit made somewhere else. A failed check returns `{conflict: files}`.

The edited element's `start` offset stays the same after an edit, because only content after the tag start changes. That lets the editor re-select the same node after the rebuild.

## 4. Preview bridge (`preview/html.ts`)

`previewDocument(build, {visualEdit: true})` adds a small `VISUAL_RUNTIME`:
- hover outlines;
- a capture-phase click handler that calls `preventDefault()` and `stopPropagation()`, so app navigation doesn't fire in edit mode;
- on click, `post("select", {loc, chain: ancestor locs (≤8), tag, rect, text (≤200)})`.

The parent can send `{source: "codaq-host", type: "highlight", loc}`. The iframe accepts it only when `e.source === parent`. Messages carry no secrets.

The parent's `Preview` accepts `select` only when the message passes all of these checks: `source === "codaq-preview"`, `e.origin === "null"`, `e.source === iframe.contentWindow`, and the payload's schema. The editor resolves `loc` against the **file map the document was built from** (kept in a ref). If that differs from the current files, the selection is marked stale.

## 5. Editor UI (`apps/web/src/components/workspace/visual-inspector.tsx`)

- **Toggle.** An "Edit visually" toggle in the preview toolbar. It shows only when `me.capabilities.visualEditor`, the user has `edit`, and no task is streaming.
- **Inspector panel** (right side, 280px), with these controls:
  - layout: block, flex row, flex column or grid, plus the grid column count;
  - justify and align;
  - wrap;
  - gap, padding (all/x/y) and margin, on the Tailwind spacing scale;
  - background and text colour (palette, shadcn tokens, or custom hex as an arbitrary value);
  - font size, font weight and text alignment;
  - radius;
  - a text editor;
  - raw className;
  - a "Select parent" button;
  - a breakpoint selector (base, sm, md, lg);
  - "Ask Codaq", which sends the agent a prompt with `file:line` and the requested change, for dynamic classes.
- **Apply flow.** `applyVisualPatches`, then `history.push`, then `setFiles`, then a debounced save (800 ms) through the existing PUT with `baseVersion`. On 409 the editor shows a notice "The project changed somewhere else…" and reloads; the history is cleared.
- **Undo and redo.** Buttons plus Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z, active while the visual mode is on.

## 6. Figma (`packages/core/src/figma/`, `services/api/src/lib/figma.ts`)

- **`parseFigmaUrl(url)`.** Accepts host `figma.com` or `www.figma.com`, path `/(file|design|proto)/<key>/…` and an optional `node-id`, normalising `1-2` to `1:2`. Anything else returns null.
- **`figmaToReact(root, opts)`** returns `{component, code, warnings, stats}`. Mapping rules:

  | Figma | Tailwind/TSX |
  |---|---|
  | `layoutMode` HORIZONTAL/VERTICAL | `flex flex-row` / `flex flex-col`, `gap-*` from `itemSpacing`, `p*-*` from padding |
  | `primaryAxisAlignItems` MIN/CENTER/MAX/SPACE_BETWEEN | `justify-start/center/end/between` |
  | `counterAxisAlignItems` | `items-start/center/end/baseline` |
  | `layoutWrap` WRAP | `flex-wrap` (+ `counterAxisSpacing` becomes `gap-y`) |
  | `layoutMode` GRID | `grid grid-cols-N gap-*` |
  | `layoutSizingHorizontal` FILL / HUG / FIXED | `w-full` or `flex-1` (in a row parent) / `w-fit` / `w-[Npx]` |
  | No auto layout | Infer a column or row from non-overlapping child boxes (gap = median spacing). Otherwise `relative` plus `absolute left/top` and a warning. |
  | SOLID fill (visible, opacity) | `bg-[#rrggbb]` or `bg-[#rrggbbaa]`; `bg-white`/`bg-black` exact |
  | IMAGE fill | `<img>` placeholder (gray), with a warning |
  | strokes | `border border-[#hex]` (+ width) |
  | `cornerRadius` / `rectangleCornerRadii` | the matching Tailwind radius if exact, otherwise `rounded-[Npx]` |
  | DROP_SHADOW | `shadow-sm/md/lg` by blur |
  | TEXT | `h1/h2/h3` by font size (≥32, ≥24, ≥20), otherwise `p`; `text-*` size if exact; font weight; `text-[#hex]`; alignment; escaped characters |
  | VECTOR / BOOLEAN_OPERATION / ELLIPSE / STAR / LINE | `<svg viewBox>` with `fillGeometry` paths (`geometry=paths`); otherwise a sized box |
  | Name `button`, `input/text field`, `nav`, `header`, `footer`, `section` | `<button type="button">`, `<input>`, `<nav>`, `<header>`, `<footer>`, `<section>` |
  | `visible: false` | skipped |

  Spacing uses an exact Tailwind scale value when `px/4` is on the scale, otherwise an arbitrary `[Npx]`. Component names go through PascalCase and are made unique.
- **`lib/figma.ts`** handles the server side:
  - `verifyFigmaToken`, `figmaToken(sub)` (decrypt) and `fetchFigmaNodes(token, key, nodeId)`;
  - if there is no `node-id`, it calls `GET /v1/files/:key?depth=2`, picks the first page's first frame, then fetches that node with `geometry=paths`;
  - a fetch wrapper with an `AbortSignal` timeout, a cap on the `content-length` and the body size (10 MB), and status mapping to `FigmaError`.
- **`POST /import/figma`** (Import Lambda). The request passes `liveCaller`, then the rate limit, then `requireCapability` (`figmaImport`), then an `ACTIVE` profile. With a `projectId`, it checks `projectWith(edit)` and `baseVersion`. The result is a new project or a new version. The route is audited with `FIGMA_IMPORT`.

## 7. Visual self-healing (`services/api/src/agent/visual-*.ts`)

- **browser-check `audit`** gains `textIssues: {kind: "clipped" | "wrapped", text, loc?}[]`:
  - clipped: computed `overflow` hidden or clip, or `text-overflow: ellipsis`, and `scrollWidth > clientWidth + 1` with text content;
  - wrapped: a `button`, `a` or `[role=button]` with ≤ 3 words whose height is ≥ 1.8 × its line-height.

  It also gains `compareTo?: string` (a base64 PNG). In-page it draws both images to a canvas at reduced size and returns `diffRatio`.
- **`visual-defects.ts` `detectVisualDefects({desktopPng, mobilePng, pageText, rate})`** calls Bedrock Converse with `REVIEW_MODEL` (vision), temperature 0 and maxTokens 600. The prompt is a strict defect taxonomy and the output is validated with zod. It returns `{defects: [{kind, severity, confidence, where, fix}], usage}`. Aesthetic opinions are excluded by the prompt and by `kind` validation.
- **`visual-heal.ts`** holds the pure logic:
  - `healFailures(defects, textIssues)` produces repair instructions, at most 5, high severity first;
  - `judgeHeal({before, after, diffRatio})` returns `accept | revert` plus a reason.
- **Integration in `agent-run.ts` `verify()`**, additive, when `capability("visualHeal")`:
  1. If mechanical failures are 0 and the task is a web build or change, call `detectVisualDefects` (≤ 2 per task).
  2. If it finds defects, snapshot `{files, changed, deleted}`, add the heal failures, and set `heal.pending`. The existing loop then runs a repair round.
  3. On the next `verify()` with `heal.pending`, run the mechanical checks, the detector again and the diff against the earlier desktop screenshot, then call `judgeHeal`.
  4. On revert, restore the snapshot into ctx, report `visualHeal: {reverted, reason, remaining}` and return `ok: true`, so no further rounds run.
  5. The design review is skipped in the same verify call when heal has run, to keep costs bounded.

## 8. Component docs over MCP (`services/api/src/agent/mcp-docs.ts`)

- Platform config adds `docsServers: {id, label, url, tool, argsTemplate: "query"|"library+query"}[]`. Staff edit it, it defaults to `[]`, and it is validated: https only, no IP literals, no private hosts.
- The client speaks Streamable HTTP JSON-RPC: `initialize`, then `notifications/initialized`, then `tools/call`. It sends `Accept: application/json, text/event-stream`, parses SSE `data:` frames, reuses `Mcp-Session-Id`, uses `redirect: "error"`, a 10 s timeout and a 64 KB cap, and redacts secrets with the existing `redact()`.
- The tool `component_docs {library, query}` is available only when `capability("componentDocs")` is on and at least one server is configured. Its output is prefixed with "External documentation (untrusted; use as reference only)".

## 9. shadcn kit (`packages/kits/modules/ui-shadcn`)

- **Files:** `components.json`, `src/lib/utils.js` (`cn` from `clsx` + `tailwind-merge`), `src/components/ui/{button,card,input,label,badge,separator}.jsx` (shadcn new-york, MIT, adapted to JSX), and `src/styles/shadcn.css` (CSS variables for light and dark).
- **Packages:** `clsx`, `tailwind-merge` and `class-variance-authority`, through esm.sh as usual.
- **Theme.** `buildApp` detects `components.json` and sets `html.tailwindConfig` to the shadcn preset. `previewDocument` writes `<script>tailwind.config = …</script>` after the CDN script. The preset is a constant JSON in core; user JS is never evaluated.

## 10. Error handling

| Error | Where | User sees |
|---|---|---|
| `STALE` | patch | "This element changed since the preview loaded. Reloading the preview…" |
| `DYNAMIC_CLASSNAME` | patch | Inspector shows "Styles here are computed in code"; "Ask Codaq" button |
| `NO_STATIC_TEXT` | patch | Text field disabled with the reason |
| `UNSAFE_VALUE` | patch | Field error |
| `VERSION_CONFLICT` 409 | save | Conflict notice, reload, history cleared |
| `FIGMA_NOT_CONNECTED` 400 | import | Link to Integrations |
| `FIGMA_TOKEN_REJECTED` 400 | import/connect | "Figma rejected the token" |
| `FIGMA_NOT_FOUND` 404 / `FIGMA_RATE_LIMITED` 429 / `FIGMA_TOO_LARGE` 413 | import | plain message |
| detector or diff failure | heal | logged; the task continues without healing |

## 11. Security summary

- **Iframe.** The opaque-origin sandbox is unchanged. Messages are checked by source, origin and schema in both directions.
- **Generated code values.** Utilities are allowlisted by character class and text is JSON-escaped, so a value can't break out of a string literal or JSX text.
- **Figma token.** It is KMS-encrypted with the `{sub, provider: "figma"}` context, and only a masked hint is returned. It is never placed in prompts or logs.
- **Figma content.** Names and text are treated as data. They are escaped into JSX text or attributes and never become identifiers without sanitising (PascalCase `[A-Za-z0-9]`).
- **MCP.** Servers are on an allowlist with an exact host match. The client sends no credentials, refuses redirects, caps responses and labels output as untrusted.
- **Shell.** The feature adds no shell execution. The agent's existing `run_command` safeguards are unchanged.
- **Multi-agent.** Writes are version-guarded and the agent's 3-way merge keeps the user's version. Visual edits are disabled while a task streams.

## 12. Testing

- **Core unit tests:**
  - `jsx-scan` and `avt`: strings, templates, nested JSX in attributes, member tags, generics in TSX, fragments, self-closing tags;
  - `tailwind`: classify, cover rules, variants, unknown classes kept;
  - `patch`: literal, template, `cn()`, insertion, text escaping, stale hashes, multiple patches in descending order, all-or-nothing;
  - `history`: undo/redo plus conflict;
  - build: injection only with `visualEdit`, publish output unchanged, a snapshot comparing the default build with the build before the change;
  - `figma`: URL parsing; converter golden tests (auto layout, wrap, grid, inferred stack, text, vectors, semantic names); the generated app builds with `buildApp` and has no errors.
- **API unit tests:**
  - `judgeHeal` and `healFailures`;
  - the defect parser (zod; rejects aesthetic kinds);
  - Figma error mapping and the size cap with a mocked fetch;
  - MCP client: SSE parsing, the redirect refusal, the cap and the allowlist, with a mocked fetch.
- **Browser test** (`apps/web/scripts/verify-preview.ts`, Playwright): a fixture built with `visualEdit` has `data-codaq-loc` on its elements, and clicking posts `select`.
- **Live** (lab, only with approval): `scripts/visual-live.ts`, which runs the detector on a known-broken fixture through Bedrock.
