import assert from 'node:assert/strict'
import { siteOrigin, rankSites, shortcutList, parseShortcuts, movePin, pinSite, removeSite } from '../src/renderer/src/pages/accessories/browser-shortcuts'

const now = Date.UTC(2026, 6, 20)
const sites = ['a','b','c','d','e','f'].map(letter => `https://${letter}.test`)
const visit = (url:string, visitCount:number, days=0) => ({url,visitCount,lastVisitedAt:new Date(now-days*86400000).toISOString()})
const history = [visit(sites[0]+'/article?q=1',4),visit(sites[0]+'/video',3),visit(sites[5],9,60),visit(sites[1],6),visit(sites[2],5),visit(sites[3],4),visit(sites[4],3)]
assert.equal(siteOrigin('https://a.test/page?key=secret#tab'),sites[0])
for(const url of ['file:///x','javascript:alert(1)','data:text/plain,x','http://user:pass@host','not a url']) assert.equal(siteOrigin(url),null)
const ranked = rankSites(history,now)
assert.deepEqual(ranked.slice(0,4),sites.slice(0,4))
const empty = parseShortcuts('bad json')
assert.deepEqual(shortcutList(empty,[]),[])
assert.deepEqual(shortcutList(empty,ranked),sites.slice(0,4))
const some = pinSite(empty,sites[3])
assert.deepEqual(shortcutList(some,ranked),[sites[3],...sites.slice(0,3)])
assert.deepEqual(shortcutList(removeSite(some,sites[0]),ranked),[sites[3],sites[1],sites[2],sites[4]])
const many = sites.reduce(pinSite,empty)
assert.deepEqual(shortcutList(many,ranked),sites.slice(0,4))
const expanded = {...many,expanded:true}
assert.deepEqual(shortcutList(parseShortcuts(JSON.stringify(expanded)),ranked),sites)
assert.deepEqual(movePin(sites,0,3),[sites[1],sites[2],sites[3],sites[0],sites[4],sites[5]])
assert.deepEqual(parseShortcuts(JSON.stringify({pins:['javascript:x',sites[0],sites[0]]})).pins,[sites[0]])
console.log('Browser shortcuts: frequency, recency, safe origins, pin priority, dismissal, expansion, reorder and persistence passed')
