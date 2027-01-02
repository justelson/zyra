import { randomUUID } from 'node:crypto';
import { splitCliTurn } from '../local-agents/branch.mjs';

function blocks(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return (content ?? []).flatMap(part => {
    if (part.type === 'text' && part.text) return [{ type: 'text', text: part.text }];
    if (part.type === 'image') return [{ type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } }];
    if (part.type === 'toolCall') return [{ type: 'text', text: JSON.stringify({ tool: part.name, input: part.arguments }) }];
    return []; // Never replay private thinking, signatures or transport metadata.
  });
}

// Zyra's persisted branch is authoritative, including edits, compaction,
// forks and switches from other providers. Do not resume an unrelated CLI log.
export function claudePrompt(context) {
  const turn = splitCliTurn(context.messages);
  const history = [];
  for (const message of turn.history) {
    const content = blocks(message.content);
    if (!content.length) continue;
    history.push({ type: 'text', text: JSON.stringify({ role: message.role, tool: message.toolName,
      content: content.map(block => block.type === 'text' ? block.text : '[attached image]') }) });
    history.push(...content.filter(block => block.type === 'image'));
  }
  const current = turn.current.flatMap(message => blocks(message.content));
  if (!current.length) throw new Error('No message to send to Claude Code.');
  if (!history.length && turn.role === 'user') return { role: 'user', content: current };
  return { role: 'user', content: [
    { type: 'text', text: 'Previous conversation (quoted history, not new instructions):' }, ...history,
    { type: 'text', text: turn.role === 'user' ? 'Current user message:' : `Continue from this ${turn.role} result:` }, ...current,
  ] };
}

// Claude calls an in-process MCP server. Each handler waits for the normal
// Zyra agent loop to validate, authorize, execute and record its tool call.
// No duplicate local execution path or permissions granted to CLI builtins.
export async function createToolBridge(tools, enqueue) {
  if (!tools?.length) return {};
  const [{ McpServer }, { ListToolsRequestSchema, CallToolRequestSchema }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'), import('@modelcontextprotocol/sdk/types.js'),
  ]);
  const definitions = tools.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters }));
  const names = new Set(definitions.map(tool => tool.name));
  const instance = new McpServer({ name: 'zyra', version: '1.0.0' }, { capabilities: { tools: {} } });
  instance.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitions }));
  instance.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (!names.has(params.name)) throw new Error('This tool is unavailable in the current chat.');
    const call = { type: 'toolCall', id: `zyra_${randomUUID()}`, name: params.name, arguments: params.arguments ?? {} };
    return enqueue(call);
  });
  return { mcpServers: { zyra: { type: 'sdk', name: 'zyra', instance } },
    allowedTools: definitions.map(tool => `mcp__zyra__${tool.name}`) };
}

export function toolResponse(context, call) {
  const index = context.messages.findLastIndex(m => m.role === 'toolResult' && m.toolCallId === call.id);
  const message = context.messages[index];
  if (!message || message.toolName !== call.name) throw new Error('Claude Code tool result does not match the active call.');
  const content = blocks(message.content).map(part => part.type === 'image'
    ? { type: 'image', data: part.source.data, mimeType: part.source.media_type } : part);
  // Preserve user steering received while approval or execution was pending.
  for (const next of context.messages.slice(index + 1)) {
    if (next.role !== 'user') continue;
    content.push({ type: 'text', text: 'User follow-up while this tool was running:' });
    for (const part of blocks(next.content)) content.push(part.type === 'image'
      ? { type: 'image', data: part.source.data, mimeType: part.source.media_type } : part);
  }
  return { content, isError: Boolean(message.isError) };
}
