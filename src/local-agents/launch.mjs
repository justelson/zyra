import path from 'node:path';
import { homedir } from 'node:os';
import { claudeSearchPaths as safeSearchPaths, nativeExecutable } from '../claude-code/cli-paths.mjs';

// The renderer can select a built-in ID, never a command, path, argument or environment.
export const localAgentDefinitions = Object.freeze({
  'grok-build': { label: 'Grok Build', command: 'grok', protocol: 'acp' },
  antigravity: { label: 'Google Antigravity', command: 'agy', protocol: 'acp' },
  muse: { label: 'Meta Muse Code', command: 'muse', protocol: 'msp' },
});
export const isLocalAgent = id => typeof id === 'string' && Object.hasOwn(localAgentDefinitions, id);
export const isLocalAgentModel = selector => isLocalAgent(String(selector).split(/[/:]/, 1)[0]);
export function agentEnvironment(directories, source = process.env) {
  // Do not pass ambient API keys, provider overrides, cloud configuration,
  // child-process injection hooks, or Zyra's own credentials through to the CLI.
  const env = { PATH: directories.join(path.delimiter) };
  for (const key of ['HOME','USER','LANG','LC_ALL','LC_CTYPE','TMPDIR','TEMP','TMP','XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS','SystemRoot','WINDIR','USERPROFILE','USERNAME','HOMEDRIVE','HOMEPATH',
    'APPDATA','LOCALAPPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432']) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export async function resolveLocalAgent(provider, project) {
  if (!isLocalAgent(provider)) return null;
  const { command } = localAgentDefinitions[provider];
  const home = homedir();
  const win = process.platform === 'win32';
  const standard = [path.join(home, '.local', 'bin'), path.join(home, `.${command}`, 'bin')];
  if (win && process.env.LOCALAPPDATA) standard.push(path.join(process.env.LOCALAPPDATA, command, 'bin'));
  if (!win) standard.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin');
  const { directories, allowed } = await safeSearchPaths([process.env.PATH, ...standard].join(path.delimiter), project);
  for (const dir of directories) {
    const executable = await nativeExecutable(path.join(dir, win ? `${command}.exe` : command), allowed);
    if (executable) return { command: executable, args: [], env: agentEnvironment(directories) };
  }
  return null;
}
