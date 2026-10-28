# Visual Sync Engine, Figma import and visual self-healing: requirements

Status: approved for phased delivery (2026-10-28). Owner area: capabilities (deploys to `CodaqLab` only).

## Context and verified constraints

These facts were checked in the codebase and the environment before writing this spec. The design depends on them.

| Topic | Finding | Consequence |
|---|---|---|
| Preview | `@codaq/core/preview` `buildApp` transpiles each file with Sucrase and runs it in a `srcdoc` iframe with `sandbox="allow-scripts …"` and no `allow-same-origin`. The only message channel is iframe → parent `postMessage` (`source: "codaq-preview"`). The same builder runs in the browser-check Lambda. | Source locations must be injected at build time, preview target only. Selection uses the existing channel. |
| Saving | `PUT /projects/{id}/files` takes the whole file map plus `baseVersion` and returns 409 `VERSION_CONFLICT` when the project moved. Every save is an immutable S3 version. Agent tasks merge with a 3-way merge that keeps the user's version on conflict. | Visual edits reuse this route. No new write path, so conflict detection is shared with code edits and agent tasks. |
| Styling | Generated apps use React 18 on esm.sh and the Tailwind Play CDN with no `tailwind.config`. There is no shadcn/ui anywhere in the repo. | shadcn/ui becomes an opt-in kit module plus a preview theme preset. Existing projects render exactly as before. |
| Vision | `reviewDesign` already sends screenshots to Bedrock (Claude Sonnet 4.6 Converse image blocks). The browser-check Lambda (Chromium) returns screenshots and a DOM layout audit (overlaps, gaps, dead buttons). The agent loop has bounded repair rounds (`MAX_REPAIR_ROUNDS = 2`). | Self-healing extends these parts. It does not add a new browser stack. |
| Figma Power | The Kiro powers installed in this environment are agent-browser, github-cli, gitlab-cli and playwright. A Figma power exists in the Kiro catalog, but it is a Kiro IDE plugin that wraps Figma's MCP server for the developer's own Kiro session. Codaq's production agent runs on Bedrock in Lambda and cannot call Kiro powers. | **Not used.** Figma access is a first-party adapter on the Figma REST API (`api.figma.com/v1`). |
| Integrations | `PUT /integrations/{provider}` verifies a token with the provider and stores it KMS-encrypted (`encryptSecret`, context `{sub, provider}`). | The Figma personal access token reuses this path. |
| Feature flags | New capabilities ship off by default (`infra/config/stages.ts` `capabilities`) and are turned on for lab first. | Four new flags: `visualEditor`, `figmaImport`, `visualHeal`, `componentDocs`. |

## Glossary

- **AVT (Abstract Visual Tree)**: a typed tree of the JSX elements in a project. Each node maps to an exact source range.
- **Node ref**: `{file, start, hash}`. It identifies the element whose opening tag starts at `start` in `file`, as of the file content with that `hash`.
- **Visual patch**: a JSON mutation (`style`, `text`, `classes`) addressed to a node ref.
- **Heal round**: one automatic repair turn triggered by visual defects, followed by re-verification.

## Requirements

### R1. Source-mapped preview (AVT)
1. WHEN a preview is built with `visualEdit: true`, every JSX element in `.jsx/.tsx/.js` files SHALL carry a `data-codaq-loc` attribute (`<file>:<offset>`), except fragments.
2. Publish builds and default preview builds SHALL be byte-identical to the output before this feature.
3. IF a file can't be tokenized, THEN the build SHALL skip injection for that file and behave as before.
4. `parseAvt(file, source)` SHALL return every element with its tag, its opening-tag range, its className (static, partially static or dynamic) and its static text child, nested by parent.

### R2. Visual editing
1. WHEN the user turns on "Edit visually" and clicks an element in the preview, the editor SHALL select the matching AVT node and show its current layout, spacing, colour, typography and text.
2. Each change SHALL become one targeted patch that rewrites only that element's className string or text. All other bytes in the file SHALL stay unchanged.
3. Classes the editor doesn't manage (variants such as `hover:`, unknown utilities, custom classes) SHALL be preserved.
4. IF the className is dynamic (not a string literal, or a `cn()`/`clsx()` call without a leading literal), THEN the editor SHALL refuse the edit and offer to ask the agent with the exact location.
5. Values SHALL be validated: only Tailwind-safe tokens (no quotes, braces, backticks or `${`). Text SHALL be escaped for JSX.
6. Undo and redo SHALL work for at least 50 steps. An undo whose target file changed since the edit SHALL be refused as a conflict, never applied blindly.
7. IF the file changed after the preview was built (code edit, agent, another tab), THEN the patch SHALL be rejected as `STALE` and the preview rebuilt.
8. Saves SHALL use `PUT /projects/{id}/files` with `baseVersion`. A 409 SHALL show a conflict notice and reload. Local work SHALL never overwrite the newer version.
9. Visual editing SHALL be disabled while an agent task is running on the project and for roles without `edit`.

