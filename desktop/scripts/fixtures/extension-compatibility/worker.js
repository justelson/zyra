importScripts('probe.js', 'popup.js')
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return
  if (message?.op === 'rule' && /^http:\/\/127\.0\.0\.1:\d+$/.test(message.origin)) {
    rule(message.enabled, message.origin).then(reply, () => reply({error:'worker rules unavailable'}))
    return true
  }
  if (message !== 'probe') return
  probe('worker').then(reply, error => reply({ error: error.message }))
  return true
})
