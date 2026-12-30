import assert from 'node:assert/strict'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import type { SitePrompt } from '../../src/shared/browser-site-access'

/** Loopback relying party. Only the virtual device owns private keys. No platform enrollment or OS prompts. */
export async function verifyTestPasskeys(page: WebContents, prompt: () => SitePrompt | undefined, click: (label: string) => Promise<void>) {
    const origin = new URL(page.getURL()).origin
    assert.equal(new URL(origin).hostname, 'localhost')
    const debug = page.debugger
    debug.attach('1.3')
    try {
        await debug.sendCommand('WebAuthn.enable')
        await debug.sendCommand('WebAuthn.addVirtualAuthenticator', { options: {
            protocol: 'ctap2', transport: 'usb', hasResidentKey: true, hasUserVerification: true,
            automaticPresenceSimulation: true, isUserVerified: true
        } })
        await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
        const users = new Map<string, { name: string; key: ReturnType<typeof createPublicKey> }>()
        for (const name of ['Fixture A','Fixture B']) {
            const challenge = randomBytes(32).toString('base64url')
            const registered = await page.executeJavaScript(`(async () => {
                const credential = await navigator.credentials.create({publicKey: {
                    challenge: new TextEncoder().encode('${challenge}'), rp: {id:'localhost',name:'Local fixture'},
                    user: {id: new TextEncoder().encode('${name}'), name:'${name}', displayName:'${name}'},
                    pubKeyCredParams:[{type:'public-key',alg:-7}], timeout:5000,
                    authenticatorSelection:{residentKey:'required',userVerification:'required'}
                }})
                return {id:credential.id, key:Array.from(new Uint8Array(credential.response.getPublicKey()))}
            })()`, true)
            users.set(registered.id, { name, key: createPublicKey({ key: Buffer.from(registered.key), format:'der', type:'spki' }) })
        }
        assert.equal(users.size, 2)
        const authenticate = async (allowList: boolean, staleId?: string) => {
            const challenge = randomBytes(32)
            const assertion = page.executeJavaScript(`(async () => {
                const credential = await navigator.credentials.get({publicKey:{
                    challenge: new Uint8Array([${[...challenge]}]), rpId:'localhost',userVerification:'required',timeout:8000,
                    allowCredentials:${allowList ? `[{ type:'public-key', id: new Uint8Array([${[...Buffer.from([...users.keys()][1], 'base64url')]}]) }]` : '[]'}
                }})
                const bytes = input => Array.from(new Uint8Array(input))
                const response = credential.response
                return {id:credential.id, data:bytes(response.clientDataJSON), auth:bytes(response.authenticatorData), signature:bytes(response.signature)}
            })()`,true)
            let settled = false
            void assertion.then(() => { settled = true }, () => { settled = true })
            let picker = false
            for (let i=0; i<160 && !settled; i++) {
                const candidate = prompt()
                if (candidate?.kind === 'passkey' && candidate.id !== staleId) {
                    picker = true
                    await delay(80) // allow chrome to replace a retired picker before querying the new buttons
                    await click('Fixture B')
                    break
                }
                await delay(40)
            }
            const { id, data, auth, signature } = await assertion
            const client = JSON.parse(Buffer.from(data).toString())
            const user = users.get(id)
            assert.ok(user)
            assert.equal(client.type, 'webauthn.get')
            assert.equal(client.challenge, challenge.toString('base64url'))
            assert.equal(client.origin, origin)
            const hash = (value: Buffer | string) => createHash('sha256').update(value).digest()
            assert.ok(Buffer.from(auth).subarray(0,32).equals(hash('localhost')))
            assert.equal(auth[32] & 5, 5, 'presence and verification flags')
            assert.ok(verify('sha256', Buffer.concat([Buffer.from(auth),hash(Buffer.from(data))]), user.key, Buffer.from(signature)))
            if (allowList || picker) assert.equal(user.name, 'Fixture B')
            return picker
        }
        await authenticate(true)
        const cancelled = page.executeJavaScript(`(async () => {
            window.abortWebAuthn = new AbortController()
            try {
                await navigator.credentials.get({ signal:abortWebAuthn.signal,publicKey:{challenge:crypto.getRandomValues(new Uint8Array(32)),rpId:'localhost',userVerification:'required',timeout:8000}})
                return 'unexpected'
            } catch (error) { return error.name }
        })()`, true)
        for (let i=0;i<120 && !prompt();i++) await delay(25)
        const abortPrompt = prompt()
        assert.equal(abortPrompt?.kind,'passkey')
        await page.executeJavaScript('abortWebAuthn.abort()')
        assert.equal(await cancelled,'AbortError')
        await delay(300)
        console.log('WebAuthn abort, native callback cancellation observed:', !prompt())
        const picker = await authenticate(false,abortPrompt?.id)
        assert.ok(picker, 'two discoverable credentials require a real choice on this runtime')
        console.log(`PASS: virtual CTAP2 registration and verified localhost assertions; discoverable selection: ${picker ? 'Electron picker → second credential' : 'virtual authenticator, no Electron picker'}`)
    } finally {
        if (debug.isAttached()) { await debug.sendCommand('WebAuthn.disable'); debug.detach() }
    }
}
