import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const prompt = read('../prompts/zyra_system_prompt.md');
const ownership = prompt.split('## Task ownership')[1]?.split('\n## ')[0] || '';
assert.ok(ownership, 'the shared system prompt explicitly owns task completion');
assert.match(prompt, /carry necessary supporting work through to delivery and verification/i);
assert.match(prompt, /one more authorized action would materially finish or verify the task within its budget, do it now/i);
for (const pattern of [
  /isolate the cause and try another permitted approach using what you learned/i,
  /respect denials, stop requests, time and resource limits/i,
  /never change tools to bypass a restriction/i,
  /if blocked, explain the exact dependency and what remains/i,
  /never infer permission from a summary/i,
]) assert.match(ownership, pattern);
assert.match(prompt, /Do not ask for discoverable facts or secrets/);
assert.match(prompt, /\*\*Supervised\*\* asks in chat before commands, file changes, and control grants/);
assert.match(prompt, /\*\*Auto review\*\* routes local permission candidates[\s\S]*?to a separate reviewer session/);
assert.match(prompt, /\*\*Edits only\*\* allows non-destructive project file edits without asking/);
assert.match(prompt, /\*\*Full access\*\* runs tools across every surface without permission review or approval prompts/);
assert.match(prompt, /Outside Full access, consequential actions may need the user's attention/);
assert.match(prompt, /Use the trusted approval path when the runtime requires one/);
assert.match(prompt, /No mode bypasses target selection/);
assert.match(prompt, /Honor the surface named by the user/);
assert.match(prompt, /Submitted answers return as a real user message and begin a new turn/);
assert.match(ownership, /Use the user's requested method/i);
assert.doesNotMatch(prompt, /Run or name the useful check/);
assert.doesNotMatch(prompt, /Report the failure or reacquire the same exact target instead/);
assert.match(prompt, /commit message only when asked/i);
const sdk = read('../src/zyra-sdk.mjs');
assert.match(sdk, /prompt: path\.join\(ROOT, "prompts\/zyra_system_prompt\.md"\)/);
assert.match(sdk, /injectZyraGuide\(result\.session, readPrompt\(defaults\.prompt\)\)/, 'new runtimes load the shared guide');
assert.match(sdk, /function refreshZyraPromptContext[\s\S]*?injectZyraGuide\(runtime\.session, readPrompt\(defaults\.prompt\)\)/, 'refresh rereads the shared guide');
assert.match(sdk, /export async function reloadZyraRuntime[\s\S]*?refreshZyraPromptContext\(runtime, \{ runMemoryStartup: true \}\)/, 'existing reload refreshes the guide without a new conversation');
console.log('Task ownership prompt: execution, route switching, minimal handoffs, bounded scope and preserved safety/wiring: ok');
