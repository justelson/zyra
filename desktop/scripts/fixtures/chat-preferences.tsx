import { check, click, createPaneFixture, editor, button, sleep, typeMessage, wait } from './chat-interactions'
import { SettingsProvider } from '../../src/renderer/src/lib/settings'
import { assistantStore } from '../../src/renderer/src/lib/assistant/store'
import { ComputerUseSettings } from '../../src/renderer/src/pages/settings/ComputerUseSettings'
import VoiceSettings from '../../src/renderer/src/pages/settings/VoiceSettings'
import { canDictate } from '../../src/renderer/src/pages/assistant/assistant-voice-permissions'

const host = window as any
const principal = {type:'root', threadId:'server-thread', turnId:'turn-1'}
const target = {kind:'chrome-tab', targetId:'tab', title:'Documentation'}
const cursor = {targetId:'tab', principal, visible:true, phase:'moving'}
const state = {
    active:true, targets:[target], cursors:[], health:[], pairing:{state:'paired'}, pendingGrants:[], pendingActionApprovals:[],
    grants:[{targetId:'tab', grantId:'only-grant', state:'active', principal, expiresAt:new Date(Date.now()+60_000).toISOString()}]
}
const saved = { assistantTranscriptionEnabled:true, assistantTranscriptionEngine:'codex' as const, assistantChatGptVoiceEnabled:false }
let revision = 0, probes = 0, micStarts = 0, stopped = 0, released = '', listens = 0
let micStops = 0, uploads = 0, dictationStarts = 0
let onPreferences: () => void, grantMicrophone: () => void
let pushState: (value:unknown)=>void, pushCursor: (value:unknown)=>void
const snapshot = () => ({success:true,snapshot:{settings:{...saved},revision,desktopLegacyMigrationComplete:true}})
let fail = true
host.devscope = {
    preferences:{
        get:async()=>snapshot(),
        onChanged:(fn:()=>void)=>{ onPreferences=fn;return ()=>{} },
        update:async({patch}:any)=>{ Object.assign(saved,patch);revision++;return snapshot() }
    },
    secrets:{migrateLegacyHostedAiKeys:async()=>({success:false})},
    onboarding:{getConnectionsStatus:async()=>{probes++;return {success:true,status:{chatgpt:{verified:true}}}},onChanged:()=>()=>{}},
    assistant:{
        listPromptResources:async()=>({success:true,commands:[],skills:[],diagnostics:[]}),
        getVoiceTranscriptionState:async()=>{probes++;return {success:true,state:{provider:'codex',status:'ready'}}},
        openDictation:async()=>{dictationStarts++;return new Promise(()=>{})},
        finishDictation:async()=>({success:true}),
        transcribeVoice:async()=>{uploads++;throw new Error('Unexpected audio upload')}
    },
    agentControl:{
        getState:async()=>fail ? {success:false} : {success:true,state},
        onStateChange:(fn:typeof pushState)=>{pushState=fn;listens++;return ()=>{listens--}},
        onCursorChange:(fn:typeof pushCursor)=>{pushCursor=fn;listens++;return ()=>{listens--}},
        revokeGrant:async(id:string)=>{released=id;pushState({...state,grants:[]});return {success:true}},
        emergencyStop:async()=>{stopped++;pushState({...state,active:false,grants:[],pairing:{state:'stopped'}});return {success:true}},
    }
}
Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
    getUserMedia:()=>new Promise(resolve=>{
        micStarts++
        grantMicrophone=()=>resolve({getTracks:()=>[{stop(){micStops++}}]})
    })
}})
const sessions = assistantStore.getState().snapshot.sessions
sessions.push({title:'Research a new project',threads:[{id:'local',providerThreadId:'server-thread'}]} as any)
let page = 'access'
const fixture = createPaneFixture(pane => <SettingsProvider>
    {page === 'composer' ? pane : <div className="zyra-settings-shell" style={{maxWidth:800,margin:'0 auto',padding:'20px',height:'100%'}}>
        {page === 'access' ? <ComputerUseSettings /> : <VoiceSettings view={page === 'conversation' ? 'conversation' : 'dictation'} />}
    </div>}
</SettingsProvider>)
const voice = () => button('Enable ChatGPT voice')
const go = async (next:string) => {
    page=next
    fixture.render({ configurationThreadId:'server-thread', runtimeMode:'approval-required', realtimeVoiceDisabled:false, onStartRealtimeVoice:()=>{throw new Error('Unexpected session')} })
    await sleep();await sleep()
}
host.attentionDockCheck = async () => {
    await go('access')
    await wait(()=>!!button('Retry'),'Computer use offers a retry when state is unavailable')
    fail=false
    await click('Retry')
    await wait(()=>!!button('Release'),'Access is listed after retry')
    check(button('Release')?.getAttribute('aria-label')==='Release Chrome access for Research a new project',
        'Grant must resolve its chat title, received '+button('Release')?.getAttribute('aria-label'))
    pushCursor(cursor)
    await wait(()=>!!document.querySelector('[aria-label="Using now"]'),'Cursor activity switches the access status')
    await click('Release')
    check(released==='only-grant'&&!button('Release'),'Release targets the displayed chat')
    await click('Emergency stop')
    check(stopped===1 && button('Emergency stop')?.disabled,'Stop and live state propagate')
    await go('conversation')
    check(!listens && !probes && voice()?.getAttribute('aria-checked')==='false','Leaving Devices releases listeners. No disabled voice probe.')
    await go('dictation')
    check(!probes && !!button('Use browser'),'Legacy ChatGPT input requires explicit permission')
    check(canDictate({...saved,assistantTranscriptionEngine:'browser'}) && !canDictate(saved),'Only browser dictation is available')
    await go('composer')
    check(!button('Start Voice in this chat') && !button('Start voice input'),'Off hides both ChatGPT microphone entry points')
    await typeMessage('An ordinary draft')
    check(editor()?.textContent==='An ordinary draft' && editor()?.isContentEditable,'Typing remains available')
    await typeMessage('')
    await go('dictation')
    await click('Enable ChatGPT voice')
    await wait(()=>saved.assistantChatGptVoiceEnabled && probes===1,'Opt-in persists and enables the account check')
    check(document.body.innerText.includes('same live transcript'), 'Native dictation explains how the final text is chosen')
    await go('composer')
    await wait(()=>!!button('Start Voice in this chat') && !!button('Start voice input'),'Both entry points return after permission')
    check(micStarts===0 && dictationStarts===0,'Enabling the preference alone never starts the microphone or opens a live session')
    await go('conversation')
    check(probes===2,'Conversation only checks the account after permission')
    await click('Enable ChatGPT voice')
    await wait(()=>!saved.assistantChatGptVoiceEnabled,'Revocation persists')
    await go('composer')
    check(!button('Start Voice in this chat') && !button('Start voice input') && !micStarts,'Off never requests the microphone')
    // Simulate the setting being changed in another window while this one
    // still has a pending OS permission prompt.
    saved.assistantChatGptVoiceEnabled=true; revision++; onPreferences()
    await wait(()=>!!button('Start voice input'),'Consent follows a live preference update')
    await click('Start voice input')
    await wait(()=>micStarts===1,'Only the explicit recording gesture requested audio')
    saved.assistantChatGptVoiceEnabled=false; revision++; onPreferences()
    await wait(()=>!button('Start Voice in this chat'),'Revoking removes access in the mounted composer')
    grantMicrophone()
    await wait(()=>micStops===1,'A late microphone grant is immediately released after revocation')
    check(!uploads && !button('Start voice input'),'No upload or new recording after access is revoked')
    return ['Computer use retry, activity, release, emergency stop and listener cleanup','Saved opt-in, ChatGPT-only gating, browser dictation, normal typing and microphone privacy','Revocation while microphone permission is pending']
}
host.attentionDockPreview = async (view:string) => {
    if (view==='access') {await go('access');pushCursor(cursor)}
    else if (view.startsWith('voice')) {
        await go('dictation')
        if (saved.assistantChatGptVoiceEnabled !== (view==='voice-on')) await click('Enable ChatGPT voice')
    } else {
        await go('composer')
        const model='openai-codex/gpt-6.2-sol'
        fixture.render({
            availableModels:[{id:model,label:'GPT-6.2-Sol',supportedEfforts:['low','medium','high'],serviceTiers:['fast','ultrafast']}],
            activeModel:model, activeEffort:'high', activeFastModeEnabled:'ultrafast',
            showWorkStatus:true, thinking:true, onStop:async()=>{}, realtimeVoiceDisabled:true,
            workStartedAt:new Date(Date.now()-3000).toISOString(), activeStatusLabel:'Starting environment'
        })
        await sleep()
        const badge=document.querySelector('.assistant-composer-footer-model-summary [data-model-speed="Ultra Fast"]')
        const effort=document.querySelector('.assistant-composer-footer-model-label + span')
        check(badge?.getBoundingClientRect().width,'Ultra Fast stays visible during startup')
        check(effort && badge && effort.getBoundingClientRect().left - badge.getBoundingClientRect().right >= 4,
            'The speed mark needs breathing room before the effort label')
        const trigger = view==='speed' ? badge!.closest('button') : view==='supervised'
            ? document.querySelector<HTMLButtonElement>('.assistant-composer-footer-access-control') : null
        if (trigger) {
            trigger.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,composed:true}))
            trigger.focus()
            trigger.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))
        }
    }
    await new Promise(resolve=>setTimeout(resolve,350))
    if (view==='speed') {
        check(!document.querySelector('[aria-label="Permission mode"]'),'Opening speed dismisses the permissions menu')
        check(document.querySelector('button[aria-label^="Response speed: Ultra Fast"]')?.getBoundingClientRect().width,
            'The speed choice is visible in the picker during startup')
    }
    check(document.documentElement.scrollWidth<=innerWidth+1,'No horizontal overflow at '+innerWidth)
}
