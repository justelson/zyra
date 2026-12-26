/**
 * Zyra validation runner.
 *
 * Modes are intentionally stable so humans and agents can choose the smallest
 * useful gate instead of repeatedly paying for every suite:
 *   node scripts/check.mjs quick    syntax + fast deterministic core tests
 *   node scripts/check.mjs core     syntax + every core CLI test
 *   node scripts/check.mjs desktop  heavyweight desktop integration suites
 *   node scripts/check.mjs full     core + desktop + doctor (default)
 *
 * Syntax checks share a parser process. Core tests use bounded concurrency. Desktop
 * suites remain serial because they can share Electron, browser, and process
 * resources. Set ZYRA_CHECK_CONCURRENCY=1 when diagnosing an order-sensitive
 * failure; do not raise it casually on memory-constrained machines.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const syntaxTargets = [
  'scripts/benchmark-chat-latency.mjs',
  'scripts/response-latency/metrics.mjs',
  'scripts/response-latency/project.mjs',
  'scripts/response-latency/observe-provider.mjs',
  'scripts/response-latency/provider-baseline.mjs',
  'scripts/test-chat-latency-metrics.mjs',
  'scripts/test-chat-latency-observer.mjs',
  'scripts/test-chat-latency-gate.mjs',
  'scripts/test-chat-latency-provider.mjs',
  'src/app-control-tool.mjs',
  'src/app-area-operations.mjs',
  'src/agent-server/app-operations.mjs',
  'src/agent-server/chat-fork.mjs',
  'scripts/test-app-operations.mjs',
  'scripts/test-chat-fork.mjs',
  'src/chat-title-tool.mjs',
  'scripts/test-chat-title-tool.mjs',
  'scripts/test-chat-title-runtime.mjs',
  "scripts/runtime-deployment.mjs",
  "scripts/runtime-restart-status.mjs",
  "scripts/test-runtime-restart-status.mjs",
  "scripts/test-runtime-auto-activation.mjs",
  "scripts/test-runtime-deployment.mjs",
  "scripts/test-runtime-lifecycle.mjs",
  "scripts/test-agent-update-maintenance.mjs",
  "scripts/test-agent-update-worker.mjs",
  "scripts/test-agent-update-install.mjs",
  "src/agent-server/runtime-revision.mjs",
  "scripts/ci/relay/worker.mjs",
  "scripts/test-ci-relay.mjs",
  "src/openai-model-catalog.mjs",
  "src/reasoning-choices.mjs",
  "src/provider-default-reasoning.mjs",
  "src/session-reasoning-options.mjs",
  "scripts/test-reasoning-startup-recovery.mjs",
  "scripts/test-reasoning-startup-bridge.mjs",
  "scripts/test-openai-model-catalog.mjs",
  "scripts/test-openai-model-runtime.mjs",
  "scripts/test-zyra-task-ownership-prompt.mjs",
  "src/agents/delegation-policy.mjs",
  "src/agents/delegation-preferences.mjs",
  "src/agents/delegation-model-options.mjs",
  "scripts/test-delegation-preferences.mjs",
  "scripts/test-delegation-tools.mjs",
  "src/agent-server/approval-responses.mjs",
  "src/agent-server/replay-window.mjs",
  "src/agent-server/history-bodies.mjs",
  "src/agent-server/history-turn-anchor.mjs",
  "src/agent-server/chat-index-checkpoint.mjs",
  "src/agent-server/side-chat.mjs",
  "src/agent-server/history-media.mjs",
  "scripts/test-agent-server-replay-budget.mjs",
  "desktop/scripts/test-runtime-source-imports.mjs",
  "src/permission-paths.mjs",
  "scripts/test-zyra-permission-paths.mjs",
  "scripts/test-zyra-update-isolation.mjs",
  "src/agent-server/plugin-authority.mjs",
  "src/agent-server/protocol.mjs",
  "src/agent-server/connection-status.mjs",
  "src/agent-server/status-presentation.mjs",
  "scripts/test-agent-server-connection-status.mjs",
  "src/agent-server/server.mjs",
  "src/plugins/revoke-runtime.mjs",
  "scripts/test-zyra-plugin-availability.mjs",
  "scripts/test-zyra-plugin-revocation-runtime.mjs",
  "scripts/test-zyra-plugin-revocation-bridge.mjs",
  "scripts/test-zyra-filesystem-scope-runtime.mjs",
  "bin/zyra.mjs",
  "bin/zyra-dev.mjs",
  "src/development-launcher.mjs",
  "scripts/install-dev-command.mjs",
  "scripts/test-dev-command.mjs",
  "src/version.mjs",
  "src/analytics/contracts.mjs",
  "src/analytics/client.mjs",
  "src/analytics/cli.mjs",
  "src/agent-surface.mjs",
  "src/assistant-action-batch-tool.mjs",
  "src/model-availability.mjs",
  "src/model-order.mjs",
  "scripts/test-model-order.mjs",
  "src/chatgpt-account.mjs",
  "src/chatgpt-preconnect.mjs",
  "src/zyra-runtime.mjs",
  "src/chatgpt-realtime-contract.mjs",
  "src/web-search-tool.mjs",
  "src/web-tools-picker.mjs",
  "src/permission-mode.mjs",
  "src/plugins/plugin-contract.mjs",
  "src/plugins/plugin-download.mjs",
  "src/plugins/plugin-package.mjs",
  "src/plugins/plugin-registry.mjs",
  "src/plugins/plugin-state.mjs",
  "src/zyra-permission-gate.mjs",
  "src/permission-command-policy.mjs",
  "src/zyra-permission-reviewer.mjs",
  "src/interrupt-mode-picker.mjs",
  "src/codex-usage-windows.mjs",
  "src/codex-reset-format.mjs",
  "src/codex-reset-picker.mjs",
  "src/onboarding.mjs",
  "src/prompt-images.mjs",
  "scripts/test-prompt-images.mjs",
  "src/clipboard-image.mjs",
  "src/terminal-speeds.mjs",
  "src/slash-commands.mjs",
  "src/slash-command-handlers.mjs",
  "src/slash-suggestions.mjs",
  "src/status-line.mjs",
  "src/terminal-title.mjs",
  "src/zyra-ui.mjs",
  "src/zyra-ui-bridge.mjs",
  "src/standalone-entry.mjs",
  "src/agent-server/main.mjs",
  "src/agent-server/client.mjs",
  "src/agent-server/update-maintenance.mjs",
  "src/agent-server/install-guard.mjs",
  "src/agent-server/bridge-worker.mjs",
  "src/agent-server/tui-predictions.mjs",
  "src/agent-server/tui-runtime.mjs",
  "src/file-change-lifecycle.mjs",
  "src/write-diff-tool.mjs",
  "src/terminal-input.mjs",
  "src/zyra-next-turn-checkpoint.mjs",
  "src/zyra-sdk.mjs",
  "src/zyra-prompt-resources.mjs",
  "src/zyra.mjs",
  "src/zyra-app.mjs",
  "src/zyra-memory.mjs",
  "src/memory/zyra-memory-state.mjs",
  "src/memory/zyra-memory-store.mjs",
  "src/memory/zyra-memory-bootstrap.mjs",
  "src/memory/zyra-memory-modes.mjs",
  "src/memory/zyra-memory-inputs.mjs",
  "src/memory/zyra-memory-read.mjs",
  "src/memory/zyra-memory-phase2.mjs",
  "src/memory/zyra-memory-sessions.mjs",
  "src/memory/zyra-memory-stage1.mjs",
  "src/memory/zyra-memory-stage1-outputs.mjs",
  "src/memory/zyra-memory-worker-io.mjs",
  "src/memory/zyra-memory-worker-prompts.mjs",
  "src/memory/zyra-memory-workspace.mjs",
  "src/memory/zyra-memory-prompts.mjs",
  "src/memory/zyra-memory-runner.mjs",
  "src/memory/zyra-memory-model-preferences.mjs",
  "src/memory/zyra-memory-controller.mjs",
  "src/workflows/sandbox-host.mjs",
  "src/tui/zyra-tui.mjs",
  "src/tui/component-host.mjs",
  "src/tui/render-utils.mjs",
  "src/tui/editor-input-layout.mjs",
  "src/tui/components/editor.mjs",
  "src/tui/components/message-components.mjs",
  "src/tui/components/static-panels.mjs",
  "scripts/check.mjs",
  "scripts/check-module-syntax.mjs",
  "scripts/test-check-module-syntax.mjs",
  "scripts/build-release.mjs",
  "scripts/build-tui-release.mjs",
  "scripts/sign-standalone-tui.mjs",
  "scripts/tui-release-contract.mjs",
  "scripts/generate-third-party-licenses.mjs",
  "scripts/seed-development-chat-fixtures.mjs",
  "scripts/test-legal-release-contract.mjs",
  "scripts/test-standalone-tui-binary.mjs",
  "scripts/test-standalone-tui-signing-contract.mjs",
  "scripts/test-zyra-auth.mjs",
  "scripts/test-zyra-cli-permissions.mjs",
  "scripts/test-zyra-permission-gate.mjs",
  "scripts/test-agent-permission-replay.mjs",
  "scripts/test-zyra-permission-reviewer.mjs",
  "scripts/test-zyra-memory.mjs",
  "scripts/test-runtime-ls.mjs",
  "scripts/test-prompt-memory.mjs",
  "scripts/test-codex-preconnect.mjs",
  "scripts/test-agent-first-text.mjs",
  "scripts/fixtures/first-text-transport.mjs",
  "scripts/fixtures/synthetic-chats.mjs",
  "scripts/test-side-chat-settings.mjs",
  "scripts/test-side-chats.mjs",
  "scripts/test-chat-loading.mjs",
  "scripts/test-idle-memory-scheduler.mjs",
  "scripts/test-model-provider-connections.mjs",
  "scripts/test-zyra-auth-store.mjs",
  "scripts/test-credential-refresh-race.mjs",
  "scripts/test-codex-model-switch-auth.mjs",
  "scripts/test-chatgpt-network-isolation.mjs",
  "scripts/test-openai-codex-login.mjs",
  "scripts/test-auth-callback-page.mjs",
  "scripts/test-zyra-session-file.mjs",
  "scripts/test-zyra-session-manager.mjs",
  "scripts/test-zyra-shell-operations.mjs",
  "scripts/test-zyra-tool-definition.mjs",
  "scripts/test-provider-transactions.mjs",
  "src/opencode-harness.mjs",
  "scripts/test-opencode-harness.mjs",
  "scripts/test-harness-v2.mjs",
  "scripts/test-model-reasoning-options.mjs",
  "scripts/test-agent-role-models.mjs",
  "scripts/test-server-memory-queue.mjs",
  "scripts/test-runtime-activation.mjs",
  "scripts/test-runtime-revision-coalescing.mjs",
  "scripts/test-zyra-codex-mode.mjs",
  "scripts/test-zyra-codex-resets.mjs",
  "scripts/test-zyra-codex-usage-windows.mjs",
  "scripts/test-zyra-managed-bash.mjs",
  "scripts/test-zyra-model-availability.mjs",
  "scripts/test-chatgpt-realtime-call.mjs",
  "scripts/test-codex-realtime-contract-sync.mjs",
  "scripts/sync-codex-realtime-contract.mjs",
  "scripts/test-provider-runtime-migration.mjs",
  "scripts/test-pi-runtime-auth-sync.mjs",
  "scripts/test-zyra-prompt-errors.mjs",
  "scripts/test-zyra-post-turn-compaction.mjs",
  "scripts/test-zyra-prompt-resources.mjs",
  "scripts/test-zyra-plugin-system.mjs",
  "scripts/test-zyra-plugin-runtime.mjs",
  "scripts/test-zyra-plugin-download.mjs",
  "scripts/update-plugin-directory.mjs",
  "scripts/update-plugin-logos.mjs",
  "scripts/test-zyra-plugin-logos.mjs",
  "scripts/test-zyra-write-diff.mjs",
  "scripts/test-zyra-version.mjs",
  "scripts/test-product-analytics.mjs",
  "scripts/benchmark-product-analytics.mjs",
  "scripts/privacy-check.mjs",
];

const coreTests = [
  "scripts/test-check-module-syntax.mjs",
  "scripts/test-reasoning-startup-recovery.mjs",
  "scripts/test-reasoning-startup-bridge.mjs",
  'scripts/test-chat-latency-metrics.mjs',
  'scripts/test-chat-latency-observer.mjs',
  'scripts/test-chat-latency-gate.mjs',
  'scripts/test-chat-latency-provider.mjs',
  "scripts/test-runtime-schema-paths.mjs",
  "scripts/test-runtime-ls.mjs",
  "scripts/test-chat-settlement.mjs",
  "scripts/test-chatgpt-account-aliases.mjs",
  'scripts/test-app-operations.mjs',
  'scripts/test-chat-fork.mjs',
  'scripts/test-chat-title-tool.mjs',
  'scripts/test-chat-title-runtime.mjs',
  "scripts/test-runtime-lifecycle.mjs",
  "scripts/test-runtime-auto-activation.mjs",
  "scripts/test-runtime-restart-status.mjs",
  "scripts/test-agent-update-maintenance.mjs",
  "scripts/test-agent-update-worker.mjs",
  "scripts/test-agent-update-install.mjs",
  "scripts/test-runtime-deployment.mjs",
  "scripts/test-ci-relay.mjs",
  "scripts/test-agent-conversation-kind.mjs",
  "scripts/test-agent-conversations.mjs",
  "scripts/test-agent-conversation-owner.mjs",
  "scripts/test-managed-bash.mjs",
  "scripts/test-chat-catalog-file-locks.mjs",
 "scripts/test-agent-bridge-pipe-errors.mjs",
 "scripts/test-dev-command.mjs",
 "scripts/test-zyra-runtime-ownership.mjs",
 "scripts/test-owned-runtime-session.mjs",
 "scripts/test-owned-runtime-clipboard.mjs",
 "scripts/test-owned-codex-transport.mjs",
  "scripts/test-codex-preconnect.mjs",
  "scripts/test-agent-first-text.mjs",
  "scripts/test-side-chat-settings.mjs",
  "scripts/test-side-chats.mjs",
  "scripts/test-chat-loading.mjs",
  "scripts/test-prompt-memory.mjs",
  "scripts/test-openai-model-catalog.mjs",
  "scripts/test-openai-model-runtime.mjs",
  "scripts/test-agent-server-connection-status.mjs",
  "scripts/test-zyra-task-ownership-prompt.mjs",
  "scripts/test-delegation-preferences.mjs",
  "scripts/test-delegation-tools.mjs",
  "scripts/test-message-attachments.mjs",
  "scripts/test-agent-server-approval-responses.mjs",
  "scripts/test-agent-server-mobile-sync.mjs",
  "scripts/test-control-bridge-deadline.mjs",
  "scripts/test-computer-tool-errors.mjs",
  "scripts/test-zyra-computer-control-tool.mjs",
  "desktop/scripts/test-runtime-source-imports.mjs",
  "scripts/test-permission-command-policy.mjs",
  "scripts/test-permission-approval-lifecycle.mjs",
  "scripts/test-computer-window-feedback.mjs",
  "scripts/test-zyra-permission-paths.mjs",
  "scripts/test-zyra-update-isolation.mjs",
  "scripts/test-zyra-plugin-availability.mjs",
  "scripts/test-zyra-plugin-revocation-runtime.mjs",
  "scripts/test-zyra-plugin-revocation-bridge.mjs",
  "scripts/test-zyra-agent-server.mjs",
  "scripts/test-zyra-agent-server-bridge.mjs",
  "scripts/test-agent-server-cold-start.mjs",
  "scripts/test-session-engine-imports.mjs",
  "scripts/test-provider-refresh-batching.mjs",
  "scripts/test-zyra-streaming-usage.mjs",
  "scripts/test-zyra-slash-suggestions.mjs",
  "scripts/test-standalone-install-metadata.mjs",
  "scripts/test-windows-tui-integration.mjs",
  "scripts/test-zyra-filesystem-scope-runtime.mjs",
  "scripts/test-model-order.mjs",
  "scripts/privacy-check.mjs",
  "scripts/test-product-analytics.mjs",
  "scripts/test-agent-surface-contract.mjs",
  "scripts/test-request-user-input.mjs",
  "scripts/test-legal-release-contract.mjs",
  "scripts/test-standalone-tui-signing-contract.mjs",
  "scripts/test-zyra-auth.mjs",
  "scripts/test-zyra-cli-permissions.mjs",
  "scripts/test-zyra-permission-gate.mjs",
  "scripts/test-agent-permission-replay.mjs",
  "scripts/test-zyra-permission-reviewer.mjs",
  "scripts/test-zyra-memory.mjs",
  "scripts/test-idle-memory-scheduler.mjs",
  "scripts/test-model-provider-connections.mjs",
  "scripts/test-zyra-auth-store.mjs",
  "scripts/test-credential-refresh-race.mjs",
  "scripts/test-codex-model-switch-auth.mjs",
  "scripts/test-chatgpt-network-isolation.mjs",
  "scripts/test-openai-codex-login.mjs",
  "scripts/test-zyra-session-file.mjs",
  "scripts/test-auth-callback-page.mjs",
  "scripts/test-zyra-session-manager.mjs",
  "scripts/test-zyra-shell-operations.mjs",
  "scripts/test-zyra-tool-definition.mjs",
  "scripts/test-provider-transactions.mjs",
  "scripts/test-opencode-harness.mjs",
  "scripts/test-harness-v2.mjs",
  "scripts/test-model-reasoning-options.mjs",
  "scripts/test-agent-role-models.mjs",
  "scripts/test-server-memory-queue.mjs",
  "scripts/test-runtime-activation.mjs",
  "scripts/test-runtime-revision-coalescing.mjs",
  "scripts/test-zyra-codex-mode.mjs",
  "scripts/test-zyra-codex-resets.mjs",
  "scripts/test-zyra-codex-usage-windows.mjs",
  "scripts/test-zyra-managed-bash.mjs",
  "scripts/test-zyra-model-availability.mjs",
  "scripts/test-chatgpt-realtime-call.mjs",
  "scripts/test-codex-realtime-contract-sync.mjs",
  "scripts/test-provider-runtime-migration.mjs",
  "scripts/test-pi-runtime-auth-sync.mjs",
  "scripts/test-zyra-prompt-errors.mjs",
  "scripts/test-zyra-post-turn-compaction.mjs",
  "scripts/test-zyra-prompt-resources.mjs",
  "scripts/test-zyra-plugin-system.mjs",
  "scripts/test-zyra-plugin-runtime.mjs",
  "scripts/test-zyra-plugin-download.mjs",
  "scripts/test-zyra-plugin-logos.mjs",
  "scripts/test-zyra-version.mjs",
  "scripts/test-zyra-ui-render.mjs",
  "scripts/test-visualization-blocks.mjs",
  "scripts/test-visualization-resources.mjs",
  "scripts/test-visualization-terminal.mjs",
  "scripts/test-visualization-skill.mjs",
  "scripts/test-zyra-subagents.mjs",
  "scripts/test-delegated-tasks.mjs",
  "scripts/test-agent-parent-tools.mjs",
  "scripts/test-thread-collaboration.mjs",
  "scripts/test-zyra-workflows.mjs",
  "scripts/test-zyra-fleet-ui.mjs",
];

// Quick mode stays deterministic and side-effect-light. Larger state, UI, and
// orchestration suites remain in core/full so quick is useful during iteration.
const quickCoreTests = [
  "scripts/test-turn-awareness.mjs",
  "scripts/test-media-read.mjs",
  "scripts/test-reasoning-startup-recovery.mjs",
  "scripts/test-reasoning-startup-bridge.mjs",
  "scripts/test-ci-relay.mjs",
  "scripts/test-zyra-task-ownership-prompt.mjs",
  "scripts/test-control-bridge-deadline.mjs",
  "scripts/test-permission-command-policy.mjs",
  "scripts/test-permission-approval-lifecycle.mjs",
  "scripts/test-computer-window-feedback.mjs",
  "scripts/test-zyra-permission-paths.mjs",
  "scripts/test-zyra-update-isolation.mjs",
  "scripts/test-zyra-filesystem-scope-runtime.mjs",
  "scripts/test-model-order.mjs",
  "scripts/privacy-check.mjs",
  "scripts/test-product-analytics.mjs",
  "scripts/test-agent-surface-contract.mjs",
  "scripts/test-request-user-input.mjs",
  "scripts/test-zyra-cli-permissions.mjs",
  "scripts/test-zyra-permission-gate.mjs",
  "scripts/test-zyra-permission-reviewer.mjs",
  "scripts/test-legal-release-contract.mjs",
  "scripts/test-zyra-model-availability.mjs",
  "scripts/test-opencode-harness.mjs",
  "scripts/test-harness-v2.mjs",
  "scripts/test-model-reasoning-options.mjs",
  "scripts/test-chatgpt-realtime-call.mjs",
  "scripts/test-codex-realtime-contract-sync.mjs",
  "scripts/test-provider-runtime-migration.mjs",
  "scripts/test-pi-runtime-auth-sync.mjs",
  "scripts/test-zyra-prompt-errors.mjs",
  "scripts/test-zyra-post-turn-compaction.mjs",
  "scripts/test-zyra-prompt-resources.mjs",
  "scripts/test-zyra-version.mjs",
  "scripts/test-zyra-fleet-ui.mjs",
];

const serialCoreTests = new Set([
  "scripts/test-agent-permission-replay.mjs",
  "scripts/test-agent-first-text.mjs",
  "scripts/test-side-chats.mjs",
  "scripts/test-agent-conversation-owner.mjs",
  "scripts/test-computer-tool-errors.mjs",
  "scripts/test-zyra-computer-control-tool.mjs",
  "scripts/test-zyra-plugin-revocation-bridge.mjs",
  "scripts/test-zyra-agent-server.mjs",
  "scripts/test-zyra-agent-server-bridge.mjs",
  "scripts/test-zyra-streaming-usage.mjs",
  "scripts/test-zyra-slash-suggestions.mjs",
  "scripts/test-windows-tui-integration.mjs",
  "scripts/test-zyra-memory.mjs",
  "scripts/test-zyra-codex-mode.mjs",
  "scripts/test-zyra-managed-bash.mjs",
  "scripts/test-zyra-shell-operations.mjs",
  "scripts/test-zyra-plugin-runtime.mjs",
]);

const desktopTasks = [
  { label: "desktop:test:developer-workflow", bunArgs: ["run", "--cwd", "desktop", "test:developer-workflow"] },
  { label: "desktop:test:usage", bunArgs: ["run", "--cwd", "desktop", "test:usage"] },
  { label: "desktop:test:skill-context-presentation", bunArgs: ["run", "--cwd", "desktop", "test:skill-context-presentation"] },
  { label: "desktop:test:browser-new-tab-layout", bunArgs: ["run", "--cwd", "desktop", "test:browser-new-tab-layout"] },
  { label: "desktop:test:startup-imports", bunArgs: ["run", "--cwd", "desktop", "test:startup-imports"] },
  { label: "desktop:test:plugin-app-view", bunArgs: ["run", "--cwd", "desktop", "test:plugin-app-view"] },
  { label: "desktop:test:performance-contracts", bunArgs: ["run", "--cwd", "desktop", "test:performance-contracts"] },
  { label: "desktop:test:main-esm-startup", bunArgs: ["run", "--cwd", "desktop", "test:main-esm-startup"] },
  { label: "desktop:test:renderer-bootstrap", bunArgs: ["run", "--cwd", "desktop", "test:renderer-bootstrap"] },
  { label: "desktop:test:response-timing", bunArgs: ["run", "--cwd", "desktop", "test:response-timing"] },
  { label: "desktop:test:assistant-history-recovery", bunArgs: ["run", "--cwd", "desktop", "test:assistant-history-recovery"] },
  { label: "desktop:test:chat-presentation-stability", bunArgs: ["run", "--cwd", "desktop", "test:chat-presentation-stability"] },
  { label: "desktop:test:assistant-stop-flow", bunArgs: ["run", "--cwd", "desktop", "test:assistant-stop-flow"] },
  { label: "desktop:test:browser-extension-startup", bunArgs: ["run", "--cwd", "desktop", "test:browser-extension-startup"] },
  { label: "desktop:test:visualizations", bunArgs: ["run", "--cwd", "desktop", "test:visualizations"] },
  { label: "desktop:test:visualization-resources", bunArgs: ["run", "--cwd", "desktop", "test:visualization-resources"] },
  { label: "desktop:test:browser-surface-parity", bunArgs: ["run", "--cwd", "desktop", "test:browser-surface-parity"] },
  { label: "desktop:test:visualization-scroll", bunArgs: ["run", "--cwd", "desktop", "test:visualization-scroll"] },
  { label: "desktop:test:agent-control", bunArgs: ["run", "--cwd", "desktop", "test:agent-control"] },
  { label: "desktop:test:update-controls", bunArgs: ["run", "--cwd", "desktop", "test:update-controls"] },
  { label: "desktop:test:assistant-project-creation", bunArgs: ["run", "--cwd", "desktop", "test:assistant-project-creation"] },
  { label: "desktop:test:assistant-approval-projection", bunArgs: ["desktop/scripts/test-assistant-approval-projection.ts"] },
  { label: "desktop:test:inspector-startup", bunArgs: ["desktop/scripts/test-assistant-inspector-startup.ts"] },
  { label: "desktop:test:default-chat-folder", bunArgs: ["desktop/scripts/test-assistant-default-folder.ts"] },
  { label: "desktop:test:assistant-new-chat-surface", bunArgs: ["desktop/scripts/test-assistant-new-chat-surface.ts"] },
  { label: "desktop:test:shell-file-preview", bunArgs: ["run", "--cwd", "desktop", "test:shell-file-preview"] },
  { label: "desktop:test:html-preview", bunArgs: ["run", "--cwd", "desktop", "test:html-preview"] },
  { label: "desktop:test:project-packages-modal", bunArgs: ["run", "--cwd", "desktop", "test:project-packages-modal"] },
  { label: "desktop:test:accessories", bunArgs: ["run", "--cwd", "desktop", "test:accessories"] },
    { label: "desktop:test:assistant-model-catalog", bunArgs: ["desktop/scripts/test-assistant-model-catalog.tsx"] },
    { label: "desktop:test:model-catalog-refresh", bunArgs: ["run", "--cwd", "desktop", "test:model-catalog-refresh"] },
  { label: "desktop:test:work-timeline-v2", bunArgs: ["run", "--cwd", "desktop", "test:work-timeline-v2"] },
  { label: "desktop:test:network-recovery-policy", bunArgs: ["desktop/scripts/test-network-recovery-policy.ts"] },
  { label: "desktop:test:action-batch-intent", bunArgs: ["run", "--cwd", "desktop", "test:assistant-action-batch-intent"] },
  { label: "desktop:test:assistant-user-input", bunArgs: ["run", "--cwd", "desktop", "test:assistant-user-input"] },
  { label: "desktop:test:assistant-tool-approval", bunArgs: ["run", "--cwd", "desktop", "test:assistant-tool-approval"] },
  { label: "desktop:test:markdown-renderer", bunArgs: ["run", "--cwd", "desktop", "test:markdown-renderer"] },
  { label: "desktop:test:assistant-markdown-scroll", bunArgs: ["run", "--cwd", "desktop", "test:assistant-markdown-scroll"] },
  { label: "desktop:test:compaction-replay", bunArgs: ["run", "--cwd", "desktop", "test:compaction-replay"] },
  { label: "desktop:test:assistant-response-media", bunArgs: ["run", "--cwd", "desktop", "test:assistant-response-media"] },
  { label: "desktop:test:assistant-message-phase-persistence", bunArgs: ["run", "--cwd", "desktop", "test:assistant-message-phase-persistence"] },
  { label: "desktop:test:assistant-voice-transcription", bunArgs: ["run", "--cwd", "desktop", "test:assistant-voice-transcription"] },
  { label: "desktop:test:voice-conversation-settings", bunArgs: ["run", "--cwd", "desktop", "test:voice-conversation-settings"] },
  { label: "desktop:test:voice-history-storage", bunArgs: ["run", "--cwd", "desktop", "test:voice-history-storage"] },
  { label: "desktop:test:voice-history-playback", bunArgs: ["run", "--cwd", "desktop", "test:voice-history-playback"] },
  { label: "desktop:test:runtime-lifecycle", bunArgs: ["run", "--cwd", "desktop", "test:runtime-lifecycle"] },
  { label: "desktop:test:audio-player", bunArgs: ["run", "--cwd", "desktop", "test:audio-player"] },
  { label: "desktop:test:assistant-read-media", bunArgs: ["run", "--cwd", "desktop", "test:assistant-read-media"] },
  { label: "desktop:test:assistant-video-paste", bunArgs: ["run", "--cwd", "desktop", "test:assistant-video-paste"] },
  { label: "desktop:test:update-preflight", bunArgs: ["run", "--cwd", "desktop", "test:update-preflight"] },
  { label: "desktop:test:assistant-force-interrupt", bunArgs: ["run", "--cwd", "desktop", "test:assistant-force-interrupt"] },
  { label: "desktop:test:agent-app", bunArgs: ["run", "--cwd", "desktop", "test:agent-app"] },
  { label: "desktop:test:assistant-context-actions", bunArgs: ["run", "--cwd", "desktop", "test:assistant-context-actions"] },
  { label: "desktop:test:shortcut-hints", bunArgs: ["run", "--cwd", "desktop", "test:shortcut-hints"] },
  { label: "desktop:test:remembered-composer", bunArgs: ["desktop/scripts/test-assistant-remembered-choices.ts"] },
  { label: "desktop:test:chat-create-choices", bunArgs: ["desktop/scripts/test-assistant-create-session-race.ts"] },
  { label: "desktop:test:prompt-stop-guard", bunArgs: ["desktop/scripts/test-assistant-prompt-state-reliability.ts"] },
  { label: "desktop:test:assistant-thread-load", bunArgs: ["run", "--cwd", "desktop", "test:assistant-thread-load"] },
  { label: "desktop:test:assistant-history-navigation", bunArgs: ["run", "--cwd", "desktop", "test:assistant-history-navigation"] },
  { label: "desktop:test:stable-inbox-order", bunArgs: ["desktop/scripts/test-assistant-inbox-order.ts"] },
  { label: "desktop:test:usage-window-validity", bunArgs: ["desktop/scripts/test-usage-window-validity.ts"] },
  { label: "desktop:test:assistant-steering", bunArgs: ["desktop/scripts/test-assistant-steering.ts"] },
  { label: "desktop:test:assistant-composer-queue", bunArgs: ["run", "--cwd", "desktop", "test:assistant-composer-queue"] },
  { label: "desktop:test:async-questions", bunArgs: ["scripts/test-async-user-input.mjs"] },
  { label: "desktop:test:theme-adaptive-surfaces", bunArgs: ["run", "--cwd", "desktop", "test:theme-adaptive-surfaces"] },
  { label: "desktop:test:analytics", bunArgs: ["run", "--cwd", "desktop", "test:analytics"] },
  { label: "desktop:test:assistant-composer-command-menu", bunArgs: ["desktop/scripts/test-assistant-composer-command-menu.ts"] },
  { label: "desktop:test:assistant-fleet", bunArgs: ["run", "--cwd", "desktop", "test:assistant-fleet"] },
  { label: "desktop:test:assistant-desktop-focus", bunArgs: ["run", "--cwd", "desktop", "test:assistant-desktop-focus"] },
  { label: "desktop:test:assistant-settlement", bunArgs: ["run", "--cwd", "desktop", "test:assistant-settlement"] },
  { label: "desktop:test:assistant-thread-collaboration", bunArgs: ["run", "--cwd", "desktop", "test:assistant-thread-collaboration"] },
  { label: "desktop:test:browser-recording", bunArgs: ["run", "--cwd", "desktop", "test:browser-recording"] },
  { label: "desktop:test:browser-recording-host", bunArgs: ["run", "--cwd", "desktop", "test:browser-recording-host"] },
  { label: "desktop:test:browser-recording-native", bunArgs: ["run", "--cwd", "desktop", "test:browser-recording-native"] },
  { label: "desktop:test:assistant-inspector-browser", bunArgs: ["run", "--cwd", "desktop", "test:assistant-inspector-browser"] },
  { label: "desktop:test:assistant-plugins", bunArgs: ["run", "--cwd", "desktop", "test:assistant-plugins"] },
  { label: "desktop:test:agent-platform-integration", bunArgs: ["desktop/scripts/test-agent-platform-integration.ts"] },
];

const modes = new Set(["quick", "core", "desktop", "syntax", "full"]);
const requestedMode = process.argv[2] || "full";

if (requestedMode === "--help" || requestedMode === "help") {
  console.log(`Zyra checks\n\n  quick    syntax + fast core tests\n  core     syntax + all core CLI tests\n  desktop  serial desktop integration suites\n  syntax   JavaScript syntax only\n  full     core + desktop + doctor (default)\n\nEnvironment:\n  ZYRA_CHECK_CONCURRENCY=1  run syntax/core tasks serially for debugging`);
  process.exit(0);
}

if (!modes.has(requestedMode)) {
  console.error(`[check] unknown mode: ${requestedMode}`);
  console.error("[check] run `npm run check:help` for available modes");
  process.exit(2);
}

function readConcurrency() {
  const configured = Number.parseInt(process.env.ZYRA_CHECK_CONCURRENCY || "", 10);
  if (Number.isFinite(configured) && configured > 0) return Math.min(configured, 4);
  // Keep one logical CPU free and cap memory/process pressure on laptops and CI.
  return Math.max(1, Math.min(2, os.availableParallelism?.() || os.cpus().length || 1));
}

const taskConcurrency = readConcurrency();

function nodeTask(target, extraArgs = []) {
  return {
    label: target,
    command: process.execPath,
    args: [...extraArgs, target],
  };
}

function bunTask(task) {
  if (process.platform === "win32") {
    return {
      label: task.label,
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", "bun", ...task.bunArgs],
    };
  }
  return { label: task.label, command: "bun", args: task.bunArgs };
}

function runTask(task) {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    if (!task.quiet) console.log(`[check] start ${task.label}`);
    const child = spawn(task.command, task.args, {
      cwd: root,
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
    });

    child.once("error", (error) => {
      reject(new Error(`could not start ${task.command}: ${error.message}`));
    });
    child.once("exit", (code, signal) => {
      const duration = ((performance.now() - startedAt) / 1000).toFixed(1);
      if (code === 0) {
        if (!task.quiet) console.log(`[check] done  ${task.label} (${duration}s)`);
        resolve();
        return;
      }
      reject(new Error(`${task.label} failed (${signal || `exit ${code}`}, ${duration}s)`));
    });
  });
}

async function runGroup(title, tasks, concurrency = taskConcurrency) {
  if (tasks.length === 0) return;
  console.log(`[check] ${title} (${tasks.length} tasks, concurrency ${Math.min(concurrency, tasks.length)})`);
  let nextIndex = 0;
  let firstFailure = null;

  async function worker() {
    while (firstFailure === null) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= tasks.length) return;
      try {
        await runTask(tasks[index]);
      } catch (error) {
        firstFailure = error;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  if (firstFailure) throw firstFailure;
}

async function main() {
  const startedAt = performance.now();
  console.log(`[check] mode=${requestedMode} concurrency=${taskConcurrency}`);

  if (["quick", "core", "syntax", "full"].includes(requestedMode)) {
    console.log(`[check] syntax (${syntaxTargets.length} files)`);
    const parser = nodeTask("scripts/check-module-syntax.mjs", ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning"]);
    await runTask({ ...parser, args: [...parser.args, ...syntaxTargets], quiet: true });
  }

  if (requestedMode === "quick") {
    await runGroup("quick core tests", quickCoreTests.map((target) => nodeTask(target)));
  }

  if (["core", "full"].includes(requestedMode)) {
    const parallelCoreTests = coreTests.filter((target) => !serialCoreTests.has(target));
    const isolatedCoreTests = coreTests.filter((target) => serialCoreTests.has(target));
    await runGroup("core tests", parallelCoreTests.map((target) => nodeTask(target)));
    await runGroup("isolated core tests", isolatedCoreTests.map((target) => nodeTask(target)), 1);
  }

  if (["desktop", "full"].includes(requestedMode)) {
    // Preserve serial execution for suites with browser/process/global-state work.
    await runGroup("desktop suites", desktopTasks.map(bunTask), 1);
  }

  if (requestedMode === "full") {
    await runGroup("doctor", [{
      label: "doctor",
      command: process.execPath,
      args: ["bin/zyra.mjs", "doctor"],
    }], 1);
  }

  const duration = ((performance.now() - startedAt) / 1000).toFixed(1);
  console.log(`[check] complete mode=${requestedMode} (${duration}s)`);
}

main().catch((error) => {
  console.error(`[check] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
