import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const main = fileURLToPath(new URL('./fixtures/extension-compatibility/main.cjs', import.meta.url))
for (const scenario of ['capabilities', 'ungranted', 'rules', 'requests', 'worker-requests']) {
  const root = await mkdtemp(join(tmpdir(), 'zyra-mv3-'))
  try {
    const env = { ...process.env, FIXTURE_ROOT: root, FIXTURE_CASE: scenario }
    delete env.ELECTRON_RUN_AS_NODE
    const result = await new Promise((resolve, reject) => {
      const child = spawn(electron, [`--user-data-dir=${root}`, main], { env, stdio: 'inherit', windowsHide: true })
      const timer = setTimeout(() => child.kill(), 30000)
      child.once('error', reject)
      child.once('close', (code, signal) => {
        clearTimeout(timer)
        resolve({ code, signal })
      })
    })
    console.log(scenario, result)
    if (result.code !== 0) process.exitCode = 1
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  }
}
