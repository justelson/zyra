import { useCallback, useEffect, useMemo, useState } from 'react'
import {
    DEFAULT_ASSISTANT_TITLE_MODEL,
    MAX_ASSISTANT_AUTO_TITLE_TURNS,
    MIN_ASSISTANT_AUTO_TITLE_TURNS,
    normalizeAssistantAutoTitleTurnInterval
} from '@shared/assistant/title-generation'
import type { AssistantModelInfo } from '@shared/assistant/contracts'
import { CLAUDE_CODE_PROVIDER_ID, isLocalAgentId } from '@shared/onboarding/contracts'
import { useSettings } from '@/lib/settings'
import { useHiddenModels } from '@/lib/model-visibility'
import { PickerVisibility } from './providers/PickerVisibility'
import { loadSettingsModels, readCachedSettingsModels, subscribeSettingsModels } from './settings-model-catalog-cache'
import { ChatDefaultModelPicker, supportsBackgroundModel } from './ChatDefaultModelPicker'
import { createSettingsRowTargetId } from './settings-search'
import {
    SettingsInput,
    SettingsRow,
    SettingsSection,
    SettingsSwitch
} from './settings-layout'

type ModelOption = Pick<AssistantModelInfo, 'id' | 'label' | 'description'>

function uniqueModels(options: readonly ModelOption[]): ModelOption[] {
    const unique = new Map<string, ModelOption>()
    for (const model of options) if (!unique.has(model.id)) unique.set(model.id, model)
    return [...unique.values()]
}

export function ProviderModelSettings() {
    const { settings, updateSettings } = useSettings()
    const initialModels = useMemo(() => readCachedSettingsModels(), [])
    const [models, setModels] = useState<ModelOption[]>(initialModels)
    const [modelsLoading, setModelsLoading] = useState(true)
    const [modelsResolved, setModelsResolved] = useState(initialModels.length > 0)
    const [modelsError, setModelsError] = useState<string | null>(null)

    const loadModels = useCallback(async (forceRefresh = false) => {
        setModelsLoading(true)
        setModelsError(null)
        try {
            await loadSettingsModels(forceRefresh)
            // A models.updated event takes precedence over a slower list response.
            setModels(readCachedSettingsModels())
        } catch (error) {
            setModelsError(error instanceof Error ? error.message : 'Could not load assistant models.')
        } finally {
            setModelsResolved(true)
            setModelsLoading(false)
        }
    }, [])

    useEffect(() => {
        const unsubscribe = subscribeSettingsModels(next => { setModels(next); setModelsResolved(true); setModelsError(null) })
        void loadModels()
        return unsubscribe
    }, [loadModels])
    const hidden = useHiddenModels()
    const catalog = useMemo(() => uniqueModels(models), [models])
    // Empty title preferences already resolve to this ID in settings and on the host.
    // Mark the actual model once rather than listing a second, indistinguishable reset.
    const titleModelOptions = useMemo(() => catalog.filter(model => !hidden.has(model.id) && supportsBackgroundModel(model))
        .map(model => model.id === DEFAULT_ASSISTANT_TITLE_MODEL
            ? { ...model, hint: 'Default for titles' }
            : model), [catalog, hidden])
    const titleModel = settings.assistantTitleModel || DEFAULT_ASSISTANT_TITLE_MODEL
    const titleProvider = titleModel.split('/', 1)[0]
    const savedTitleUnavailable = modelsResolved && !titleModelOptions.some(model => model.id === titleModel)
    const missingHint = modelsError ? 'Saved model · Could not check availability'
        : titleProvider === CLAUDE_CODE_PROVIDER_ID || isLocalAgentId(titleProvider) ? 'Choose another model to refresh titles.'
        : 'Zyra may use another available model to refresh titles.'

    return (
        <>
            <PickerVisibility
                models={catalog}
                hidden={hidden}
                lastPickedModel={settings.assistantDefaultModel}
                titleModel={settings.assistantTitleModel}
                loading={modelsLoading}
                loadError={modelsError}
                onRefresh={() => void loadModels(true)}
            />
            <SettingsSection title="Automatic titles" searchSection="Assistant defaults">
                <SettingsRow
                    title="Title refresh model"
                    searchTargetId={createSettingsRowTargetId('Assistant defaults', 'Chat title model')}
                    description={null} info="Initial titles come from the chat model. If a refresh fails, Zyra can try another available model. Claude subscriptions use only the chosen model. Coding agents that require tools can’t refresh titles."
                    status={modelsError ? 'Catalog unavailable' : savedTitleUnavailable ? 'Saved model unavailable' : null}
                    statusTone={modelsError || savedTitleUnavailable ? 'warning' : 'muted'}
                    statusTitle={modelsError || undefined}
                    control={(
                        <ChatDefaultModelPicker ariaLabel="Chat title model" value={settings.assistantTitleModel} models={titleModelOptions} onValueChange={(assistantTitleModel) => updateSettings({ assistantTitleModel })}
                            fallbackId={DEFAULT_ASSISTANT_TITLE_MODEL} missingHint={missingHint} loading={!modelsResolved && modelsLoading} />
                    )}
                />
                <SettingsRow
                    title="Refresh chat titles"
                    description="Refresh chat titles periodically using one title-model request."
                    status={settings.assistantTitleAutoRegenerate ? 'On' : 'Off'}
                    statusTone={settings.assistantTitleAutoRegenerate ? 'ready' : 'muted'}
                    control={<SettingsSwitch checked={settings.assistantTitleAutoRegenerate} onCheckedChange={(assistantTitleAutoRegenerate) => updateSettings({ assistantTitleAutoRegenerate })} label="Automatically refresh chat titles" />}
                />
                {settings.assistantTitleAutoRegenerate ? (<SettingsRow
                    title="Title refresh interval"
                    description={`Update after at least ${MIN_ASSISTANT_AUTO_TITLE_TURNS} completed turns.`}
                    control={(
                        <div className="flex items-center gap-2">
                            <SettingsInput
                                type="number"
                                min={MIN_ASSISTANT_AUTO_TITLE_TURNS}
                                max={MAX_ASSISTANT_AUTO_TITLE_TURNS}
                                value={settings.assistantTitleAutoRegenerateTurns}
                                disabled={!settings.assistantTitleAutoRegenerate}
                                onChange={(event) => updateSettings({ assistantTitleAutoRegenerateTurns: normalizeAssistantAutoTitleTurnInterval(event.target.value) })}
                                className="sm:w-20"
                                aria-label="Completed turns between title refreshes"
                            />
                            <span className="text-[10px] text-[var(--settings-text-muted)]">turns</span>
                        </div>
                    )}
                />) : null}
            </SettingsSection>
        </>
    )
}
