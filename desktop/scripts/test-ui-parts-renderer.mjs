import { execSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import tailwindConfig from '../tailwind.config.js'
import { desktopRoot, hiddenRendererBenchmark } from './helpers/hidden-renderer-benchmark.mjs'
const snapshot = JSON.parse(execSync('bun scripts/agent-ui-snapshot.ts',{cwd:desktopRoot,encoding:'utf8'}))
const renderer = join(desktopRoot, 'src/renderer/src')
const source = (await readFile(join(renderer, 'index.css'), 'utf8')).replace(/^@import[^\n]+\n/gm, '')
const { css } = await postcss([tailwind({ ...tailwindConfig, content: [
    join(renderer, 'components/ui-parts/*.tsx'), join(renderer, 'pages/assistant/AssistantAttachmentImageCard.tsx')
] })]).process(source, { from: undefined })
const result = await hiddenRendererBenchmark({
    name: 'ui-parts', entry: 'scripts/fixtures/ui-parts.tsx', args: { css },
    plugins: [{ name: 'isolated-device-settings', setup(api) {
        api.onLoad({ filter: /[\\/]lib[\\/]settings\.tsx$/ }, () => ({ loader: 'tsx', resolveDir: desktopRoot, contents: `
            import {useState} from 'react'
            export function useSettings(){
                const [settings,set]=useState({appearanceUiParts:${JSON.stringify(snapshot)}, accessibilityReduceMotion:false,
                    assistantAgentInboxSidebarEnabled:true, assistantChatDisplayMode:'detailed'})
                return {settings,updateSettings:async patch=>set({...settings,...patch})}
            }` }))
    } }]
})
console.log(result.result)
const wallpaper = await hiddenRendererBenchmark({name:'conversation-wallpaper',entry:'scripts/fixtures/chat-wallpaper.tsx'})
console.log(wallpaper.result)
