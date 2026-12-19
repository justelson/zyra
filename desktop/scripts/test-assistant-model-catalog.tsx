import './fixtures/inline-overlay-ssr'
import assert from 'node:assert/strict'
import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AssistantModelInfo } from '../src/shared/assistant/contracts'
import { AssistantModelPicker } from '../src/renderer/src/pages/assistant/AssistantModelPicker'
import { ComposerFooterControls } from '../src/renderer/src/pages/assistant/AssistantComposerSections'
import { getAssistantModelReasoningEfforts, coerceAssistantReasoningEffortForModel } from '../src/shared/assistant/reasoning-efforts'
import {
    useAssistantComposerDerivedOptions,
    useAssistantComposerSessionDefaults
} from '../src/renderer/src/pages/assistant/assistant-composer-controller-derived'

const settings = {
    assistantDefaultModel: '',
    assistantDefaultPromptTemplate: '',
    assistantDefaultRuntimeMode: 'approval-required' as const,
    assistantDefaultEffort: 'medium' as const,
    assistantDefaultFastMode: false,
    gitPullRequestDefaultTargetBranch: 'main'
}
const model = (id: string): AssistantModelInfo => ({ id, label: id.split('/').pop()! })

// Render the actual composer hooks so the test covers catalog preparation,
// badge selection and search together, not a replacement sorting algorithm.
function inspectCatalog(models: AssistantModelInfo[] | undefined, activeModel = '', modelQuery = '') {
    let result!: ReturnType<typeof useAssistantComposerDerivedOptions> & {
        availableModelOptions: AssistantModelInfo[]
        resolvedModel: string
    }
    function Probe() {
        const defaults = useAssistantComposerSessionDefaults({
            settings, activeModel, modelOptions: models, useSettingsDefaults: false
        })
        const derived = useAssistantComposerDerivedOptions({
            text: '', composerCursor: 0, inlineMentionTags: [], projectNodes: [],
            mentionChangedStateByPath: {}, mentionRecentModifiedAtByPath: {},
            modelQuery, availableModelOptions: defaults.availableModelOptions,
            branchQuery: '', branches: [], activeMentionIndex: 0, activeModelIndex: 0,
            activeBranchIndex: 0, selectedModel: activeModel,
            selectedRuntimeMode: 'approval-required', baseRuntimeMode: 'approval-required',
            settings, isSwitchingBranch: false, branchesLoading: false
        })
        result = { ...defaults, ...derived }
        return null
    }
    renderToStaticMarkup(createElement(Probe))
    return result
}

const sol = model('openai-codex/gpt-5.6-sol')
const astra = model('openai-codex/gpt-6-astra')
const next = model('openai-codex/gpt-7-example')
const oldSelection = sol.id
const released = inspectCatalog([sol, astra], oldSelection)
assert.equal(released.latestModelId, astra.id, 'Astra replaces Sol as Latest when present in the catalog')
assert.equal(released.filteredModelOptions[0]?.id, astra.id)
assert.equal(released.resolvedModel, oldSelection, 'new releases must not switch the selected model')
assert.equal(released.selectedModelLabel, sol.label)
assert.equal(inspectCatalog([next, sol, astra]).latestModelId, next.id, 'future major releases need no code change')
assert.equal(inspectCatalog([sol]).latestModelId, sol.id, 'older catalogs remain usable')
assert.deepEqual(inspectCatalog([astra]).availableModelOptions, [astra], 'the UI must not invent a Sol option')
assert.deepEqual(inspectCatalog([]).availableModelOptions, [], 'an empty catalog stays empty')
assert.equal(inspectCatalog([]).latestModelId, null)
assert.equal(inspectCatalog([model('custom/my-model')]).latestModelId, null, 'unknown releases must not receive a speculative Latest badge')
const search = inspectCatalog([sol, astra], oldSelection, 'sol')
assert.deepEqual(search.filteredModelOptions, [sol])
assert.equal(search.latestModelId, astra.id, 'search must not relabel an older result Latest')
assert.equal(inspectCatalog([sol, astra, next], oldSelection).resolvedModel, oldSelection)
assert.equal(inspectCatalog([sol, astra], oldSelection).latestModelId, astra.id, 'a refreshed catalog can remove the previous Latest')
assert.deepEqual(inspectCatalog(undefined, astra.id).availableModelOptions, [{ id: astra.id, label: astra.id }], 'keep the selected-model fallback before a catalog is provided')
assert.deepEqual(inspectCatalog([], astra.id).availableModelOptions, [], 'an authoritative empty catalog must not resurrect a removed selection')
assert.equal(inspectCatalog([], astra.id).resolvedModel, astra.id, 'catalog removal preserves the saved chat selection')

