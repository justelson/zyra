import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mock } from 'bun:test'

let dialogSelection: string[] = []
let dialogCalls = 0

mock.module('electron', () => ({
    dialog: {
        showOpenDialog: async () => {
            dialogCalls += 1
            return { canceled: dialogSelection.length === 0, filePaths: dialogSelection }
        }
    },
    nativeImage: {
        createEmpty: () => ({ isEmpty: () => true }),
        createFromPath: () => ({ isEmpty: () => true }),
        createThumbnailFromPath: async () => ({ isEmpty: () => true })
    },
    net: {
        fetch: async (input: string | Request) => {
            const bytes = await readFile(fileURLToPath(String(input)))
            return new Response(new Uint8Array(bytes), { status: 200 })
        }
    },
    protocol: { handle: () => undefined }
}))
mock.module('electron-log', () => ({ default: { error: () => undefined } }))

const {
    authorizeBrowserLocalAddress,
    authorizeBrowserLocalFile,
    chooseBrowserLocalFile,
    ensureBrowserLocalFileProtocol,
    getBrowserLocalFilePresentation,
    isAuthorizedBrowserLocalFileUrl,
    revokeBrowserLocalFilesForTab
} = await import('../src/main/browser-local-file-service')

type ProtocolHandler = (request: Request) => Promise<Response> | Response
let handler: ProtocolHandler | null = null
let registrations = 0
const browserSession = {
    protocol: {
        handle: (scheme: string, nextHandler: ProtocolHandler) => {
            assert.equal(scheme, 'zyra-local')
            registrations += 1
            handler = nextHandler
        }
    }
} as Electron.Session

const { parseBrowserLocalAddress } = await import('../src/main/browser-local-address')
const windowsPath = 'C:\\example folder\\a #1.HTM'
for (const address of [windowsPath, ` "${windowsPath}" `, `'${windowsPath}'`, 'C:/example folder/a #1.HTM',
    'file:///C:/example%20folder/a%20%231.HTM']) {
    assert.equal(parseBrowserLocalAddress(address), windowsPath)
}
for (const address of [
    null, 123, '', 'relative.html', 'C:relative.html', '/page.html', 'C:/folder', 'C:/page.txt', 'C:/page.html.exe',
    '//host/share/a.html', '\\\\?\\C:\\a.html', '\\\\.\\pipe\\a.html', 'file://host/share/a.html', 'file:////host/a.html',
    'file://localhost/C:/a.html', 'file:///C:/a.html?x', 'file:///C:/a.html#x', 'file:///C:/bad%a.html',
    'file:///C:/a%2fb.html', 'file:///C:/a%5cb.html', 'file:///C:/%2e%2e/a.html', 'file:///C:/a%00.html',
    'C:/a.txt:stream.html', 'C:/NUL.html', 'C:/COM1/a.html', 'C:/con .html', 'C:/dir./a.html', 'C:/../private.html',
    'C:/.ssh/a.html', 'C:/secrets/a.html', 'C:/.env.local.html', 'file:///C:/.%61ws/a.html', 'C:/a\nb.html',
    '"C:/page.html', 'zyra-local://file/key/a.html', 'https://host/a.html'
]) assert.equal(parseBrowserLocalAddress(address), null)

