import assert from 'node:assert/strict'
import { browserDisplayUrl, isAuthenticationBrowserUrl, sanitizeBrowserPersistentUrl as clean } from '../src/shared/browser-url-sanitization.ts'
const base = 'https://example.test/results'
for (const key of ['code', 'id_token', 'login_hint', 'code_verifier', 'session_state', 'authCode', 'error_description', 'SAMLResponse', 'code_challenge']) {
    assert.equal(clean(`${base}?q=ok&${key}=fixture#fragment`), base, key)
}
assert.equal(clean('https://user:fixture@example.test/results?q=ok#fragment'), `${base}?q=ok`)
assert.equal(clean('file:///fixture'), null)
for (const suffix of ['#code=fixture', '#/return?token=fixture', '#?id_token=fixture', '#authCode=fixture', '#session_state=fixture']) {
    assert.ok(isAuthenticationBrowserUrl(base + suffix), suffix)
    assert.equal(browserDisplayUrl(base + suffix, false), 'https://example.test')
}
for (const suffix of ['?q=public#section', '#/playlists/123', '#chapter-1', '?v=PublicVideoId&t=15']) {
    assert.equal(browserDisplayUrl(base + suffix, false), base + suffix)
}
