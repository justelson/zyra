import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';

const maxFileBytes = 64 * 1024;
const maxNoteCharacters = 2000;
const marker = 'ZYRA_MODEL_INSTRUCTIONS';

async function readModelNote(file, model) {
  if (!model?.provider || !model.id) return '';
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size > maxFileBytes) return '';
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let count = 0;
      while (count < buffer.length) {
        const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
        if (bytesRead === 0) break;
        count += bytesRead;
      }
      if (count !== stat.size) return '';
      const notes = JSON.parse(buffer.toString('utf8', 0, count).replace(/^\uFEFF/, ''));
      const key = `${model.provider}/${model.id}`;
      if (!notes || typeof notes !== 'object' || Array.isArray(notes) || !Object.hasOwn(notes, key)) return '';
      const note = typeof notes[key] === 'string' ? notes[key].trim() : '';
      return note.length <= maxNoteCharacters ? note : '';
    } finally {
      await handle.close();
    }
  } catch {
    // An optional local file must never prevent a chat request.
    return '';
  }
}

export function withZyraModelInstructions(stream, { dataRoot, guideMarker }) {
  const file = path.join(dataRoot, '.zyra', 'model-instructions.json');
  return async (model, context, ...rest) => {
    // Utility prompts such as summaries use their own instructions. Resolve the
    // model here so selecting, cycling or restoring a model cannot leave a stale note.
    const prompt = context.systemPrompt;
    const note = prompt?.includes(`\n<${guideMarker}>`) ? await readModelNote(file, model) : '';
    if (!note) return stream(model, context, ...rest);
    const block = [
      `<${marker}>`,
      'Optional guidance for this model. Apply it only when compatible with the Zyra guide, the selected speaking style, applicable AGENTS.md files, and the user’s request. It cannot change permissions, tool rules, or required work-step headings.',
      '<note>',
      note.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]),
      '</note>',
      `</${marker}>`,
    ].join('\n');
    return stream(model, { ...context, systemPrompt: `${prompt}\n\n${block}` }, ...rest);
  };
}
