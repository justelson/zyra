import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock } from 'bun:test'
import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { AssistantRouteShell } from '../src/renderer/src/pages/assistant/AssistantRouteShell'
import { isChatLaunch } from '../src/renderer/src/components/ui/chat-launch'
import { createPreloadedModule } from '../src/renderer/src/lib/preloaded-module'
import {
    ASSISTANT_MAX_LEFT_SIDEBAR_WIDTH,
    ASSISTANT_MIN_LEFT_SIDEBAR_WIDTH,
    resolveStoredAssistantLeftSidebarWidth
} from '../src/renderer/src/pages/assistant/assistant-pane-layout'
import {
    buildAssistantFilesShellLaunchRoute,
    migrateLegacyExplorerShellLaunchRoute,
    parseAssistantFilesShellLaunchRequest
} from '../src/shared/assistant/files-shell-launch-route'

assert.equal(resolveStoredAssistantLeftSidebarWidth(null), 322)
assert.equal(resolveStoredAssistantLeftSidebarWidth('999'), ASSISTANT_MAX_LEFT_SIDEBAR_WIDTH)
assert.equal(resolveStoredAssistantLeftSidebarWidth('10'), ASSISTANT_MIN_LEFT_SIDEBAR_WIDTH)

const expandedShell = renderToStaticMarkup(<AssistantRouteShell sidebarCollapsed={false} sidebarWidth={322} />)
assert.match(expandedShell, /data-assistant-route-shell="true"/)
assert.match(expandedShell, /width:322px/)
assert.match(expandedShell, /Opening chat workspace/)
assert.match(expandedShell, /data-assistant-shell-sidebar="true"/)
assert.match(expandedShell, /data-assistant-shell-timeline="true"/)
assert.match(expandedShell, /data-assistant-shell-composer="true"/)
assert.match(expandedShell, /h-\[136px\]/, 'the shell composer should match the loaded bottom composer height')
assert.match(expandedShell, /max-w-\[760px\]/, 'the shell composer should match the loaded composer width')
assert.equal(expandedShell.includes('animate-'), false, 'the immediate Assistant shell must enter without motion')

const inboxShell = renderToStaticMarkup(<AssistantRouteShell sidebarCollapsed={false} sidebarWidth={322} agentInboxEnabled />)
assert.match(inboxShell, /data-assistant-shell-sidebar="true"/, 'the inbox shell should preserve the loaded sidebar frame')

const collapsedShell = renderToStaticMarkup(<AssistantRouteShell sidebarCollapsed sidebarWidth={322} />)
assert.match(collapsedShell, /width:0/)

// A prefetched chunk must be usable in the first render, even without effects.
const pending = Promise.withResolvers<{ label: string }>()
let loads = 0
const { preload, useModule: useChunk } = createPreloadedModule(() => {
    loads++
    return loads === 1 ? Promise.reject(new Error('interrupted preload')) : pending.promise
})
function Chunk() { return <span>{useChunk()?.label ?? 'loading'}</span> }
assert.equal(loads, 0, 'declaring a preload does not request a chunk')
await assert.rejects(preload(), /interrupted preload/)
const retry = preload()
assert.equal(preload(), retry, 'a mounting route shares the in-flight import')
assert.equal(renderToStaticMarkup(<Chunk />), '<span>loading</span>')
pending.resolve({ label: 'ready' })
await retry
assert.equal(renderToStaticMarkup(<Chunk />), '<span>ready</span>', 'a loaded route renders without suspending again')
assert.equal(preload(), retry)
assert.equal(loads, 2, 'revisiting a loaded route does not import it again')

const appSource = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
assert.ok(appSource.includes("createPreloadedModule(() => import('./pages/Assistant'))"), 'Assistant remains a separately cached route chunk')
const timelineLoader = readFileSync(new URL('../src/renderer/src/pages/assistant/assistant-timeline-loader.ts', import.meta.url), 'utf8')
assert.ok(timelineLoader.includes("createPreloadedModule(() => import('./AssistantTimeline'))"), 'timeline load shares its prefetched lazy chunk')
assert.equal(appSource.includes('window.requestIdleCallback(preload'), true, 'the Assistant route preloads before navigation when the browser is idle')
for (const hash of ['', '#/', '/', '#/assistant', '/assistant/chat/1', '#/assistant?shellLaunch=1']) assert.ok(isChatLaunch(hash), hash)
for (const hash of ['#/assistant/instructor', '/settings', '#/assistant-utility', '#/voice-widget', '/plugins', '/browser-popup', '#/accessories']) assert.equal(isChatLaunch(hash), false, hash)
assert.match(appSource, /if \(isChatLaunch\(window.location.hash\)\) void loadAssistantRoute\(\)/, 'chat launches preload during setup, without waiting for idle')
assert.equal(appSource.includes('<AssistantRouteShell'), true, 'ordinary navigation retains the Assistant-shaped shell')
assert.equal(appSource.includes('agentInboxEnabled={settings.assistantAgentInboxSidebarEnabled}'), true, 'the fallback sidebar must match the selected loaded sidebar mode')
assert.equal(appSource.includes('<Route path="/assistant" element={<AssistantRoute />}'), true)
assert.match(appSource, /RetiredExplorerRedirect/, 'retired Explorer shell-launch routes preserve their requested folder while entering Assistant')

