// Keep the queue slot while yielding to IPC and timers between lock attempts.
// Only retry a single rolled-back transaction or a database open.
export async function withSqliteContentionRetry<T>(work: () => T | Promise<T>, limitMs = 15_000): Promise<T> {
    const start = performance.now()
    let delay = 20
    for (;;) {
        try {
            return await work()
        } catch (error) {
            if (!(error instanceof Error) || !/database (?:table )?is (?:locked|busy)|SQLITE_BUSY|SQLITE_LOCKED/i.test(error.message)
                || performance.now() - start >= limitMs) throw error
            await new Promise(resolve => setTimeout(resolve, delay))
            delay = Math.min(300, delay * 2)
        }
    }
}
