const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { FIXTURE_ROOT: root, FIXTURE_CASE: scenario } = process.env
app.setPath('userData', root)
app.disableHardwareAcceleration()
const hits = []
const server = createServer((req, res) => {
  hits.push(req.url)
  res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' })
  res.end(req.url)
})
const windows = []
async function open(url, partition = session.defaultSession) {
  const win = new BrowserWindow({ show: false, focusable:false, webPreferences: { sandbox: true, contextIsolation:true, session: partition } })
  windows.push(win)
  await win.loadURL(url)
  return win.webContents
}
async function main() {
  console.log(scenario, process.versions.electron)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const capabilities = ['capabilities', 'ungranted'].includes(scenario)
  const dir = join(root, 'extension')
  fs.mkdirSync(dir)
  for (const file of ['worker.js', 'probe.js', 'popup.js', 'popup.html']) {
    fs.copyFileSync(join(__dirname, file), join(dir, file))
  }
  fs.writeFileSync(join(dir,'alternate.html'), '<title>Alternate action</title>')
  const workerRules = scenario === 'worker-requests'
  const permissions = ['declarativeNetRequest']
  if (capabilities) permissions.push('tabs', 'proxy', 'privacy', 'cookies', 'notifications', 'webRequest', 'webRequestAuthProvider')
  if (scenario === 'capabilities') permissions.push('storage', 'scripting', 'activeTab')
  fs.writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Synthetic compatibility', version: '1', permissions,
    host_permissions: ['http://127.0.0.1/*'], action: { default_popup: 'popup.html' },
    background: capabilities || workerRules ? { service_worker: 'worker.js' } : undefined
  }))
  const ext = await session.defaultSession.extensions.loadExtension(dir)
  const page = scenario === 'rules' ? null : await open(`${origin}/page`)
  const popup = await open(`chrome-extension://${ext.id}/popup.html`)
  if (capabilities) {
    const reports = await popup.executeJavaScript('compare()')
    console.log(JSON.stringify(reports))
    assert.deepEqual(reports.map(r => r?.context), ['worker', 'popup'])
    for (const report of reports) {
      assert.ok(report.tabs.some(tab => tab.url === page.getURL()))
      for (const key of ['local', 'session']) assert.equal(report[key], scenario === 'capabilities' ? 'roundtrip' : 'absent')
      if (scenario === 'ungranted') assert.notEqual(report.sync, 'roundtrip')
    }
    if (scenario === 'capabilities') {
      const applied = await popup.executeJavaScript(`(async()=>{
        const [tab] = (await chrome.tabs.query({})).filter(tab => tab.url === '${origin}/page')
        await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{document.body.dataset.applied='fixture'}})
        return true
      })()`)
      assert.equal(applied,true)
      assert.equal(await page.executeJavaScript('document.body.dataset.applied'),'fixture')
      console.log('PASS: script affected the requested synthetic tab')
    }
    return
  }
  const isolated = page && await open(`${origin}/second`,session.fromPartition('persist:unaffected'))
  async function request(path, source = page) {
    const count = hits.filter(url => url === path).length
    const body = await source.executeJavaScript(`fetch('${path}').then(r => r.text(), () => null)`)
    const delta = hits.filter(url => url === path).length - count
    console.log({ path, body, delta })
    return { body, delta }
  }
  const allowed = { body: '/target', delta: 1 }
  if (page) assert.deepEqual(await request('/target'), allowed)
  let filtered
  for (const enabled of [true, false]) {
    console.log('update', enabled)
    const ids = await popup.executeJavaScript(workerRules
      ? `chrome.runtime.sendMessage({op:'rule',enabled:${enabled},origin:'${origin}'})`
      : `rule(${enabled}, '${origin}')`)
    console.log('readback', ids)
    assert.deepEqual(ids, enabled ? [1] : [])
    if (page && enabled) {
      filtered = await request('/target')
      assert.deepEqual(await request('/target', isolated), allowed, 'separate persistent session stays unaffected')
      assert.deepEqual(await request('/control'), { body: '/control', delta: 1 })
    }
  }
  if (page) {
    assert.deepEqual(await request('/target'), allowed)
    assert.deepEqual(filtered, { body: null, delta: 0 }, 'DNR must prevent server arrival')
  }
}
app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
})
