// Pure, turn-local ranking. Neither hits nor mode decisions live past this search.
import path from 'node:path';

const stop = new Set(`a an and are as at be been but by can could did do does for from had has have help
here how i if in into is it its just let like look me my of on or our please should so some tell than that
the their them then there these they this to up us was we were what when where which who why will with
would you your about again also check find need now really recall remember show want`.split(/\s+/));
const token = /[\p{L}\p{N}]+(?:\+\+|#)?/gu;
const generic = new Set('src lib js ts mjs tsx md json file files project code use using'.split(' '));
const limits = { summary: 64_000, handbook: 384_000, raw: 1_000_000, rollout: 480_000, skill: 256_000 };
const sourceWeight = { summary: 0.6, handbook: 1, raw: 1.1, rollout: 1.2, skill: 0.8 };

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Math.floor(Number(value)) || min));
}

export function memoryTerms(request) {
  const input = request.queries ?? request.query ?? '';
  const text = (Array.isArray(input) ? input.slice(0, 40) : [input]).map(q => String(q).slice(0, 12000)).join(' ');
  const terms = new Set();
  for (const match of text.toLowerCase().matchAll(token)) {
    const term = match[0];
    if (term.length > 100 || stop.has(term) || (/^[a-z]$/.test(term))) continue;
    terms.add(term);
    if (terms.size === 96) break;
  }
  const specific = [...terms].filter(term => !generic.has(term));
  return specific.length ? specific : [...terms];
}

function projectKey(value) {
  const text = String(value ?? '').trim().replaceAll('\\', '/');
  if (!text) return '';
  const normalized = path.posix.normalize(text).replace(/\/$/, '');
  return /^(?:[a-z]:|\/\/)/i.test(text) ? normalized.toLowerCase() : normalized;
}

function inProject(current, cwd) {
  if (!current || !cwd) return true;
  const key = projectKey(cwd);
  return current === key || current.startsWith(`${key}/`) || key.startsWith(`${current}/`);
}

