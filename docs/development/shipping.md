# Checks, personal previews and releases

Source changes and installer publication are separate operations. Use short-lived branches and small PRs. Keep runtime imports and generated changes separate from product changes. A merge does not publish an installer.

## Choose the right work

| Request | Work | Installer |
| --- | --- | --- |
| PR update | Quick checks and relevant regression tests | No |
| Ordinary comment | None | No |
| Explicit Windows preview request | Native Windows build, package validation and provenance | Yes |
| Full validation request | Core/Desktop checks and native platform checks | No by default |
| Approved stable candidate | Complete release, signing and acceptance gates | Separate publication approval |

[Fast validation](fast-validation.md) names the owning tests. Quick checks are not full release acceptance. Unknown or cross-platform behavior needs explicit broader validation; do not claim it passed from a focused test.

## Preview commands

Run from the repository root. The local development session and the personal Windows installer are separate choices.

| Goal | Command |
| --- | --- |
| Iterate on UI in an isolated Electron session with renderer hot reload | `npm run preview:local` |
| Inspect the local launch plan without starting anything | `npm run preview:local -- --dry-run` |
| Check the committed source and see whether a build already exists | `npm run preview:ship -- --dry-run` |
| Request or attach to a build and return its link without downloading | `npm run preview:ship -- --no-wait` |
| Watch the exact build and obtain a verified installer | `npm run preview:ship` |
| Also request an authorized Windows upgrade with native confirmation | `npm run preview:ship -- --install` |
| Read current jobs, timings and last recorded local stage | `npm run preview:status` |
| Compare installed Preview and active server to the hosted receipt | `npm run preview:status -- --inspect` |
| Continue monitoring or resume a download, never dispatch | `npm run preview:resume` |
| Continue through an explicitly authorized upgrade | `npm run preview:resume -- --install` |

**Local iteration.** Use installed root and Desktop development dependencies. Launch from a trusted checkout. The temporary profile and agent namespace are disposable; quit the session normally to discard its data. No personal chats or credentials are copied. It is not a sandbox: code and tools still run as the OS user. Only renderer changes support hot reload; restart the development session for agent or main process changes. Exercise the installed build separately before claiming packaged acceptance.

**Before shipping.** Use Node 22, Git, `gh` authenticated to GitHub.com and Python 3.8+ on PATH as `python` for safe ZIP extraction. No global Zyra command or new token is needed. Use a trusted checkout. Finish scoped tests and any required final-head reviews first. The commands never commit, push, approve reviews or merge. The matching public branch must already point to HEAD; `--pr N` instead checks an open in-repository PR at that exact SHA and passes the PR to the helper. New shipments reject dirty work by default. `--sha <full-lowercase-HEAD>` explicitly chooses the committed snapshot **excluding** local changes. Status or non-installing resume may name a previous SHA. The source, helper and automation branch come from the relay's `scripts/ci/relay/wrangler.jsonc`.

**Recovery.** Keep `docs.local/preview/<sha>/delivery.json` with the ignored per-run and attempt evidence. It is a local record, never permission to install. Use `npm run --silent preview:status -- --offline --json` for an offline snapshot. Otherwise the hosted run is refreshed. `--json` emits an envelope with `ok`, source SHA, stage, remote identity, receipt and available results; failures report `ok: false` and an error. Exit 1 indicates an error; 2 means a requested installation or activation is still pending. A successful status lookup alone does not mean a successful build. Use `--help` for flags.

The shipper locks concurrent local requests per commit and records a unique request before dispatch. After lost acknowledgement use `preview:resume`: it matches the exact request, never an unrelated same-commit run. For an initial request without local state it searches the helper's retention window for the matching SHA. Queued runs are watched, successful runs are reused, and failed, cancelled, expired or uncertain deliveries are not retried automatically. `npm run preview:ship -- --retry` is an explicit new request after a known terminal run. Never use it to resolve an uncertain dispatch. A changed run attempt stops a pinned delivery; inspect the run and the stored receipt rather than silently switching artifacts.