// The address bar rejects aliases, including the Windows runner's short TEMP path.
const tempRoot = await mkdtemp(join(await realpath(tmpdir()), 'zyra-browser-local-file-'))
try {
    const htmlPath = join(tempRoot, 'safe page.html')
    const executablePath = join(tempRoot, 'unsafe.exe')
    const html = '<!doctype html><title>Safe local page</title><script>fetch("https://attacker.example")</script><h1>Local</h1>'
    await Promise.all([
        writeFile(htmlPath, html, 'utf8'),
        writeFile(executablePath, 'not executable test data', 'utf8')
    ])

    ensureBrowserLocalFileProtocol(browserSession)
    ensureBrowserLocalFileProtocol(browserSession)
    assert.equal(registrations, 1, 'a Browser session installs one private local-file handler')
    assert.ok(handler)

    const selection = await authorizeBrowserLocalFile(browserSession, 'browser:one', htmlPath)
    assert.match(selection.url, /^zyra-local:\/\/file\/[A-Za-z0-9_-]{32}\/safe%20page\.html$/)
    assert.equal(selection.displayAddress, 'Local file · safe page.html')
    assert.equal(selection.url.includes(encodeURIComponent(await realpath(tempRoot))), false, 'the capability URL never contains its directory')
    assert.equal(selection.url.includes(tempRoot.replaceAll('\\', '/')), false, 'the capability URL never contains a raw disk path')
    assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:one', selection.url), true)
    assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:one', `${selection.url}#section`), true, 'same-document anchors retain access')
    assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:two', selection.url), false, 'capabilities stay bound to one tab')
    assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:one', `file://${htmlPath}`), false, 'raw file URLs never become authorized')
    assert.deepEqual(getBrowserLocalFilePresentation(browserSession, 'browser:one', selection.url), {
        displayAddress: 'Local file · safe page.html',
        fileName: 'safe page.html'
    })

    const response = await handler!(new Request(selection.url))
    assert.equal(response.status, 200)
    assert.equal(await response.text(), html)
    assert.equal(response.headers.get('content-type'), 'text/html')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    const policy = response.headers.get('content-security-policy') || ''
    assert.equal(policy.split(';').map(value => value.trim()).find(value => value.startsWith('frame-ancestors ')), 'frame-ancestors file:', 'only the packaged file-origin renderer may frame a passive local document')
    for (const directive of [
        'sandbox',
        "default-src 'none'",
        'frame-ancestors file:',
        "script-src 'none'",
        "connect-src 'none'",
        "form-action 'none'"
    ]) assert.equal(policy.includes(directive), true, `local Browser HTML includes ${directive}`)

    const rejectedMethod = await handler!(new Request(selection.url, { method: 'POST' }))
    assert.equal(rejectedMethod.status, 405)
    assert.equal(rejectedMethod.headers.get('allow'), 'GET, HEAD')
    const unknownCapability = await handler!(new Request('zyra-local://file/not-a-capability/safe%20page.html'))
    assert.equal(unknownCapability.status, 404)
    const alteredPath = await handler!(new Request(selection.url.replace('safe%20page.html', 'other.html')))
    assert.equal(alteredPath.status, 404, 'a valid token cannot be reused for another path')

    await assert.rejects(
        () => authorizeBrowserLocalFile(browserSession, 'browser:one', executablePath),
        /cannot preview this file type safely/
    )
    await assert.rejects(
        () => authorizeBrowserLocalFile(browserSession, 'browser:one', tempRoot),
        /Choose a file, not a folder/
    )

    if (process.platform === 'win32') {
        const tabId = 'browser:address'
        const open = (address: string) => authorizeBrowserLocalAddress(browserSession, tabId, address, () => true)
        const submitted = await open(htmlPath)
        for (const address of [`"${htmlPath}"`, `'${htmlPath}'`, htmlPath.replaceAll('\\', '/'), pathToFileURL(htmlPath).href]) {
            assert.deepEqual(await open(address), submitted, 'all address variants reuse one grant in this tab')
        }
        assert.equal(dialogCalls, 0)
        assert.notEqual(submitted.url, selection.url)
        assert.equal(submitted.displayAddress, selection.displayAddress)
        assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:one', submitted.url), false)
        const served = await handler!(new Request(submitted.url))
        assert.equal(await served.text(), html)
        assert.equal(served.headers.get('content-security-policy'), policy)
        await assert.rejects(() => authorizeBrowserLocalAddress(browserSession, tabId, htmlPath, () => false), /no longer/)
        const folder = join(tempRoot, 'folder.html')
        await mkdir(folder)
        for (const invalid of [executablePath, folder, join(tempRoot, 'missing.html')]) {
            await assert.rejects(() => open(invalid), (error: Error) => !error.message.includes(tempRoot) && /HTML/.test(error.message))
        }

        const original = join(tempRoot, 'original')
        await mkdir(original)
        await writeFile(join(original, 'index.html'), html)
        const beforeSwap = await open(join(original, 'index.html'))
        const moved = join(tempRoot, 'moved')
        await rename(original, moved)
        await symlink(moved, original, 'junction')
        await assert.rejects(() => open(join(original, 'index.html')), /HTML/)
        assert.equal((await handler!(new Request(beforeSwap.url))).status, 404, 'reload must not follow a replacement junction')
        revokeBrowserLocalFilesForTab(browserSession, tabId)
        assert.equal((await handler!(new Request(submitted.url))).status, 404)
    }

    dialogSelection = [htmlPath]
    const picked = await chooseBrowserLocalFile({} as Electron.BrowserWindow, browserSession, 'browser:picker')
    assert.equal(dialogCalls, 1)
    assert.equal(picked?.fileName, 'safe page.html', 'the native picker remains available')

    revokeBrowserLocalFilesForTab(browserSession, 'browser:one')
    assert.equal(isAuthorizedBrowserLocalFileUrl(browserSession, 'browser:one', selection.url), false)
    assert.equal((await handler!(new Request(selection.url))).status, 404)
} finally {
    await rm(tempRoot, { recursive: true, force: true })
}

console.log('Browser local-file capability isolation and sandboxing: ok')
