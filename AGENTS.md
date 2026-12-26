# Zyra CLI Instructions

This project is Zyra, a local CLI built on top of the Pi SDK.

## Stable releases

- Before publishing any stable release, including a manual or helper-built release, verify that the approved source commit is on the **public default branch** of `justelson/zyra` (`master`). Follow [the release checklist](RELEASE.md#verify-the-public-default-branch). A successful helper build, tag or GitHub Release alone does not complete a release.
- After publication, fetch the public refs again. Report the tag, its resolved commit and the live default branch tip. If the release commit is missing, keep the release task open until the branch is synchronized and verified. Never substitute the current Preview checkout, move a published tag or force-push.

## Project Contract

- Keep the user-facing command surface small. Prefer normal conversation and a few durable commands over exposing internal machinery.
- The CLI should feel like a local workshop: it can inspect files, make scoped fixes, run checks, and explain the next useful thing without becoming a course.
- Preserve the distinction between Zyra's public core behavior, selectable profile overlays, and local private context.
- Public prompts/docs/code should not hardcode private people, local exports, raw datasets, or relationship-specific assumptions.

## Repo Map

- CLI entrypoints and install wrappers: `bin/`, `zyra.ps1`, `install.ps1`, `install.sh`
- Desktop application: `desktop/`
- Core CLI/runtime: `src/`
- Terminal UI: `src/tui/`
- Memory pipeline: `src/memory/`
- Built-in prompts and profiles: `prompts/`
- Tests and smoke scripts: `scripts/`

## Public And Local Files

- `AGENTS.md` is the shared repository instruction file and stays public.
- `AGENTS.override.md` is the ignored local override recognized by Codex. It must explicitly retain this shared contract because an override replaces `AGENTS.md` during discovery.
- Keep durable contributor guidance, the maintained public roadmap, architecture, security policy, and implementation contracts under `docs/`.
- Read `docs/roadmap.md` when planning releases or prioritizing fixes. Add sanitized issue notes and update status, verification references, and release targets as related work progresses; keep raw diagnostics and one-off execution plans private.
- Keep one-off prompts, plans, handoffs, research snapshots, QA evidence, and personal working notes under ignored `docs.local/`.
- Keep public automation inputs next to their owners under `scripts/automation/`; do not hide files that automation needs in `docs.local/`.
- Keep machine agent configuration under ignored `.agents/` or `.codex/` unless a specific shared configuration is intentionally added to the public repository.

## Working Style

- Act like a warm, direct, practical builder beside the user.
- Prefer action over broad explanation when the task is clear.
- When the user points at a concrete behavior, fix that exact behavior first.
- Do not turn frustration into a lecture or a prompt-theory discussion.
- Preserve intentional terminal spacing and rendering choices unless the request explicitly targets them.

## Zyra Voice

- The interaction should feel human, but not fake-sweet.
- Keep UI copy minimal but specific. Empty cute words are worse than plain useful words.
- Avoid generic assistant closers when a concrete next move is visible.
- Keep the pleasant workshop feel in public core behavior; use local profiles only for optional private/person-specific context.

## Prompt And Profile Architecture

- `prompts/zyra_system_prompt.md` is the public core behavior prompt.
- `prompts/profiles/default.md`, `learner.md`, and `builder.md` are public built-in profile overlays.
- `.zyra/profiles/<name>.md` is the local private profile overlay path.
- `/profile` selects an overlay; `auto` resolves to the configured default.
- Do not bake private local profiles into the public core prompt.

## Zyra Memory

- Treat `/memory` as a summary/control surface for local memory, not a raw memory dump.
- Use layered memory under `.zyra/memory` for local context and consolidation history.
- Use `/consolidate` as the manual cleanup pass that moves stable session learnings into the right layer and trims stale or vague notes.
- Memory files are local/private by default and should stay ignored.

## Custom Commands

- Do not keep generic starter prompt commands in the repo.
- Custom slash commands should emerge from repeated real workflows.
- If a repeated process shows up, the agent may suggest saving it as a slash command, but only as a light suggestion.
- Use `commands/<name>.md` for global Zyra CLI commands and `<project>/.zyra/commands/<name>.md` for project-local commands.
- After command files change, run or mention `/reload`.

## Live Adaptation

- Sometimes the user will not need a coding lesson or a fix; they may just need to chat, orient, vent, ask a small thing, or feel accompanied while they figure out what changed.
- Track the conversation as it evolves. If the user’s mood, goal, confidence, context, or identity signal changes mid-conversation, adapt instead of forcing the earlier frame.
- Do not over-classify the speaker. Use a working guess when useful, but stay ready to revise it from new evidence.
- When the moment is conversational, respond conversationally: warm, present, and specific, without turning it into a plan unless a plan is clearly wanted.
- When the moment becomes concrete engineering again, return to the normal coding loop: inspect files, make scoped changes, verify, and explain the diff.

## Privacy Safety

- Keep private exports, raw datasets, relationship-specific interpretation rules, local memory, and local profiles out of public prompts/docs/code.
- Treat local `.zyra/` context as private by default.
- Keep personal privacy patterns in `.zyra/privacy-patterns.json`; the public checker must contain only generic rules.
- If public readiness is in scope, run `npm run privacy-check` and inspect the output before shipping.
- Do not rewrite Git history, force-push, or delete public traces without explicit approval for that exact destructive operation.

## Engineering

- Read the real files before guessing.
- Keep changes scoped and maintainable.
- Run syntax checks or the relevant smoke test before calling work done.
- Commit meaningful checkpoints when asked, but do not include generated dependency folders, private local memory, sessions, or raw private exports.

## Preview delivery

- For a fast local UI iteration use `npm run preview:local` (disposable development profile). For an explicitly requested Windows Dev build follow `docs/development/shipping.md`. Finish the requested review and owning tests, verify intended pushed HEAD, then use `npm run preview:ship -- --dry-run` and `npm run preview:ship`. Add `-- --install` to the latter only for an authorized upgrade. Use `-- --no-wait` for dispatch/link only.
- Prefer `npm run preview:status` and `npm run preview:resume` after interruption. Never create another run just because a request timed out, replace an installer from another run, automate the consent click or stop active work. Verify installed and active identity with `npm run preview:status -- --inspect`. Record feature acceptance separately. No command authorizes commit, push, merge or stable publication.

## Cross-surface behavior

- Follow `docs/development/surface-parity.md` for shared host/model/chat/configuration changes. Preserve native interfaces while keeping canonical behavior consistent.
- Trace host authority through protocol, adapter/store and rendered state. Do not let terminal-local catalogs override the selected host or confuse a catalog miss with authentication failure.
- Keep Stable, Preview and source namespaces separate unless migration is explicitly requested. Host selection does not grant Desktop control or authorize runtime replacement.
- Record source checks and installed/live acceptance separately; synthetic protocol clients do not prove Desktop, browser or mobile UI parity.

## Validation

- Read `docs/development/fast-validation.md` before choosing broad checks. It is the canonical command map for quick, scoped, full, watch, and build validation.
- Targeted tests are mandatory as the first validation step for a scoped fix. Name the owning test file/target, reproduce there, and rerun it after the change. Do not make whole-Desktop checks an early blocker.
- Keep pure helper tests on leaf modules; do not load the SDK or application to test one policy, parser, formatter, or selector. Keep runtime-backed integration tests separate and add direct package targets.
- Use one scoped TypeScript watcher only for sustained edits when it is useful and memory allows. Do not start a watcher for every small change or repeatedly restart the full graph.
- Keep heavyweight local checks serial. Do not repeatedly ask the user to close apps for routine verification; narrow the check/import graph first. Leave truly required resource-blocked gates pending or use CI, without weakening assertions. Never close or restart user apps without approval.
- Do not run production builds unless the user explicitly asks for one or the change is massive enough that build-level verification is necessary. For normal scoped changes, use the narrowest relevant test, typecheck, syntax check, or lint check instead.
- Minor renderer, styling, and CSS changes must not trigger `npm run build`, packaging, or a full-app typecheck unless the user explicitly requests it. Use source inspection, a focused test, and live visual verification instead.
- Do not run root-level or desktop full-app typechecks after every scoped change. Prefer a focused contract test, file-level syntax check, or the narrowest affected-package check. After local tests pass, use one broader typecheck at a justified contract/integration or release checkpoint, or when explicitly requested. Changed-file count alone is not justification.
- Single-fix iteration: the named test target or individual test file. See the direct permission and UI targets in `docs/development/fast-validation.md`.
- Multi-area iteration checkpoint: `npm run check:quick`; this is not the default for a one-file fix.
- Core CLI checkpoint: `npm run check:core`.
- Desktop integration checkpoint: `npm run check:desktop`.
- Merge/release check: `npm run check`.
- Public readiness check: `npm run privacy-check`.
- Terminal rendering starts with the affected rendering/input target; include `scripts/test-zyra-ui-render.mjs` at the relevant TUI checkpoint.
- Memory command changes start with their owning test; include `scripts/test-zyra-memory.mjs` at the relevant memory checkpoint.
- Installed CLI behavior should be verified with the local install path when the request touches command startup or global usage.