Six workers fetch 4 MiB ranges, retry transient failures and reuse completed chunks for the same artifact and digest. Servers without range support use a single download. Both Actions archives must match their GitHub digests. The installer and independent provenance must agree on the exact manifest, checksums, request, source, helper revision, target and run attempt. A matching installed build needs only the small provenance check for `--install`. The upgrade path requires an existing recognized per-user Preview install, an idle verified agent, root and Desktop dependencies, and at least 3 GiB free on the installation and temporary volumes after download (more for large payloads). A verified installer and small provenance archive are retained; newly downloaded redundant installer ZIPs are discarded. On an interrupted native launch inspect the installer and installed identity before proceeding. A missing or uncertain registration blocks unattended upgrades; install the verified build manually for first setup. If Preview itself is running the delivery turn, finish that work before continuing the install from a separate terminal. Never simulate native consent. If activation is pending, use the background agent controls below and recheck `preview:status -- --inspect`.

**Helper rollout.** Deploy the reviewed `.github/workflows/windows-preview.yml` and `desktop/scripts/release/build-preview.mjs` to the trusted helper automation branch as a separate authorized change. Updating the source checkout alone does not change hosted automation. Dispatch remains manual.

Four hosted Windows jobs share the requested source's behavior suite. A fifth packages the installer. Each job checks out the exact source, installs from both lockfiles and validates its worktree. Only npm's content-addressed download cache is reused, keyed by the original lockfiles. The first shard overlaps one UI lane with headless checks. The last runs focus, latency and process probes alone after its UI checks. The helper detects older runners in the requested commit and runs their full suite once on the first job. Local runs remain serial.

Package validation, privacy, ABI checks and native fresh/repeat install probes remain mandatory. By default, upload waits for all four check jobs to succeed on the same run, attempt and helper commit. Rerun **all** jobs together. Compare queue, setup, behavior and package times on the first live run. Full parallelism needs five available Windows runners and can consume more runner minutes.

If only one Windows runner is available, a package waiting on queued checks can occupy that last slot. The helper repository operator can set the Actions variable `ZYRA_PREVIEW_SINGLE_RUNNER` to `true` before dispatch. This selects a single package job that runs the full behavior suite without a shard filter. Upload requires that check to succeed on the same runner. Leave the variable unset for parallel builds.

## Pre-install agent handoff

Native update entry points flag the bundled agent update before installation. A custom Zyra dialog lists observed blockers and offers **Stop all and update** or **Later**. Stop applies only to the selected Runtime namespace and instance. Unknown state, older connected clients or unconfirmed cleanup block installation. Later does not schedule installation when a turn ends.

Manual Windows installers notify an already capable installed app with an installation-scoped nonce, never an executable/path argument. The app shows the same dialog, persists state and acknowledges only at normal `will-quit`. Automatic Windows updates also wait for a matching post-save permission. The installer waits for the exact application image to release its lock rather than using image-name process kills. A success receipt is written after file installation and before launch. Consent flags and receipts use the product's application-data profile (`Zyra` or `Zyra Preview`), not the NSIS installation-folder name. The main window's confirmation host remains available during incomplete, loading or newer-schema setup. Trusted windows can read update status, but pre-setup preflight, Later and install controls require a fresh matching native request. Check/download, agent recovery and ordinary tools retain their setup gate; no setup completion is manufactured. First/legacy installations cannot use a dialog absent from the old app; bootstrap/migration and actual OS-upgrade acceptance must be verified separately. The one-off WinForms turn-end helper is not a production path.

If installation fails before code changes, Settings can resume the verified previous agent after confirming the installer is absent. Partially replaced or unknown code stays blocked and requires repair. These are source contracts, not evidence of an installed upgrade; run the owning gates in [fast validation](fast-validation.md).

A current native installer request runs local preflight and confirmation without waiting for online updater initialization or release-feed discovery. Request identity/expiry, explicit Stop consent, exact-runtime preparation and normal quit remain required. Automatic downloads and installation retain updater initialization. `test:update-preflight` and the requested Dev behavior gate exercise the actual manager entry points with a stalled feed and the real local preflight controller.

Updated Windows uninstallers retire the previous application with a single same-volume directory rename into NSIS's private temporary directory, then use NSIS cleanup to remove it. A refused rename retains electron-builder's per-file move and partial-failure restoration. Ordinary uninstall behavior is unchanged. This moves application binaries, not the profile or chat logs. The old and new application can temporarily coexist; ensure room for both plus the installer payload. A locked leftover file can delay temporary-folder cleanup even after a successful directory rename. The existing agent shutdown and exact-image release checks still run first.

