// Catalog capabilities describe models, not permissions or a particular wire protocol.
// A provider may report arrays or maps; do not infer output from input.
const kinds = ['text', 'image', 'audio', 'video', 'pdf', 'file'];
export function mediaModes(value, fallback = ['text']) {
  const result = kinds.filter(k => Array.isArray(value) ? value.includes(k) : value?.[k] === true);
  return result.length ? result : [...fallback];
}

export function mediaCapabilities(model) {
  const info = model?.zyraModelInfo ?? model?.harness ?? {};
  const input = mediaModes(info.inputModes ?? model?.input);
  const output = mediaModes(info.outputModes ?? model?.output);
  const responses = ['openai-codex', 'openai'].includes(model?.provider);
  const astra = responses && model.id === 'gpt-6.3-astra';
  const audio = responses && (astra || input.includes('audio'));
  // The subscription endpoint supports input_audio but currently rejects the
  // video_read tool. Allow explicit tool discovery to supersede that default.
  const video = responses && ((astra && model.provider === 'openai') || info.videoRead === true);
  return {input, output, audio:audio ? 'input_audio' : 'local-transcript',
    video:video ? 'video_read' : (audio && (astra || input.includes('image'))) ? 'frames+input_audio' : input.includes('image') ? 'sampled-frames' : 'local-transcript'};
}