function renderMenu(catalog: ReturnType<typeof inspectCatalog>, compact: boolean, selected = oldSelection, efforts = ['medium', 'high']) {
    const noop = () => {}
    return renderToStaticMarkup(createElement(ComposerFooterControls, {
        isCompactFooter: compact, placement: compact ? 'center' : 'bottom',
        modelDropdownRef: createRef<HTMLDivElement>(), showModelDropdown: false,
        setShowModelDropdown: noop, modelsError: null,
        // Old callers supplying refresh props must not add a manual action.
        ...{ modelsLoading: true, onRefreshModels: noop },
        modelQuery: '', setModelQuery: noop, setActiveModelIndex: noop,
        modelListRef: createRef<HTMLDivElement>(), filteredModelOptions: catalog.filteredModelOptions,
        activeModelIndex: 0, selectedModel: selected, selectedModelLabel: catalog.availableModelOptions.find(model => model.id === selected)?.label || selected,
        latestModelId: catalog.latestModelId, setSelectedModel: noop,
        traitsDropdownRef: createRef<HTMLDivElement>(), showTraitsDropdown: true,
        setShowTraitsDropdown: noop, EFFORT_OPTIONS: efforts,
        selectedEffort: 'medium', setSelectedEffort: noop,
        EFFORT_LABELS: { medium: 'Medium', high: 'High' },
        fastModeEnabled: false, setFastModeEnabled: noop,
        selectedRuntimeMode: 'approval-required', setSelectedRuntimeMode: noop,
        selectedInteractionMode: 'default', setSelectedInteractionMode: noop,
        displayedProfile: 'Default'
    }))
}
// The model list mounts only after entering the submenu. Render that view directly
// for static checks. The Electron fixture exercises the transition between views.
function renderPicker(catalog: ReturnType<typeof inspectCatalog>, startWithSearch = false) {
    return renderToStaticMarkup(createElement(AssistantModelPicker, {
        models: catalog.filteredModelOptions, selectedId: oldSelection, latestModelId: catalog.latestModelId,
        speed: false, listRef: createRef<HTMLDivElement>(), positions: { current: new Map<string, number>() },
        startWithSearch, onBack: () => {}, onChoose: () => {}
    }))
}
for (const compact of [false, true]) {
    const markup = renderMenu(released, compact)
    assert.match(markup, /aria-label="Choose model"/)
    assert.equal(/Refresh models|Refreshing controls/.test(markup), false, 'catalog refresh stays out of the picker and its trigger')
}
const picker = renderPicker(released)
assert.match(picker, /aria-label="Search models"/)
assert.doesNotMatch(picker, /placeholder="Search all models"/)
assert.match(renderPicker(released, true), /placeholder="Search all models"/)
const rows = [...picker.matchAll(/<button\b[^>]*data-model-index[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0])
assert.equal(rows.length, 2)
const latestRows = rows.filter((row) => row.includes('Latest'))
assert.equal(latestRows.length, 1)
assert.match(latestRows[0]!, /astra/i, 'the rendered Latest badge belongs to Astra')
assert.doesNotMatch(renderPicker(search), />Latest</, 'filtered-out Astra must not transfer its badge to Sol')
assert.match(renderPicker(inspectCatalog([])), /No models found/, 'empty catalogs render the real empty state')
const harnessModel = { id: 'opencode-harness/opencode/big-pickle', label: 'Big Pickle' }
assert.deepEqual(getAssistantModelReasoningEfforts({ ...harnessModel, supportedEfforts: [] }), [])
assert.equal(coerceAssistantReasoningEffortForModel('high', { ...harnessModel, supportedEfforts: [] }), 'default')
assert.equal(coerceAssistantReasoningEffortForModel('none', { ...harnessModel, supportedEfforts: ['none', 'high'] }), 'none', 'OpenCode variants retain their own names')
assert.deepEqual(getAssistantModelReasoningEfforts({ id: 'opencode-harness/openai/gpt-5.6-sol', label: 'gpt-5.6-sol', supportedEfforts: ['low'] }), ['low'], 'nested GPT names do not invent a Max variant')
assert.ok(getAssistantModelReasoningEfforts('gpt-5.6-sol').includes('max'), 'legacy unqualified ChatGPT selections retain their reasoning choices')
const harnessCatalog = inspectCatalog([sol, harnessModel], oldSelection)
const harnessSearchCatalog = inspectCatalog([sol, harnessModel], oldSelection, 'pickle')
const markup = renderPicker(harnessCatalog)
assert.match(markup, /ChatGPT/, 'ChatGPT models have their own connection section')
assert.match(markup, /OpenCode/, 'OpenCode models have their own connection section')
const filteredRows = [...renderPicker(harnessSearchCatalog).matchAll(/<button\b[^>]*data-model-index[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0])
const harnessRows = filteredRows.filter((row) => row.includes('Big Pickle'))
assert.equal(harnessRows.length, 1, 'the harness model renders exactly one row')
assert.match(harnessRows[0]!, /viewBox="0 0 32 40"/, 'harness rows show the OpenCode mark')
assert.doesNotMatch(harnessRows[0]!, /opencode\/big-pickle/, 'harness rows never show address slashes')
for (const compact of [false, true]) {
    const harnessSelected = renderMenu(harnessCatalog, compact, harnessModel.id, [])
    assert.doesNotMatch(harnessSelected, /aria-label="Reasoning effort"/, 'models without variants have no reasoning control')
    assert.doesNotMatch(harnessSelected, />Speed</, 'models without service tiers have no speed control')
}
const manyHarnessModels = Array.from({ length: 12 }, (_, index) => model(`opencode-harness/opencode/model-${index}`))
const groupedCatalog = inspectCatalog([sol, ...manyHarnessModels], oldSelection)
const groupedPicker = renderPicker(groupedCatalog)
assert.match(groupedPicker, /role="tab" aria-selected="true"[^>]*title="ChatGPT"/, 'the selected model’s provider opens by default')
assert.match(groupedPicker, /role="tab" aria-selected="false"[^>]*title="OpenCode"/, 'other providers stay available in tabs')
console.log('Assistant model catalog contracts passed')