The old installation supplies the uninstaller during an upgrade. Consequently the first upgrade from an older build still uses that build's removal algorithm; the new fast path becomes available on the following update. The hosted repeat-install test exercises the newly installed uninstaller. `node desktop/scripts/test-installer-directory-swap.mjs` compiles and runs only small, disposable native filesystem fixtures covering the fast path, refused rename, locked-file restoration and profile preservation.

## Delivery evidence and active runtime

Track five checkpoints separately. A later checkpoint is never inferred from an earlier one.

| Checkpoint | Required evidence |
| --- | --- |
| Source fixed | Exact source revision and the original regression passing |
| Build produced | Successful build identity, source SHA and artifact checksums |
| App installed | Installed app identity matches that artifact |
| Server active | Fresh namespace/instance observation and running runtime fingerprint match the installed runtime |
| Bug verified | Original behavior exercised in that installed app and active server |

Use **Settings → About → Background agent**, also reachable from the app menu's **Agent status and updates**, to compare installed and last-observed agent code. **Refresh status / Reconnect** refreshes observation. **Activate agent update** reuses verified retirement and only replaces an idle server. Active turns, background chats/processes, pending attention, in-flight requests and external tools prevent retirement. It does not cancel work. A verified Desktop connection automatically retries an update previously refused as busy on its next heartbeat, normally within 10 seconds of becoming idle. Modern activity counts must be known and clear; legacy format-1 servers without counts are polled through their existing verified retirement gate, which still refuses active work. Authentication failures, unsupported retirement and failed replacements do not loop automatically. Closing the connection cancels deferred retry. Browser and inspection clients remain read-only.

On Windows, `scripts/runtime-restart-window.ps1` provides an independent, click-only window restart helper. Supply the exact executable, PID, process-start ticks, namespace state directory/channel and Node executable. It performs read-only status checks, requests a normal window close only after a click and fresh check, and reopens the same executable only after that exact process exits. It never installs source changes, reads Desktop authority secrets, kills the app/server or switches profiles. Known activity blocks the button. Legacy servers without activity reporting require an explicit confirmation that the current turn has finished; this permits a window-only restart, not forced background-agent termination. The reopened Desktop remains responsible for verified safe agent activation.

For a machine-readable observation of an explicitly selected namespace:

```sh
npm run runtime:inspect -- --runtime-root "<installed-runtime-root>" --state-directory "<namespace-state-directory>" --channel "<channel>" --expected-runtime-revision "<64-character-runtime-fingerprint>"
```

The expected fingerprint is optional. Inspection fingerprints the selected runtime files and obtains fresh canonical identity with automatic startup/replacement disabled. It never starts, retires, attaches to or stops work. Output omits paths, tokens, session details and raw errors. Client count includes the inspector and is not an active-work count. A missing/stale/conflicting observation cannot verify activation. Fingerprint format 2 covers compiled JS/CJS engine code; an observation using the older fingerprint format remains unknown rather than being compared as if the algorithms matched.

`stages.serverActive: verified` proves runtime identity agreement at the observation time, not application installation or a behavioral fix. Other stages remain `unknown` in this report until established separately. Save exact source/build/installation/runtime/acceptance evidence in the task's ignored `docs.local/` handoff. Do not call a local-only patch installed, active or accepted.

Run `npm run test:runtime-deployment` for report and isolated transport checks; `npm run test:runtime-lifecycle` and `npm --prefix desktop run test:runtime-lifecycle` cover safe activation and user controls. These tests do not update the user's installation.

## Personal Windows preview

Run `windows-preview.yml` in the configured helper repository. Supply the public source repository and its full 40-character commit SHA. Optionally supply `source_pr` to scope cancellation to that PR and `request_id` to identify an explicit relay request in provenance; neither is required for direct dispatch. Request IDs accept letters/digits and `.`, `_`, `:`, `-`, up to 128 characters starting with a letter or digit. `target` defaults to the only supported target, `windows-x64`. The workflow checks out that commit, not the helper branch's app code. Its own workflow revision is recorded separately.

