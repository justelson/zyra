async function probe(context) {
  const methods = ['proxy.settings.get', 'proxy.settings.set', 'proxy.settings.clear',
    'proxy.settings.onChange.addListener', 'privacy.network.webRTCIPHandlingPolicy.set',
    'cookies.get', 'notifications.create', 'webRequest.onAuthRequired.addListener',
    'tabs.create', 'tabs.remove', 'tabs.move', 'tabs.onActivated.addListener', 'windows.getAll',
    'action.onClicked.addListener', 'permissions.request', 'scripting.executeScript',
    'declarativeNetRequest.updateDynamicRules']
  const report = { context, methods: Object.fromEntries(methods.map(path => [path,
    typeof path.split('.').reduce((obj, key) => obj?.[key], chrome) === 'function'])) }
  for (const name of ['local', 'session', 'sync']) {
    const area = chrome.storage?.[name]
    if (!area) { report[name] = 'absent'; continue }
    try {
      await area.set({ marker: context })
      report[name] = (await area.get('marker')).marker === context ? 'roundtrip' : 'mismatch'
    } catch (error) { report[name] = error.message }
  }
  if (chrome.action) {
    try {
      await chrome.action.setBadgeText({ text:'QA' })
      report.badge = (await chrome.action.getBadgeText({})) === 'QA' ? 'roundtrip' : 'mismatch'
      await chrome.action.setPopup({ popup:'alternate.html' })
      report.popup = (await chrome.action.getPopup({}))?.endsWith('/alternate.html') ? 'roundtrip' : 'mismatch'
    } catch { report.actionFailed = true }
  }
  if (chrome.tabs?.query) {
    report.tabs = (await chrome.tabs.query({})).map(({ url, id, index, active, windowId }) =>
      ({ url, id, index, active, windowId }))
  }
  return report
}
