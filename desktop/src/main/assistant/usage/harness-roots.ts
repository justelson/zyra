import { isAbsolute, join } from 'node:path'
import type { UsageHarness } from '../../../shared/assistant/usage-summary'

export type HarnessRoot = { id: UsageHarness; paths: string[]; database?: string }
export function harnessRoots(home: string, env: NodeJS.ProcessEnv = process.env, projects: readonly string[] = []): HarnessRoot[] {
    const codex = env.CODEX_HOME || join(home, '.codex')
    const oc = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode')
    return [
        { id: 'codex', paths: [join(codex,'sessions'), join(codex,'archived_sessions')] },
        { id: 'claude', paths: [join(env.CLAUDE_CONFIG_DIR || join(home,'.claude'),'projects')] },
        { id: 'pi', paths: [join(env.ZYRA_CODING_AGENT_DIR || join(home,'.pi','agent'),'sessions')] },
        { id: 'opencode', paths: [join(oc,'storage','message')], database: join(oc,'opencode.db') },
        { id: 'devscope', paths: [join(home,'.dvs.pi','agent','sessions')] },
        { id: 'zyra-cli', paths: [...new Set([join(home,'.zyra','sessions'), ...projects.filter(isAbsolute).sort().map(path => join(path,'.zyra','sessions'))])] }
    ]
}