Previews are request-only. No push, PR event, ordinary comment, schedule or automatic retry creates an installer. A newer explicit request cancels an older build only for the same source repository, PR and target. Direct requests without a PR use the exact source SHA as their scope. Requests for other PRs continue independently. Only Windows x64 builds by default; no macOS, Linux or ARM installer is implied.

The helper's trusted automation branch must contain the workflow on its default branch before manual dispatch is available. Update it without rewriting history. The original repository remains the source/release home. Do not run the preview workflow in the source repository.

The requested commit must contain the preview isolation implementation. A dirty local checkout cannot be built by hosted CI; commit and push the intended source first. Do not silently apply an unrecorded patch to another commit and report it as an exact-source build.

The build derives `-dev.<workflow-run-number>` versions in the runner's four package/lock root entries. For a `0.7.0` source, run 4 produces `0.7.0-dev.4`; this does not change the source base version or promise a future stable version. Failed and cancelled workflow runs count toward that number. Reruns retain the version but have a different run attempt and artifact identity. Counters belong to the helper workflow; forks and other workflows can reuse a version string. Identify a build by source repository/SHA, helper workflow SHA, target, run ID and attempt, not version alone.

The trusted helper validates the working files, not just the Git commit pointer, before compilation and packaging and after packaging. The four package files must equal the exact derived version rewrites. Other tracked source must match committed blob contents, allowing Windows text line-ending conversion; staged edits, missing files and untracked application inputs are rejected. Generated branding must match the committed generator's output, and ignored preview builder/request metadata must match its trusted derivation.

Those metadata changes do not change the source commit. The compiled app retains its exact source SHA/repository and run ID. `preview.json` and the Actions summary additionally distinguish the original source version, derived package version, `dev` channel, source PR, target, helper workflow SHA, run number and attempt. A future stable candidate must name the approved source SHA explicitly and pass its own final-version build gates; moving branch HEAD is not the identity of an approved preview.

Token-bearing requests use the run title `Preview <source_sha> request:<request_id>`. Direct/legacy requests without a token retain `Preview <source_sha>`. The request token separates an explicit same-commit retry from a previous run; it does not change the PR/target cancellation scope.

The installer creates **Zyra Preview**, with a separate application identifier, fixed per-user installation directory, settings/history profile, Chromium session storage and runtime namespace. It does not replace stable's Explorer actions, global `zyra` command or installed-Desktop locator. It owns the separate `zyra-dev` command and updates its matching standalone payload; recognized legacy launchers retain their data namespace. It cannot use stable's automatic update feed. Install the next explicitly requested preview manually.

The public channel is **Dev**; `preview` remains the internal distribution identity for compatibility. Setup shows “Dev channel” and its package version before installation, identifies the unsigned test build, and explains the separate profile and manual updates. The existing application ID, product/executable name, one-click/per-user installer layout and Preview profile are unchanged, so existing Preview installations keep their state. All PR previews still share that profile; they are not separate installations per PR. An older preview is not guaranteed to read data migrated by a newer one; preserve a backup before testing a downgrade.

The deterministic branding generator reuses the approved mark with a black background for dev icons. Normal generation preserves stable's deep-blue artwork. Hosted preview generation uses `brand:release-assets -- --preview` to stage black icons for both packaging and the packaged app's existing runtime icon filenames, without changing main/renderer lifecycle code. Source artwork remains unchanged.

A preview can still edit projects you deliberately open and invoke tools you approve. Isolation is not a sandbox for arbitrary project changes. It starts with its own app state; it does not automatically migrate stable history or credentials. Shared external provider accounts remain external accounts.

Desktop packages omit dependency-only TypeScript declarations (`.d.ts`, `.d.mts`, `.d.cts`) from the agent's `node_modules`. Both runtime resource collection paths apply the same exclusion. Manifest-tracked agent source, executable TypeScript, JavaScript, native modules, WASM, package metadata and licenses remain installed. Fewer files reduce extraction and old-version removal work without changing the Node runtime or updater's differential-download policy. Actual install timings still require the hosted fresh/repeat probe and a PC upgrade.

