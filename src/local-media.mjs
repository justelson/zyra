import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
const run = promisify(execFile);
const formats = 'mov,matroska,webm,avi,mp3,wav,ogg,flac,aac';
const data = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`;
const bounded = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;

// Only decode the file that passed the read permission check. Never follow
// playlists, accept a URL, interpolate a shell command, or write frame files.
export async function localMedia(path, signal) {
  const file = await stat(path);
  if (!file.isFile() || !file.size) throw Error('Choose a non-empty local media file.');
  const cwd = homedir();
  async function decode(probe, args) {
    const command = probe ? 'ffprobe' : 'ffmpeg';
    const executable = process.platform === 'win32' ? `${command}.exe` : command;
    const options = { signal, windowsHide: true, timeout: 45000, maxBuffer: 16 * 1024 ** 2, encoding: 'buffer', cwd };
    const flags = ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', formats, '-threads', '2'];
    try {
      const { stdout } = await run(executable, [...flags, ...args], options);
      return stdout;
    } catch (error) {
      signal.throwIfAborted();
      if (error.code === 'ENOENT') throw Error(`Local media reads require ${command} on PATH.`);
      throw Error('Media decoding failed or exceeded the local read limit. Try a shorter segment.');
    }
  }
  const info = JSON.parse(await decode(true, ['-show_entries','format=duration:stream=codec_type,width,height,avg_frame_rate','-of','json','-i',path]));
  const video = info.streams.find(s => s.codec_type === 'video');
  const [num, den] = (video?.avg_frame_rate || '0/1').split('/').map(Number);
  const duration = Number(info.format.duration);
  const hasAudio = info.streams.some(s => s.codec_type === 'audio');
  if (!bounded(duration, 0.001, 86400) || (!video && !hasAudio)) throw Error('Unsupported media duration or streams.');
  const metadata = { duration_seconds: duration, width: video?.width, height: video?.height, source_fps: num / den || 30, has_audio: hasAudio };
  const extract = (start, length, args) => decode(false, ['-nostdin','-ss',String(start),'-i',path,'-t',String(length),...args,'pipe:1']);
  async function audio(start, length, wav) {
    const bytes = await extract(start, length, ['-vn','-ac','1','-ar','16000',...(wav ? ['-f','wav'] : ['-b:a','64k','-f','mp3'])]);
    return data(wav ? 'audio/wav' : 'audio/mpeg', bytes);
  }
  async function segment({start_seconds:start, end_seconds:end, modalities, frames}) {
    if (!bounded(start,0,duration) || !bounded(end,start+0.001,duration+0.1) || end-start>300 || !Array.isArray(modalities)) throw Error('Invalid video segment. Request at most 300 seconds.');
    const output = {};
    if (modalities.includes('frames')) {
      const {fps,size,crop} = frames || {};
      const width = size?.width ?? video.width, height = size?.height ?? video.height;
      const count = Math.ceil((end-start)*fps);
      if (!bounded(fps,0.001,60) || count>180 || ![width,height].every(n=>Number.isInteger(n)&&bounded(n,1,4096))) throw Error('Request a smaller frame range (up to 180 frames).');
      const filters = [`fps=${fps}:start_time=0:round=up`];
      if (crop) {
        const {x,y,width:w,height:h} = crop;
        if (![x,y,w,h].every(Number.isInteger) || x<0 || y<0 || w<1 || h<1 || x+w>video.width || y+h>video.height) throw Error('Invalid video crop.');
        filters.push(`crop=${w}:${h}:${x}:${y}`);
      }
      filters.push(`scale=${width}:${height}`);
      const bytes = await extract(start,end-start,['-an','-filter_threads','1','-vf',filters.join(','),'-frames:v',String(count),'-q:v','4','-f','image2pipe','-vcodec','mjpeg']);
      output.frames = [];
      let offset=0;
      while (offset < bytes.length && output.frames.length<count) {
        const stop = bytes.indexOf(Buffer.from([255,217]),offset);
        if (stop<0) break;
        output.frames.push({ timestamp_seconds:start+output.frames.length/fps, image_url:data('image/jpeg',bytes.subarray(offset,stop+2)) });
        offset=stop+2;
      }
      if (!output.frames.length) throw Error('No video frames in requested range.');
    }
    if (modalities.includes('audio') && hasAudio) output.audio={start_seconds:start,audio_url:await audio(start,end-start,true)};
    if (!Object.keys(output).length) throw Error('Requested streams unavailable.');
    return output;
  }
  async function transcript() {
    // No model downloads, file paths or arbitrary code from the caller. Feed decoded PCM only.
    const pcm = await extract(0,Math.min(duration,300),['-vn','-ac','1','-ar','16000','-f','s16le']);
    const code = `import sys, numpy as np\nfrom faster_whisper import WhisperModel\nm=WhisperModel('base.en',device='cpu',compute_type='int8',cpu_threads=2,local_files_only=True)\na=np.frombuffer(sys.stdin.buffer.read(),dtype='<i2').astype('float32')/32768\nfor s in m.transcribe(a,beam_size=1,language='en',condition_on_previous_text=False)[0]: print('[%.1fs]'%s.start,s.text)`;
    const result = run(process.platform==='win32'?'python.exe':'python3',['-I','-c',code],{cwd,signal,windowsHide:true,timeout:145000,maxBuffer:128000,env:{...process.env,HF_HUB_OFFLINE:'1'}});
    result.child.stdin?.on('error',()=>{}).end(pcm);
    return (await result).stdout.slice(0,32000);
  }
  return { video: Boolean(video) && !/\.(mp3|m4a|wav|ogg|flac|aac|opus|oga)$/i.test(path), metadata, segment, transcript, async audioUrl(length=duration) {
    if (length>900) throw Error('For audio over 15 minutes, request a shorter clip.');
    return audio(0,length,false);
  } };
}
