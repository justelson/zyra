import assert from 'node:assert/strict'
import { BrowserDraftMove } from '../src/main/browser-draft-move'
import { BROWSER_VIEW_IPC } from '../src/shared/browser-view'

const reader = { tabId:'browser:example', threadId:'accessory:source', sessionMode:'incognito' as const }
const destination = { ...reader, threadId:'accessory:target' }
const draft = { address:'', search:' typed but never submitted ' }
let resumes = 0
let token = ''
const moves: unknown[] = []
const source = { send(channel:string, key:string, target:unknown) { assert.equal(channel,BROWSER_VIEW_IPC.readDraft); assert.deepEqual(target, reader); token=key } } as Electron.WebFrameMain
const recipient = { send: (...args:unknown[])=>{ moves.push(args) }, isDestroyed:()=>false, detached:false } as Electron.WebFrameMain
const event = (frame=source) => ({ senderFrame: frame, sender: { mainFrame:frame } }) as Electron.IpcMainEvent
const create = () => new BrowserDraftMove(source, recipient, () => resumes++)
const a = create()
a.collect(reader)
assert.ok(token)
a.reply(event(recipient),token,draft)
a.reply(event(),'wrong',draft)
assert.ok(a.waiting)
a.reply(event(),token,draft)
a.reply(event(),token,{search:'replayed'})
assert.equal(resumes,1)
a.deliver(recipient, destination)
a.deliver(recipient, destination)
assert.deepEqual(moves,[[BROWSER_VIEW_IPC.moveDraft,destination,draft]])
const b = create()
b.collect(reader); b.reply(event(),token,draft); b.deliver(source,destination)
const c = create()
c.collect(reader); c.dispose(); c.reply(event(),token,draft); c.deliver(recipient,destination)
const d = create()
d.collect(reader); d.reply(event(),token,{address:'a'.repeat(65537)}); d.deliver(recipient,destination)
assert.equal(moves.length,1,'replacement, cancelled and oversized moves are dropped')
console.log('Browser draft moves: single-use, exact source and destination, private mode, blank edit, cancellation, bounds: ok')