The raw npm trees for Monaco, Mermaid, OOXML, Pierre diffs, React Syntax Highlighter and Recharts are omitted from `app.asar`: Vite already emits these renderer-only libraries into the UI bundles, workers and the extension's local vendor assets. They remain production dependencies for build resolution and the existing complete license inventory. Preview file collection inherits the same exclusions. Source ownership tests reject new main/preload/shared runtime imports, and packaged validation checks the actual ASAR for duplicate trees, missing compiled renderer assets and external main/preload imports before launch validation.

Dev packaging includes the compiled Desktop application, runtime resources and production dependencies. Raw Desktop source/build scripts and JavaScript/CSS source maps are omitted. Manual Dev installs use the ZIP payload through NSIS direct extraction to avoid copying every file twice. Stable keeps its existing compressed/differential package format.

On the hosted Windows runner, the job silently installs the exact generated Preview installer and validates its installed runtime and launch. For reinstall, it starts that verified app with an owned loopback debugger, drives the real idle, exact-version installation confirmation, and waits for normal app exit, actual installer success and the matching native nonce receipt. It never manufactures permission files or confirms blocked, unknown or repair states. A Preview profile sentinel must survive both operations, and a stale installed file must disappear. Timings and archive size are reported in the build log. This clean-runner check does not establish older-version migration or installation speed on a user's PC. The probe refuses local/self-hosted execution or a pre-existing installation. No stable installer is executed.

The job validates the actual packaged launch and embedded runtime before uploading:

- one personal Windows installer;
- `preview.json`, including source/run identity, installer size and SHA-256;
- `SHA256SUMS`, covering the installer and provenance record.

The Actions summary links to the artifact ZIP. GitHub login is required to download it. Extract it, verify the installer against `SHA256SUMS`, then install Preview beside stable. The artifact expires after seven days; the installed application does not expire. Record problems with the source SHA from About, target, version and build link. Retention is not a durable public download or permission for automatic rebuilds.

Personal previews may be unsigned only with explicit maintainer approval. They must say so and may trigger Windows SmartScreen. This permission does not apply to stable publication or establish DRM, live-provider, migration or upgrade acceptance.

## Relay rollout

[Helper CI relay setup](ci-relay.md) owns the GitHub App/Cloudflare configuration, request labels and live acceptance checklist. `helper-checks.yml` is the dispatch-only quick lane; `desktop-ci.yml` retains the native matrix as a separate explicit full-check request. Neither builds an installer. The source workflow trigger change takes effect only after its infrastructure PR is integrated; updating helper automation is not a source merge.

The manual preview workflow is usable before the webhook relay. The relay belongs outside the billing-blocked source account's Actions execution path. It must authenticate GitHub webhook signatures, allowlist repositories and maintainer requests, and report checks against the exact requested source commit.

An explicit preview label request may dispatch a preview. Keeping that label on a PR must not make later pushes rebuild installers. Ordinary comments do nothing. Duplicate webhook deliveries and retained mode/source-SHA requests must not dispatch repeats. Reporting retries are not permission to retry installer dispatch.

Keep App keys in Cloudflare secret bindings. Do not put them in source, logs, chat or build jobs. Candidate-code jobs have no signing secrets or original-repository write credentials. A successful helper workflow is not a check on the helper's app revision when it checked out a different source SHA.

Enable required external checks only after live reporting is verified. Do not mark billing-blocked checks as passed. The initial shipping PR does not grant permission to merge source PRs, change protection, publish stable, install software or buy services.

## Stable publication

[RELEASE.md](../../RELEASE.md) owns lockstep versioning, native packaging, signing/notarization, checksum and acceptance requirements. Stable still needs a separately approved candidate and publication. A beta-to-stable version change needs a new final-version build, not renamed beta files.

Keep one active stable candidate. If its source changes, build and validate a new candidate. Never combine files from different candidates or runs, replace a published installer, or reuse a prior unsigned exception without fresh approval.

Use published release assets for durable product distributions. Keep review screenshots and disposable preview installers out of stable release assets. Keep Actions artifact retention short; public standard-runner compute and artifact storage have different billing rules.

Desktop now ships its matching standalone terminal client. See [Desktop-managed terminal updates](terminal-dev-updates.md) for one-time migration, immutable payloads, live-terminal retention, signing and the exact-source cloud checks.
