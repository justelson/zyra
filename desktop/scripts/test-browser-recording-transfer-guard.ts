import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { browserRecordingCapture } from '../src/main/browser-recording-capture'
mock.module('electron',()=>({BrowserWindow:class { static fromWebContents() { return null } },screen:{}}))
mock.module('../src/main/ipc/trusted-ipc',()=>({ipcMain:{handle(){}}}))
mock.module('../src/main/agent-control',()=>({getAgentControlBroker(){throw Error('No computer-control service is needed for this test')}}))
const { AssistantUtilityWindowManager }=await import('../src/main/assistant/assistant-utility-window-manager')
const frame={}
const owner={id:37,mainFrame:frame,isDestroyed:()=>false,session:{setDisplayMediaRequestHandler(){}}} as any
const guest={id:73,isDestroyed:()=>false,mainFrame:{}} as any
let created=0
let transferred=0
const tab={id:'browser:utility:fixture',workspace:'browser',canonicalChatId:'fixture'}
const windowState={id:'detached',tabs:[tab],activeTabId:tab.id}
const manager=new AssistantUtilityWindowManager({userDataPath:'fixture-not-written',createWindow:()=>{created++;throw Error('Unexpected provisional window')},activateWindow(){throw Error('Unexpected activation')},getMainWindow:()=>null,resolveChat:async()=>null,isTrustedRenderer:()=>true,browserViews:{transferTo(){transferred++;throw Error('Unexpected transfer')}} as any}) as any
manager.load=async()=>{}
manager.state={version:1,windows:[windowState]}
manager.windows.set('detached',{isDestroyed:()=>false,webContents:owner})
manager.commitAndPublish=async()=>{throw Error('Guard must run before persistent state is changed')}
browserRecordingCapture.arm(owner,guest,'off')
const before=JSON.stringify(manager.state)
await assert.rejects(manager.beginTearOff({sender:owner,senderFrame:frame},{sourceWindowId:'detached',tab,screenPoint:{x:1,y:1},grabOffset:{x:1,y:1}}),/Stop and save the recording before moving the last tab out of this window\./)
await assert.rejects(manager.moveTab({sourceWindowId:'detached',tabId:tab.id,targetWindowId:'main',screenPoint:{x:1,y:1}}),/Stop and save the recording before moving the last tab out of this window\./)
assert.equal(JSON.stringify(manager.state),before,'rejected last-tab moves preserve all window/tab state')
assert.equal(created,0,'reject before creating a provisional window')
assert.equal(transferred,0,'reject before moving the native page')
assert.deepEqual(await manager.moveTab({sourceWindowId:'detached',tabId:tab.id,targetWindowId:'detached'}),{targetWindowId:'detached'},'same-window reorder remains harmless')
assert.doesNotThrow(()=>manager.assertRecordingRendererSurvivesMove('main'),'the persistent main renderer can keep recording after transfer')
windowState.tabs.push({...tab,id:'retained-tab'})
assert.doesNotThrow(()=>manager.assertRecordingRendererSurvivesMove('detached'),'a retained original renderer can keep recording')
windowState.tabs.pop();browserRecordingCapture.cancel(owner.id)
assert.doesNotThrow(()=>manager.assertRecordingRendererSurvivesMove('detached'),'completed recording releases last-tab transfer restriction')
console.log('Utility recording last-tab guard: rejects before transfer side effects; main/retained owners remain movable')

const targetEvents: string[] = []
const positions: number[][] = []
const targetWindow = {
    webContents: { id: 100 },
    isDestroyed: () => false,
    isMinimized: () => false,
    setPosition: (x: number, y: number) => positions.push([x, y]),
    setIgnoreMouseEvents: () => {},
    show: () => targetEvents.push('show'),
    showInactive: () => targetEvents.push('showInactive'),
    moveTop: () => targetEvents.push('moveTop'),
    focus: () => targetEvents.push('focus')
}
const main = { isDestroyed: () => false, webContents: owner } as any
const detach = new AssistantUtilityWindowManager({ userDataPath: 'fixture-not-written', createWindow: () => { throw Error('unexpected window') }, getMainWindow: () => main, resolveChat: async () => null, isTrustedRenderer: () => true }) as any
detach.load = async () => {}
detach.ensureWindow = (id: string, options: unknown) => {
    assert.equal(options, undefined, 'prepare the final window rather than the provisional document')
    detach.windows.set(id, targetWindow)
    return targetWindow
}
let destinationReady!: () => void
let published!: () => void
const committed = new Promise<void>(resolve => { published = resolve })
detach.waitForDestination = () => new Promise<void>(resolve => { destinationReady = resolve })
detach.commitAndPublish = async () => { published() }
const event = { sender: owner, senderFrame: frame }
const drag = await detach.beginTearOff(event, { sourceWindowId: 'main', tab: { ...tab, workspace: 'files' }, screenPoint: { x: 100, y: 80 }, grabOffset: { x: 10, y: 5 } })
assert.deepEqual(targetEvents, [], 'preparing the target during the drag never shows it')
const drop = detach.finishTearOff(event, { sessionId: drag.sessionId, screenPoint: { x: 200, y: 160 } })
await committed
assert.equal(detach.state.windows[0].provisional, false)
assert.deepEqual(targetEvents, [], 'committing does not reveal the target before its tab is ready')
destinationReady()
assert.deepEqual(await drop, { committed: true, targetWindowId: drag.targetWindowId })
assert.deepEqual(positions.at(-1), [190, 155])
assert.deepEqual(targetEvents, ['show', 'focus'], 'the first and only reveal is the final workspace')
console.log('Utility tear-out readiness: hidden preparation, drop geometry, final-only reveal')
