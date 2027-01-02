import assert from 'node:assert/strict'
import { memorySummarySections } from '../src/renderer/src/pages/settings/memory-summary'

const content = [
    'v1', '# Memory', '## Projects', '- [cwd: /lab/maps] **Orchard** map [source: rollout_summaries/one.md]', '## Preferences:', '* Keep it short.',
    '## Other', 'Hidden from the summary', '## ABOUT YOU', 'Designer', '## Decisions', '1. Use `km`.',
    '## Recent memories', '• Planned a review.', '```md', '## About you', 'Not a fact', '```',
    '## Projects', 'Another map', '## Preferences', '', '## Unknown', 'Unknown detail'
].join('\r\n')
assert.deepEqual(memorySummarySections(content), [
    { title: 'About you', items: [{ text: 'Designer' }] },
    { title: 'Preferences', items: [{ text: 'Keep it short.' }] },
    { title: 'Projects', items: [{ text: 'Orchard map', folder: '/lab/maps' }, { text: 'Another map' }] },
    { title: 'Decisions', items: [{ text: 'Use km.' }] },
    { title: 'Recent memories', items: [{ text: 'Planned a review.' }] }
])
for (const raw of ['', 'v1\n## Zyra Memory\nNothing yet', 'v1\n## Projects\n- ', content.replace('v1', 'v2'), '## About you\nA']) {
    assert.deepEqual(memorySummarySections(raw), [])
}
console.log('PASS: v1 memory summary sections, ordering, fenced text, repeated, absent and unknown headings')
