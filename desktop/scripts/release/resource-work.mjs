// Stop dispatching on failure and join every worker before callers clean up
// temporary files. Preserve input order even when I/O completes out of order.
export async function mapReleaseWork(items, concurrency, run) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid release concurrency')
    const results = new Array(items.length)
    let next = 0
    let failure
    async function worker() {
        while (!failure && next < items.length) {
            const index = next++
            try {
                results[index] = await run(items[index])
            } catch (error) {
                failure ??= { error }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
    if (failure) throw failure.error
    return results
}

export function runtimeFileConcurrency(platform = process.platform, distribution = process.env.ZYRA_BUILD_DISTRIBUTION) {
    return platform === 'win32' && distribution === 'preview' ? 4 : 1
}

export async function runResourceStages(platform, distribution, stages, log = console.log) {
    const preview = platform === 'windows' && distribution === 'preview'
    // All five outputs are independent. Start runtime staging first to overlap
    // its dependency install with the other tools. Stable keeps its exact order.
    const order = preview
        ? ['runtime', 'tui', 'extension', 'sidecar', 'node']
        : ['tui', 'extension', 'runtime', 'node', 'sidecar']
    await mapReleaseWork(order, preview ? 2 : 1, async name => {
        const start = performance.now()
        try {
            await stages[name]()
        } finally {
            if (preview) log(`Preview resource timing: ${name} - ${Math.round(performance.now() - start)} ms`)
        }
    })
}