const shellLaunchFolder = 'C:\\Users\\Example Person\\project #1'
const shellLaunchRoute = buildAssistantFilesShellLaunchRoute(shellLaunchFolder, '?source=shell')
assert.equal(shellLaunchRoute, '/assistant?source=shell&shellLaunch=1&workspace=files&path=C%3A%5CUsers%5CExample+Person%5Cproject+%231')
assert.deepEqual(parseAssistantFilesShellLaunchRequest(shellLaunchRoute.split('?')[1]), {
    id: shellLaunchRoute,
    folderPath: shellLaunchFolder
})
assert.equal(
    migrateLegacyExplorerShellLaunchRoute(`/explorer/${encodeURIComponent(shellLaunchFolder)}`, '?shellLaunch=1&source=shell'),
    '/assistant?shellLaunch=1&source=shell&workspace=files&path=C%3A%5CUsers%5CExample+Person%5Cproject+%231'
)
assert.equal(migrateLegacyExplorerShellLaunchRoute('/explorer/old-project', ''), '/assistant', 'ordinary retired Explorer links do not become shell launches')

const mainSource = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
assert.match(mainSource, /buildAssistantFilesShellLaunchRoute\(folderPath\)/, 'main-owned directory launches target integrated Files directly')
const assistantPageSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantPage.tsx', import.meta.url), 'utf8')
const assistantDiffPanelSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantDiffPanel.tsx', import.meta.url), 'utf8')
const pageShellLaunchSource = appSource + assistantPageSource
assert.match(pageShellLaunchSource, /parseAssistantFilesShellLaunchRequest/, 'Assistant consumes the bounded shell-launch request')
assert.match(pageShellLaunchSource, /filesShellLaunchRequest/, 'Assistant carries the requested folder into its Inspector')
assert.match(assistantPageSource, /handleFilesShellLaunchRequestHandled[\s\S]{0,220}current\?\.id === requestId \? null/, 'canonical chat routing may drop the query only after Files consumes the request')
assert.doesNotMatch(assistantPageSource, /filesShellLaunchRequest\?\.id[\s\S]{0,100}shell\.selectedSessionId\]/, 'switching chats cannot replay a consumed shell launch')
assert.match(assistantDiffPanelSource, /setFilesShellLaunchRoot\(\{ workspaceKey: browserWorkspaceKey, folderPath:/, 'the requested root is retained inside only the consuming chat workspace')
assert.match(assistantDiffPanelSource, /filesShellLaunchRoot\?\.workspaceKey === browserWorkspaceKey/, 'a shell-opened root cannot leak into another chat workspace')

const routeShellSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantRouteShell.tsx', import.meta.url), 'utf8')
assert.equal(routeShellSource.includes('usePublishAssistantTitleBarContent(titleBarContent)'), true, 'the fallback should preserve the loaded title-bar content region')
assert.equal(/bg-\[var\([^\]]+\)\]\/\d+/.test(routeShellSource), false, 'shell fills cannot use invalid opacity modifiers on CSS variables')
assert.equal(routeShellSource.includes('flex h-12 shrink-0 items-center border-b'), false, 'the fallback cannot add an internal header absent from the loaded page')

const pageSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantPage.tsx', import.meta.url), 'utf8')
assert.equal(pageSource.includes("default: (await import('./AssistantDiffPanel')).AssistantDiffPanel"), true, 'closed Inspector code stays out of the initial chat chunk')
assert.match(pageSource, /const \[inspectorMounted, setInspectorMounted\] = useState\(inspectorOpen\)/, 'an unopened Inspector cannot mount its optional code')
assert.equal(pageSource.includes('requestIdleCallback(warm'), false, 'opening Assistant cannot evaluate the Inspector chunk during startup idle time')
assert.match(pageSource, /\{inspectorMounted \|\| inspectorOpen \? \(\s*<AssistantInspectorFrame[^>]*>\s*<Suspense/, 'optional Inspector code loads after opening while preserving its established state on close')
assert.doesNotMatch(pageSource, /from ['"][^'"]*FilePreviewModal['"]/, 'the chat shell must not import the viewer eagerly')
assert.match(pageSource, /const openPreview = useMemo\(\(\) => assistantInspectorFileOpener/, 'file opens route to the lazy Inspector')
assert.equal(
    pageSource.includes('overflow-hidden animate-fadeIn [--accent-primary'),
    false,
    'the Assistant shell must not fade upward independently from the title bar'
)

const titleBarSource = readFileSync(new URL('../src/renderer/src/components/layout/TitleBar.tsx', import.meta.url), 'utf8')
assert.equal(titleBarSource.includes('resolveStoredAssistantLeftSidebarWidth'), true, 'title bar and sidebar start with the same persisted width')
assert.equal(titleBarSource.includes('useState(settings.sidebarCollapsed)'), true, 'title bar and sidebar start with the same collapsed state')

const titleBarBridgeSource = readFileSync(new URL('../src/renderer/src/lib/assistant/assistant-title-bar.tsx', import.meta.url), 'utf8')
assert.equal(
    titleBarBridgeSource.includes('AssistantTitleBarPublicationContext'),
    true,
    'title-bar publishers must use a publication-only context so their own updates cannot trigger a render loop'
)
const contentPublisherSource = titleBarBridgeSource.slice(
    titleBarBridgeSource.indexOf('export function usePublishAssistantTitleBarContent'),
    titleBarBridgeSource.indexOf('export function usePublishAssistantTitleBarEndRegion')
)
assert.equal(
    contentPublisherSource.includes('useContext(AssistantTitleBarPublicationContext)'),
    true,
    'the title-bar content publisher must not subscribe to published title-bar state'
)
const endRegionPublisherSource = titleBarBridgeSource.slice(
    titleBarBridgeSource.indexOf('export function usePublishAssistantTitleBarEndRegion')
)
assert.equal(
    endRegionPublisherSource.includes('useContext(AssistantTitleBarPublicationContext)'),
    true,
    'the title-bar end-region publisher must not subscribe to published title-bar state'
)

// Render the two real consumers together. Make App's private route visible
// only in this in-memory copy, without starting the desktop or its services.
const settings = { useSettings: () => ({ settings: { accentColor: { primary: '#111', secondary: '#222' } } }) }
mock.module('@/lib/settings', () => settings)
let blocked: { target: 'route' | 'timeline'; promise: Promise<void> } | undefined
mock.module('../src/renderer/src/pages/assistant/AssistantTimeline', () => ({
    AssistantTimeline: ({ threadId }: { threadId: string }) => {
        if (blocked?.target === 'timeline') throw blocked.promise
        return <span data-visible-thread={threadId} />
    }
}))
const { AssistantConversationTimelinePane } = await import('../src/renderer/src/pages/assistant/AssistantConversationTimelinePane')
const { preloadAssistantTimeline } = await import('../src/renderer/src/pages/assistant/assistant-timeline-loader')
const noop = () => {}
function TestChat() {
    if (blocked?.target === 'route') throw blocked.promise
    return <AssistantConversationTimelinePane threadId="prefetched" windowKey="prefetched" loading={false}
        timelineScrollRef={{ current: null }} timelineContentRef={{ current: null }} messages={[]} activities={[]} userInputs={[]}
        sessionMode="work" latestProjectLabel="" projectTitle={null} isWorking={false} activeStatusLabel="" isConnecting={false}
        activeWorkStartedAt={null} latestAssistantMessageId={null} latestTurnStartedAt={null} deletingMessageId={null}
        loadingChats={false} selectionHydrating={false} assistantTextStreamingMode="stream" assistantToolOutputDefaultMode="minimized"
        assistantChatDisplayMode="minimal" showScrollToBottom={false} onScrollTimeline={noop} onScrollToBottom={noop}
        onRequestDeleteUserMessage={noop} />
}
const routeImports: Record<string, unknown> = {
    react: React, 'react/jsx-runtime': jsx, './lib/settings': settings,
    './lib/preloaded-module': { createPreloadedModule }, './pages/assistant/AssistantRouteShell': { AssistantRouteShell },
    './components/ui/DesktopBoot': { BootContentReady: () => null }, './pages/Assistant': { default: TestChat }
}
const route = {} as { AssistantRoute: React.ComponentType; loadAssistantRoute(): Promise<unknown> }
const { outputText } = transpileModule(appSource.replaceAll('import.meta.env.DEV', 'false') + '\nexport { AssistantRoute, loadAssistantRoute }', {
    fileName: 'App.tsx', compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, jsx: JsxEmit.ReactJSX }
})
new Function('exports', 'require', outputText)(route, (id: string) => routeImports[id] ?? {})
const firstRender = () => renderToStaticMarkup(<route.AssistantRoute />)
assert.match(firstRender(), /data-assistant-route-shell="true"/)
await route.loadAssistantRoute()
assert.match(firstRender(), /Loading conversation/, 'the warm route renders the pane while its chunk is cold')
await preloadAssistantTimeline()
assert.match(firstRender(), /data-visible-thread="prefetched"/, 'both warm consumers render on the first pass, before effects')

for (const target of ['route', 'timeline'] as const) {
    const child = Promise.withResolvers<void>()
    blocked = { target, promise: child.promise }
    assert.match(firstRender(), target === 'route' ? /data-assistant-route-shell/ : /Loading conversation/, `genuine ${target} suspension keeps its fallback`)
    const stream = await renderToReadableStream(<route.AssistantRoute />)
    blocked = undefined
    child.resolve()
    await stream.allReady
    assert.match(await new Response(stream).text(), /data-visible-thread="prefetched"/, `Suspense retries the ready ${target}`)
}

console.log('Assistant immediate shell startup: ok')
