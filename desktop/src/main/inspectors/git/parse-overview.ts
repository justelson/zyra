/** Parse NUL-separated porcelain v2 records. A rename consumes its old path as a second record. */
export function parseGitOverview(stdout: string) {
    let branch = ''
    let upstream = ''
    let ahead: number | undefined
    let changedCount = 0
    const records = stdout.split('\0')
    for (let index = 0; index < records.length; index++) {
        const line = records[index]
        if (line.startsWith('# branch.head ')) branch = line.slice('# branch.head '.length)
        else if (line.startsWith('# branch.upstream ')) upstream = line.slice('# branch.upstream '.length)
        else if (line.startsWith('# branch.ab ')) {
            const match = /^# branch\.ab \+(\d+) -\d+$/.exec(line)
            if (match) ahead = Number(match[1])
        } else if (/^[12u?] /.test(line)) {
            changedCount++
            if (line[0] === '2') index++
        }
    }
    return { branch, upstream, ahead, changedCount }
}
