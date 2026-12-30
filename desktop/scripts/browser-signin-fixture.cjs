const { app, BrowserWindow, session } = require('electron')
const { createServer } = require('node:http')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { BrowserPopupManager } = require('../src/main/browser-popup-manager')
const { sanitizeBrowserPersistentUrl } = require('../src/shared/browser-url-sanitization')

async function serve(handler) {
    const server = createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html')
        res.setHeader('Cache-Control', 'no-store')
        handler(req, res)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${server.address().port}`
}
async function until(label, check) {
    for (let i = 0; i < 150; i++) {
        if (await check()) return
        await delay(40)
    }
    throw Error(label)
}
async function run() {
    let submissions = 0
    const site = await serve((req, res) => res.end(`<body>Site<script>
        window.result = 'pending'
        window.start = path => { window.child = open('${provider}' + path, 'fixture', 'popup,width=500,height=500') }
        onmessage = e => { if(e.origin === location.origin && e.source === child) result = e.data }
        if(opener) { opener.postMessage(location.search.includes('error=') ? 'refused' : 'returned', location.origin); close() }
    </script>`))
    const provider = await serve((req, res) => {
        if (req.method === 'POST') {
            submissions++
            let body = ''
            req.on('data', chunk => { body += chunk })
            req.on('end', () => {
                if (!/^user=[AB]&field=sample$/.test(body)) return res.writeHead(403).end('Failed')
                res.writeHead(303, { Location: `${site}/callback?code=fixture&state=sample#fragment`, 'Set-Cookie': `choice=${body[5]}; Path=/` }).end()
            })
        } else if (req.url === '/deny') {
            res.writeHead(302, { Location: `${site}/callback?error=access_denied` }).end()
        } else res.end(`<button id="mount" onclick="this.replaceWith(template.content.cloneNode(true))">Continue</button>
            <template id="template"><form method="post"><input name="user" autocomplete="username">
            <input name="field" type="password" autocomplete="current-password"><button>Submit</button></form></template>`)
    })
    global.allowed = new Set([site, provider])
    const make = partition => {
        const ses = session.fromPartition(partition)
        ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !global.allowed.has(new URL(details.url).origin) }))
        return new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true } })
    }
    const owner = make('first'), other = make('second')
    const page = owner.webContents
    let shell
    const manager = new BrowserPopupManager({ createShellWindow: () => (shell = make('chrome')), requestTab: () => assert.fail('unexpected tab') })
    manager.registerGuest(owner, page, page.id)
    await other.loadURL(site)
    async function submit(contents, choice, value) {
        const before = submissions
        const js = code => contents.executeJavaScript(code)
        await until('dynamic form', () => js('!!document.querySelector("#mount")'))
        assert.ok(await js(`mount.click(); var [u,p] = document.forms[0].elements; u.focus();
            u.autocomplete==='username' && p.autocomplete==='current-password' && p.type==='password' && p.offsetWidth>0`))
        await contents.insertText(choice)
        // Chromium does not perform a default insertion for an untrusted paste.
        assert.ok(await js(`p.focus(); var data = new DataTransfer(); data.setData('text/plain','${value}');
            p.addEventListener('paste', e => {e.preventDefault(); document.execCommand('insertText',false,e.clipboardData.getData('text/plain'))});
            p.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
            p.value==='${value}' && u.value==='${choice}'`))
        assert.equal(submissions, before)
        await js('document.querySelector("form button").click()')
    }
    await page.loadURL(provider + '/login')
    await submit(page, 'A', 'invalid')
    await until('failed login', () => page.executeJavaScript('document.body?.innerText==="Failed"'))
    await page.loadURL(provider + '/login')
    await submit(page, 'A', 'sample')
    await until('same-tab callback', () => page.getURL().startsWith(site + '/callback?code=') && !page.isLoading())
    assert.equal(sanitizeBrowserPersistentUrl(page.getURL()), site + '/callback')
    assert.equal(await page.executeJavaScript('document.cookie'), 'choice=A')
    console.log('PASS dynamic form, failure, same-tab redirect and persistent URL')
    await page.loadURL(site)
    for (const outcome of ['pending', 'refused', 'returned']) {
        shell = null
        await page.executeJavaScript(`result='pending'; start('/login')`, true)
        await until('managed popup', () => shell?.contentView.children.length)
        const popup = shell.contentView.children[0].webContents
        assert.equal(popup.session, page.session)
        await until('provider', () => popup.getURL() === provider + '/login' && !popup.isLoading())
        assert.ok(await popup.executeJavaScript('!!opener && document.cookie==="choice=A"'))
        if (outcome === 'pending') await popup.executeJavaScript('close()')
        else if (outcome === 'refused') await popup.executeJavaScript('location.replace("/deny")')
        else await submit(popup, 'B', 'sample')
        await until('popup cleanup', () => shell.isDestroyed() && popup.isDestroyed())
        await until('opener outcome', () => page.executeJavaScript(`result==='${outcome}' && child.closed`))
        assert.equal(await page.executeJavaScript('document.cookie'), outcome === 'returned' ? 'choice=B' : 'choice=A')
        assert.ok(await other.webContents.executeJavaScript('!document.cookie && result==="pending"'))
        console.log('PASS popup closed, opener:', outcome, 'isolated control')
    }
}
app.whenReady().then(run).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
