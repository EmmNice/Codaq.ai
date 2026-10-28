/**
 * Spec mode (like Kiro's specs; @codaq/core specs.ts has the file layout and task parsing).
 *   - Writing a spec: the agent reads the project, then writes requirements.md, design.md and
 *     tasks.md under .codaq/specs/<feature>/. Only those files may change (ToolContext.writeScope),
 *     only reading/writing tools are offered, and the app's checks don't run (the app didn't change).
 *   - Running a task: an ordinary agent task, told to read the spec first, build only that task,
 *     verify it, and tick it off in tasks.md.
 */
import { listSpecs, SPEC_ROOT } from "@codaq/core";
import type { FileMap } from "./tools.js";

/** Tools a spec-writing task may use: read the project and the web, write Markdown, ask. */
export const SPEC_TOOLS: ReadonlySet<string> = new Set(["list_files", "read_file", "search_files", "write_file", "edit_file", "delete_file", "git_status", "ask_user", "web_search", "fetch_url", "package_info"]);

/** Instructions added to the user's message when Spec mode is on. */
export function specWriteBrief(files: FileMap): string {
  const existing = listSpecs(files);
  const list = existing.length
    ? `Specs already in this project: ${existing.map((s) => `${s.name} (${s.done}/${s.total} tasks done)`).join(", ")}. If the message is about one of them, revise that spec in place (keep tasks already ticked [x]); otherwise start a new one.`
    : "This project has no specs yet.";
  return `[Codaq: SPEC MODE. Don't change the app. Turn the request into a spec the owner reviews before anything is built.
${list}
1. Read what exists first (list_files, then the files the feature touches), so the spec fits this codebase: its stack, structure, data and naming. Look things up (package_info, fetch_url) when the feature depends on a library or service.
2. Pick a short folder name in lowercase-with-dashes for the feature and write exactly these three files under ${SPEC_ROOT}<name>/ with write_file:

requirements.md
# Requirements: <feature>
## Introduction
2-4 sentences: what it is, who it's for, what's out of scope.
## Requirements
### Requirement 1: <short title>
**User story:** As a <role>, I want <capability>, so that <benefit>.
#### Acceptance criteria
1. WHEN <event or condition> THEN the app SHALL <observable behaviour>
2. IF <precondition> THEN the app SHALL <behaviour>
(3-6 requirements; 2-5 testable criteria each, numbered 1.1, 1.2… by position. Cover empty states, errors and validation, not just the happy path. Concrete values, never "fast" or "user-friendly".)

design.md
# Design: <feature>
## Overview
## Architecture (which existing files and folders change, what's new, how the parts talk; a small Mermaid diagram if it helps)
## Components and interfaces (each component, endpoint or function with its inputs and outputs)
## Data model (fields with types; storage: localStorage, the project's database, or an API)
## Error handling
## Testing (how each requirement will be checked: build, browser actions, API calls, unit tests)
(Decisions, not options. Use the project's existing stack and conventions. Under 900 words.)

tasks.md
# Implementation plan
- [ ] 1. <a small, testable coding step>
  - <what to do, the files involved>
  - _Requirements: 1.1, 1.2_
- [ ] 2. <next step>
  - [ ] 2.1 <sub-step, only when a step is big>
    - _Requirements: 2.1_
(4-12 tasks in build order. Each one is something an engineer finishes and checks in one sitting, builds on the ones before it, and cites the acceptance criteria it satisfies; together they cover every criterion. Coding work only: no deployment, user testing or meetings. The last task checks the whole feature end to end.)

3. Only write under ${SPEC_ROOT}. Other files are refused in this task.
4. Ask with ask_user only when a missing answer would change the requirements (who uses it, what data it keeps, a payment or login choice); otherwise decide, and list the assumptions in the Introduction.
5. Finish with a <summary> of 3-5 short lines: what the spec covers, the key decisions and assumptions, how many tasks, and that they can edit the files or run the tasks when they're happy. No file contents.]`;
}

/** Added to the system prompt: how to run a spec task when the user asks for one. */
export const SPEC_TASK_RULES = `

## Specs (${SPEC_ROOT}<name>/)
The owner may keep specs: requirements.md (user stories and numbered acceptance criteria), design.md and
tasks.md (a checklist). When asked to run a spec task ("Run task 2 of the … spec") or all remaining tasks:
- Read the spec's three files first, then the code the task touches.
- Build only that task (or each open task in order, one at a time), following the design and satisfying the
  acceptance criteria it cites. Don't start other tasks. If the design turns out to be wrong, follow the code's
  reality, update design.md in one or two lines, and say so.
- Verify it the way design.md's Testing section says, after your last change.
- Then tick it off in tasks.md with edit_file ("- [ ]" → "- [x]" on that task's line only; tick a parent when
  all its sub-tasks are done). Never tick a task whose checks failed; say what still fails instead.
- In your summary, name the task(s) done and what's next in tasks.md.`;
