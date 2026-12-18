# Shared behavior across surfaces

Desktop, terminal, browser and mobile are clients of a canonical host. Native
interfaces may differ; model authority, chat identity, effective configuration,
permissions, history and ongoing-work ownership must agree for the same host/chat.

## Terminal host selection

`zyra --host preview`, `zyra --host stable`, and `zyra --host source` explicitly
attach to the existing Desktop-channel host in the corresponding `Zyra Preview`,
`Zyra`, or `Zyra-dev[-suffix]` profile. Profiles use the platform application-data
location; source suffix sanitization matches the development launcher.

Explicit selection is **attach-only**: it neither starts a source server inside an
installed profile nor replaces a running host based on a different checkout's
revision. Protocol/method compatibility and namespace authentication still apply.
Start the intended host separately if it is unavailable. No flag retains the
existing launcher/default environment and activation policy. An explicit host
selects client mode even if embedded-runtime mode was inherited.

Host options are processed before application imports. Values belonging to other
options and everything after `--` are preserved. Invalid/duplicate host choices
fail before server startup. `--version` remains metadata-only.

`/session` reports state directory, channel, namespace, connection and host revision.
These are diagnostics, not evidence of a connected Desktop control owner. Choosing
a profile never migrates histories/accounts or confers Desktop/browser/computer
control. Existing permission grants and owner requirements remain in force.

## Model authority

- Attach returns cached `availableModels` and selected `modelInfo` from the host.
  Cold attachment must not wait for remote discovery or probe provider models.
- The terminal registry projects host metadata. Local auth remains available for
  explicit authentication operations but does not decide the host's model list.
- `/models` shows a selectable-by-command list; `/models refresh` requests
  `runtime.models` with `forceRefresh: true, skipAvailability: true`.
- Selecting a missing model performs one forced host refresh before reporting a
  host-catalog miss. Do not diagnose authentication from absence alone.
- Explicit `/models ping` or `/models check` preserves host-side availability
  checking (`skipAvailability: false`); these may contact providers. Ordinary list,
  refresh and lookup do not run per-model inference probes.
- Successful refresh replaces the full list, including removals and empty lists.
  Failed/malformed responses retain the last authoritative catalog and report an
  error. Concurrent refreshes coalesce; different check modes serialize.
- Older hosts may omit attach metadata. The list stays unknown/empty until explicit
  discovery. Unknown context/capabilities stay unknown; another model's metadata
  must never be substituted. Display the host-reported effective thinking level.

## Canonical configuration

The bridge owns durable `zyra.chat-config.v1` records and publishes
`session_config`. Model metadata travels with selection events. The terminal
consumes model, effort, permission mode, profile, web settings and
`codexServiceTier` without echoing them back. Changes write only changed fields;
late failed writes cannot roll back newer canonical or local choices.

The terminal speed menu offers Normal and host-advertised Fast and Ultra Fast.
For OpenCode these are discovered model routes. Codex uses `default`,
`priority` and `ultrafast`. Older `flex` and `auto` values remain readable.
Desktop owns the prediction opt-in. New chat defaults are scoped to the
selected Desktop profile. Observing a visible, unfocused chat delivers
accepted prompts without reporting a read. Service tier is normalized
by `src/codex-service-tier-preference.mjs`. It persists through fresh bridge
processes. Protocol-level tier propagation does not establish Desktop/browser/
Android composer display parity; those adapters and their UX require separate
acceptance. Do not conflate current Chat state with remembered new-Chat defaults.

## Verification and release gates

Start with `npm run test:terminal-host`, `npm run test:tui-model-catalog`, or
`npm run test:terminal-model-parity` for the affected boundary.
`npm run test:terminal-parity` combines them with canonical configuration and real
bridge persistence checks. Integration fixtures use isolated homes/credentials,
local IPC and blocked external networking. Synthetic clients exercise Desktop,
TUI and mobile protocol subscriptions; they are not the installed applications.
Use `scripts/test-zyra-ui-render.mjs` at the terminal rendering checkpoint and
`scripts/test-bridge-startup-catalog.mjs` for the no-network cold-start contract.

For changes spanning surfaces, record these gates explicitly:

| Gate | Required evidence |
| --- | --- |
| Host identity | Same intended namespace, channel and canonical chat; no silent migration |
| Model discovery | Add/remove/empty/failure, manual refresh, missing-model retry, accurate metadata |
| Shared configuration | Source → bridge persistence/event → adapter/store → rendered control |
| History/context | Resume/reconnect, canonical messages, unknown context handling |
| Work/permissions | Same turn ownership, approvals, stop/recovery and detached work |
| Desktop-backed capabilities | Real connected owner, target grants, unavailable-owner failure |
| Installed acceptance | Matching installed build/runtime, original workflow and real rendered surfaces |

Passing source tests does not prove installed acceptance, real provider
availability, browser/computer owner access, or visual parity. Installation,
activation and publishing are separate authorized stages. Keep private runtime
paths, screenshots and one-off evidence under ignored `docs.local/`.
