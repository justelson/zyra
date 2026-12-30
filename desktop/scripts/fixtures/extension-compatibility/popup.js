async function compare() {
  const worker = await chrome.runtime.sendMessage('probe')
  return [worker, await probe('popup')]
}

async function rule(enabled, origin) {
  const dnr = chrome.declarativeNetRequest
  const block = { id: 1, priority: 1, action: { type: 'block' },
    condition: { urlFilter: `|${origin}/target|`, resourceTypes: ['xmlhttprequest'] } }
  await dnr.updateDynamicRules({ removeRuleIds: [1], addRules: enabled ? [block] : [] })
  return (await dnr.getDynamicRules()).map(item => item.id)
}