### R3. Figma import
1. Users SHALL connect Figma with a personal access token through the existing Integrations page. The token SHALL be verified with `GET /v1/me` and stored KMS-encrypted. It SHALL never be returned, logged or sent to a model.
2. `POST /import/figma {url, projectId?}` SHALL accept only `https://(www.)figma.com/(file|design|proto)/<key>/…` URLs with an optional `node-id`.
3. Figma API calls SHALL use a 15 s timeout and a response size cap, and SHALL map errors to user errors: invalid token, not found, rate limited, too large.
4. The converter SHALL produce semantic React/TSX:
   - auto layout becomes Flexbox (direction, gap, padding, alignment, wrap, fill/hug/fixed sizing);
   - grid auto layout becomes CSS Grid;
   - frames without auto layout infer a flex stack from child geometry, falling back to positioned children with a warning;
   - text becomes headings or paragraphs by size;
   - frames named like buttons, inputs, nav, header or footer become the matching elements;
   - vector nodes become inline SVG paths;
   - colours, radii, borders and shadows become Tailwind tokens (exact scale values, otherwise arbitrary values).
5. Import into an empty or new project SHALL produce a runnable app (index.html, main, App, package.json) that passes `buildApp` with no errors. Import into an existing project SHALL add `src/figma/<Name>.tsx` only, saved as a new version with `baseVersion`.
6. Limits: 3,000 nodes, nesting depth 40, 20 imports per hour per user.

### R4. Visual self-healing
1. The browser check SHALL report text clipping (text cut by `overflow:hidden` or ellipsis) and unwanted wrapping (short labels in buttons and links that wrap onto several lines) as structured layout issues.
2. WHEN `visualHeal` is on and the mechanical checks pass for a web task, the agent SHALL run a vision defect detector. It uses the configured vision model, `REVIEW_MODEL`, via Bedrock Converse with desktop and mobile screenshots, and returns only concrete rendering defects (misalignment, text wrapping or clipping, overlap, cut-off content, illegible contrast) as strict JSON.
3. Only defects with confidence ≥ 0.6 and severity medium or high SHALL trigger a heal round. Heal rounds share the existing repair limit (2 per task). Detection runs at most 2 times per task.
4. After a heal round, the platform SHALL re-verify and SHALL accept the heal only if all of these hold:
   - no new mechanical failure appeared;
   - the number of defects went down;
   - the screenshot changed less than 35% of pixels (a minimal fix, not a redesign).

   Otherwise the files the heal changed SHALL be reverted to the state before the heal, and the defects reported as unresolved.
5. Detector cost SHALL be charged like the design review. A detector outage SHALL never block a task.

### R5. Component documentation via MCP
1. The agent tool `component_docs` SHALL query only MCP servers on a staff-managed allowlist (platform config). It SHALL use HTTPS, an exact host match, no redirects, a 10 s timeout, a 64 KB response cap and at most 5 calls per task.
2. Results SHALL be treated as untrusted data: labelled, secret-redacted, never executed. They SHALL never change tool permissions.
3. No customer credential SHALL be forwarded to an MCP server.

### R6. shadcn/ui defaults
1. A `ui-shadcn` kit module SHALL provide Button, Card, Input, Label, Badge and Separator plus `cn()`, built on Tailwind and the shadcn CSS-variable theme.
2. WHEN a project contains `components.json` (the shadcn marker), preview and publish SHALL apply the shadcn Tailwind theme preset. Other projects SHALL be unaffected.
3. The agent prompt SHALL recommend the module for new React projects only when the `visualEditor` capability is on. Existing frameworks and styling SHALL be respected.

### R7. Multi-agent coordination and security
1. Every write SHALL go through version-guarded saves. Visual edits SHALL never run concurrently with an agent task in the same editor.
2. AI-generated or user-supplied values SHALL never be interpolated into shell commands. This feature adds no shell execution.
3. Untrusted code SHALL only run in the existing sandboxes (preview iframe, browser-check Lambda, Fargate workspace).
4. The iframe → parent selection message SHALL be accepted only from the preview iframe's own window with origin `"null"`, and SHALL be schema-checked.

### R8. Compatibility and rollout
1. All four flags SHALL default off for dev and prod and be on for lab.
2. With the flags off, the API, the web app and generated code SHALL behave exactly as before.
3. Existing unit tests SHALL keep passing. New pure logic SHALL have unit tests.

## Out of scope (this release)
- Editing on mobile (phone-sized screens can't support precise point-and-edit). Figma import from mobile.
- Figma OAuth app, which needs a registered Figma app and secret. Token-based access ships first.
- Drag-to-reorder and resize handles on the canvas.
- Writing changes back to Figma.