function lineCwd(line) {
  return line.match(/\[cwd:\s*([^\]]+)\]/i)?.[1] ?? line.match(/^(?:[-#]+\s*)?cwd:\s*`?([^`\n]+?)`?\s*$/i)?.[1];
}

// Keep line positions stable for citations. A removed/disabled projection is
// not positive evidence, even if its old summary is awaiting consolidation.
export function filterMemoryLines(text, live, project) {
  const current = projectKey(project);
  let scope;
  return text.split(/\r?\n/).map(line => {
    if (/^#{1,3} /.test(line)) scope = undefined;
    const cwd = lineCwd(line);
    if (/^(?:#{1,3} .*|cwd:)/i.test(line) && cwd) scope = cwd;
    if (!inProject(current, cwd ?? scope)) return '';
    for (const [, value] of line.matchAll(/\[source:([^\]]*)(?:\]|$)/gi)) {
      const pointer = value.trim().replace(/^`(.*)`$/, '$1');
      if (!/^rollout_summaries\/[\w.-]+\.md$/.test(pointer) || !live.has(pointer)) return '';
    }
    for (const [pointer] of line.matchAll(/rollout_summaries\/[\w.-]+\.md\b/g)) {
      if (!live.has(pointer)) return '';
    }
    return line;
  }).join('\n');
}

function metadata(lines, index, source) {
  // Generated headers, not the abbreviated filename, own the thread identity.
  const threadId = source === 'rollout' ? lines[index]?.match(/^thread_id: ([\w.-]{1,120})$/)?.[1]
    : lines[index]?.match(/^## Thread `([\w.-]{1,120})`$/)?.[1];
  if (!threadId) return;
  if (source === 'raw' && (!lines[index + 1]?.startsWith('updated_at: ')
    || !lines[index + 2]?.startsWith('cwd: ') || !lines[index + 3]?.startsWith('rollout_path: ')
    || !lines[index + 4]?.startsWith('rollout_summary_file: '))) return;
  const meta = { threadId };
  for (let i = index + 1; i < index + 6 && lines[i]; i++) {
    if (lines[i].startsWith('cwd: ')) meta.cwd = lines[i].slice(5).trim();
    if (lines[i].startsWith('updated_at: ')) meta.sourceUpdatedAt = lines[i].slice(12).trim();
  }
  return meta;
}

function* rows(file, text, current) {
  const projection = file.source === 'raw' || file.source === 'rollout';
  const filtered = projection || !file.live ? text : filterMemoryLines(text, file.live, current);
  const lines = filtered.split(/\r?\n/, 30000);
  let meta = {}, header = false, global = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if ((file.source === 'rollout' && index === 0) || (file.source === 'raw' && line.startsWith('## Thread `'))) {
      const next = metadata(lines, index, file.source);
      if (next) {
        meta = next;
        header = true;
        global = meta.threadId === 'legacy-layers';
      }
    }
    if (header) {
      header = Boolean(line);
      lines[index] = '';
      continue;
    }
    if (!line.trim() || line === 'v1') continue;
    if (projection && /^#{1,3} /.test(line) && meta.threadId !== 'legacy-layers') {
      global = /^#{1,3} Global preferences\b/i.test(line);
    }
    if (!global && !inProject(current, meta.cwd)) {
      lines[index] = '';
      continue;
    }
    yield { lines, index, ...meta, cwd: projection ? meta.cwd : lineCwd(line), global };
  }
}

function scanLine(line, terms) {
  let positions, previous = -2, adjacent = 0;
  for (const word of line.toLowerCase().matchAll(token)) {
    const term = word[0];
    if (stop.has(term)) continue;
    const index = terms.get(term);
    if (index !== undefined) {
      positions ??= new Map();
      if (!positions.has(term)) positions.set(term, word.index);
      if (previous + 1 === index && adjacent < 3) adjacent++;
    }
    previous = index ?? -2;
  }
  if (positions) return { matchedQueries: [...positions.keys()], positions, adjacent };
}

function excerpt(item, context, budget) {
  const { lines, index, position } = item;
  let start = index, end = index;
  let content = lines[index];
  if (content.length > budget) {
    const offset = Math.min(content.length - budget, Math.max(0, position - Math.floor(budget / 3)));
    content = content.slice(offset, offset + budget);
  } else {
    // A blank line, a header or a filtered row is a hard context boundary.
    for (let i = 1; i <= context; i++) {
      if (start === index - i + 1 && lines[start - 1]?.trim() && content.length + lines[start - 1].length + 1 <= budget) {
        content = `${lines[--start]}\n${content}`;
      }
      if (end === index + i - 1 && lines[end + 1]?.trim() && !/^#/.test(lines[end + 1]) && content.length + lines[end + 1].length + 1 <= budget) {
        content += `\n${lines[++end]}`;
      }
    }
  }
  return { content, contentStartLineNumber: start + 1, contentEndLineNumber: end + 1 };
}

export function rankMemory(files, queries, request) {
  const terms = new Map(queries.map((word, index) => [word, index]));
  const current = projectKey(request.project);
  const remaining = { ...limits };
  const frequency = new Map();
  const candidates = [];
  let truncated = false, latest = 0;
  for (const file of files) {
    const size = Math.min(remaining[file.source], file.source === 'skill' ? 64000 : remaining[file.source]);
    if (!size) { truncated = true; continue; }
    const text = file.read();
    if (text.length > size) truncated = true;
    remaining[file.source] -= Math.min(text.length, size);
    for (const row of rows(file, text.slice(0, size), current)) {
      if (request.threadId && row.threadId !== request.threadId) continue;
      const line = row.lines[row.index];
      const hit = scanLine(line, terms);
      if (!hit || (request.matchMode === 'all' && hit.matchedQueries.length !== queries.length)) continue;
      const stamp = Date.parse(row.sourceUpdatedAt) || 0;
      latest = Math.max(latest, stamp);
      for (const word of hit.matchedQueries) frequency.set(word, (frequency.get(word) ?? 0) + 1);
      candidates.push({ ...row, ...hit, path: file.path, source: file.source, stamp });
      if (candidates.length >= 12000) { truncated = true; break; }
    }
    if (candidates.length >= 12000) break;
  }

  // Local inverse document frequency discounts boilerplate without an index,
  // a second file scan or feedback from the user's prior retrieval counts.
  for (const item of candidates) {
    let lexical = 0, rarest = Infinity;
    for (const [word, position] of item.positions) {
      const count = frequency.get(word);
      lexical += 1 + Math.log2((candidates.length + 1) / (count + 1));
      if (count < rarest) {
        rarest = count;
        item.position = position;
      }
    }
    const evidence = /(?:\b(?:verified|confirmed|correction|evidence|decided)\b|[\\/][\w.-]+)/i.test(item.lines[item.index]);
    const scope = current && item.cwd && !item.global ? 2 : 0;
    const recency = item.stamp ? 1 / (1 + (latest - item.stamp) / 2592000000) : 0;
    item.score = lexical * 3 + item.adjacent * 2 + scope + sourceWeight[item.source] + recency + (evidence ? 0.5 : 0);
  }
  candidates.sort((a, b) => b.score - a.score || b.stamp - a.stamp || a.index - b.index);
  const matches = [], seen = new Set();
  const maxResults = clamp(request.maxResults ?? 8, 1, 40);
  const context = clamp(request.contextLines ?? 1, 0, 5);
  let budget = clamp(request.maxChars ?? 12000, 1, 32000);
  for (const item of candidates) {
    const { path, threadId, cwd, sourceUpdatedAt, source, score, matchedQueries, index } = item;
    const key = item.lines[index].trim().replace(/^[-*]\s+/, '').replace(/\s+/g, ' ').toLowerCase();
    if (seen.has(key) || matches.some(m => m.path === path && index + 1 >= m.contentStartLineNumber && index + 1 <= m.contentEndLineNumber)) continue;
    if (matches.length === maxResults || budget <= 0) { truncated = true; break; }
    seen.add(key);
    const snippet = excerpt(item, context, Math.min(budget, 1400));
    if (snippet.content.length < item.lines[index].length) truncated = true;
    budget -= snippet.content.length;
    matches.push({ path, threadId, cwd, sourceUpdatedAt, source, score, matchLineNumber: index + 1, matchedQueries, ...snippet });
  }
  return { queries, matches, truncated };
}
