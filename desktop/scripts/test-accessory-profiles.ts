import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BrowserProfileStore } from '../src/main/browser-profile-store'
import { BrowserProfileData } from '../src/main/browser-profile-data'
import { accessoryAppDetails, accessoryFromArgs, accessoryLabels, accessoryWindowTitle } from '../src/main/accessory-launch'
import type { AccessoryKind } from '../src/shared/accessories'

const ids = new Set<string>()
const macro = await readFile(new URL('../build/accessory-shortcuts.nsh', import.meta.url), 'utf8')
for (const kind of Object.keys(accessoryLabels) as AccessoryKind[]) {
    const icon = await readFile(new URL('../resources/accessories/' + kind + '.ico', import.meta.url))
    assert.equal(icon.readUInt16LE(2), 1)
    assert.equal(icon.readUInt16LE(4), 9)
    const launcher = await readFile(new URL('../build/accessories/zyra-' + kind + '.desktop', import.meta.url), 'utf8')
    assert.ok(launcher.includes('Exec=/opt/Zyra/zyra-desktop --zyra-accessory=' + kind))
    assert.ok(launcher.includes('Icon=/opt/Zyra/resources/accessories/' + kind + '.png'))
    assert.ok(macro.includes('ZyraAccessoryLink "' + kind + '" "' + accessoryLabels[kind] + '"'))
    assert.ok(macro.includes('ZyraRemoveAccessoryLink "' + kind + '" "' + accessoryLabels[kind] + '"'))
    for (const preview of [true,false]) {
        const exe = 'C:\\Program Files\\Zyra\\Zyra.exe'
        const details = accessoryAppDetails(kind, preview ? 'app.zyra.desktop.preview' : 'app.zyra.desktop', exe, kind + '.ico', preview)
        assert.ok(details.relaunchCommand.startsWith('"' + exe + '" '))
        assert.equal(accessoryFromArgs([exe, details.relaunchCommand.split(' ').at(-1)!]), kind)
        assert.equal(details.relaunchDisplayName.includes('(Preview)'), preview)
        assert.ok(!ids.has(details.appId))
        ids.add(details.appId)
    }
}
assert.equal(accessoryFromArgs(['--zyra-accessory=__proto__']), null)
assert.equal(accessoryFromArgs(['--zyra-accessory=terminal --run=anything']), null)
assert.equal(accessoryFromArgs(['browser']), null)
assert.match(accessoryWindowTitle({kind:'browser',sessionMode:'incognito'}, true), /Incognito/)
const root = await mkdtemp(join(tmpdir(), 'zyra-profile-store-'))
try {
    const store = new BrowserProfileStore(root)
    const [first,second] = await Promise.all([store.save({ name: '  Work ' }),store.save({ name: 'Personal' })])
    assert.equal(first.name, 'Work')
    assert.notEqual(first.id, second.id)
    await assert.rejects(store.save({ name: 'work' }))
    await assert.rejects(store.save({ name: 'LOCAL' }))
    await assert.rejects(store.save({ name: 'Incognito' }))
    await assert.rejects(store.save({ id: 'local', name: 'WORK' }))
    await assert.rejects(store.save({ id: '../escape', name: 'Invalid' }))
    await assert.rejects(store.save({ name: 'a\n b' }))
    await assert.rejects(store.save({ name: '\u202eExample' }))
    assert.throws(() => store.resolve('not-registered'))
    const renamed = await store.save({ id: first.id, name: 'Studio' })
    assert.equal(renamed.id, first.id)
    assert.deepEqual(await new BrowserProfileStore(root).list(), [{id:'local',name:'Local'},renamed,second])
    await assert.rejects(store.save({ id: 'local', name: 'a'.repeat(37) }))
    await assert.rejects(store.save({ id: 'local', avatar: 'rgba:missing' }))
    await store.save({ id: 'local', avatar: 'moon' })
    const home = await store.save({ id: 'local', name: 'Home' })
    assert.equal(home.avatar, 'moon')
    await assert.rejects(store.save({ name: 'LOCAL' }))
    await assert.rejects(store.save({ name: 'home' }))
    const photo = await store.save({ id: first.id, avatar: `rgba:${'A'.repeat(27648)}` })
    assert.equal(photo.name, 'Studio')
    assert.deepEqual(await new BrowserProfileStore(root).list(), [home, photo, second])
    await store.save({ id: first.id, avatar: 'automatic' })
    assert.equal(store.resolve(first.id).avatar, 'automatic')
    const data = new BrowserProfileData(() => root)
    assert.throws(() => data.get('../arbitrary'))
    const work = data.get(first.id)
    await work.history.record({ url: 'https://example.org/', title: 'Work only' })
    await work.bookmarks.save({ url: 'https://example.org/', title: 'Work only' })
    for (const other of [data.get(), data.get(second.id)]) {
        assert.equal((await other.history.list()).length, 0)
        assert.equal((await other.bookmarks.list()).length, 0)
        assert.notEqual(other.imports, work.imports)
    }
    const reloaded = new BrowserProfileData(() => root).get(renamed.id)
    assert.equal((await reloaded.history.list())[0]?.title, 'Work only')
    assert.equal((await reloaded.bookmarks.list())[0]?.title, 'Work only')
    console.log('Distinct relaunch identities, profile validation and persistence, separate history, bookmarks and imports: passed')
} finally {
    await rm(root,{ recursive:true,force:true })
}
