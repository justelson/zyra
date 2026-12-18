import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DevicePreferencesService } from '../src/main/setup/device-preferences-service'
import { readComposerDefaults, writeComposerDefaults } from '../../src/agent-server/composer-defaults.mjs'
import { validateAssistantSessionConfiguration } from '../src/shared/assistant/session-configuration'

const root = mkdtempSync(join(tmpdir(), 'zyra-chat-defaults-'))
const preferences = new DevicePreferencesService(join(root, 'preferences.json'))
const desktop = () => preferences.get({ surface: 'desktop' })
const expected = {
    assistantPromptPredictionEnabled: false, assistantProductProfile: 'friendly', assistantBusyMessageMode: 'queue',
    assistantDefaultWebSearch: false, assistantDefaultWebFetch: true, assistantReasoningSummary: 'concise',
    assistantDefaultModel: 'provider/test', assistantDefaultEffort: 'high', assistantDefaultFastMode: 'ultrafast', assistantDefaultRuntimeMode: 'edits-only' }
let close = () => {}
try {
    await preferences.updateSharedFromMain(expected)
    close = preferences.shareComposerDefaults(root)
    await desktop()
    assert.deepEqual(readComposerDefaults(root), expected)
    writeComposerDefaults(root, { assistantPromptPredictionEnabled: true, assistantBusyMessageMode: 'steer', assistantDefaultRuntimeMode: 'approval-required', assistantDefaultModel: 'provider/other' })
    for (let i = 0; i < 100 && (await desktop()).settings.assistantDefaultModel !== 'provider/other'; i++) await new Promise(resolve => setTimeout(resolve, 20))
    const settings = (await desktop()).settings
    assert.equal(settings.assistantPromptPredictionEnabled, false)
    assert.equal(readComposerDefaults(root).assistantPromptPredictionEnabled, false)
    assert.equal(settings.assistantBusyMessageMode, 'steer')
    await preferences.updateSharedFromMain({ assistantPromptPredictionEnabled: true })
    assert.equal(readComposerDefaults(root).assistantPromptPredictionEnabled, true)
    assert.equal(settings.assistantDefaultModel, 'provider/other')
    assert.equal(settings.assistantDefaultRuntimeMode, 'approval-required')
    assert.equal(settings.assistantDefaultFastMode, 'ultrafast')
    await preferences.updateSharedFromMain({ assistantDefaultFastMode: false })
    assert.equal(readComposerDefaults(root).assistantDefaultFastMode, false)
    assert.deepEqual(readComposerDefaults(join(root, 'other-profile')), {})
    const input = { sessionId: 'a', threadId: 'b', codexServiceTier: 'priority' }
    assert.deepEqual(validateAssistantSessionConfiguration(input), input)
    assert.throws(() => validateAssistantSessionConfiguration({ ...input, codexServiceTier: 'unknown' }))
    console.log('Shared composer defaults: Desktop seed, external changes, speed, validation and profile isolation passed')
} finally {
    close()
    await desktop()
    rmSync(root, { force: true, recursive: true })
}
