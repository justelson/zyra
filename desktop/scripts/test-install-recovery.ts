import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createInstallRecovery } from '../src/main/update/install-recovery'
import type { InstallRecoveryProof } from '../../src/agent-server/install-guard.mjs'

const proof = { leaseId: 'same-retired-lease', targetVersion: '0.8.7', receiptNonce: 'original-attempt' }
let pending: { proof: InstallRecoveryProof | null } | null = null
let active = false, busy = false, inspections = 0, mutexChecks = 0, resumes = 0
const reports: (string | undefined)[] = []
const controller = createInstallRecovery({
    async inspect() { inspections++; return pending },
    async absent() { mutexChecks++; return !active },
    busy: () => busy, recheckMs: 5,
    publish: status => { reports.push(status) },
    async recover(expected) {
        assert.equal(expected, proof)
        assert.equal(active || busy, false)
        resumes++
        pending = null
        return proof.targetVersion
    }
})
const wait = async (status: string) => {
    for (let tries = 0; tries < 150 && reports.at(-1) !== status; tries++) await delay(10)
    assert.equal(reports.at(-1), status)
}
try {
    await Promise.all([controller.refresh(), controller.refresh(), controller.refresh()])
    assert.equal(inspections, 1)
    assert.equal(mutexChecks, 0, 'ordinary launch must not start a process')
    pending = { proof }
    active = true
    await controller.refresh()
    assert.equal(controller.active(), true)
    assert.equal(reports.at(-1), 'waiting')
    await assert.rejects(controller.resume())
    active = false
    await wait('available')
    active = true
    await assert.rejects(controller.resume(), /installer/)
    assert.equal(resumes, 0, 'new installer prevents stale recovery')
    active = false
    await controller.refresh()
    await wait('available')
    busy = true
    await assert.rejects(controller.resume())
    busy = false
    const once = controller.resume()
    await assert.rejects(controller.resume())
    assert.equal(await once, proof.targetVersion)
    assert.equal(resumes, 1)
    assert.equal(controller.active(), false)
    pending = { proof: null }
    await controller.refresh()
    assert.equal(reports.at(-1), 'waiting')
    await wait('repair')
    await assert.rejects(controller.resume())
    pending = null
    await controller.refresh()
    assert.equal(controller.active(), false)
    assert.equal(resumes, 1)
    console.log('PASS recovery polls only a pending handoff, rechecks installer exit, blocks duplicate resume and refuses mixed files')
} finally { controller.dispose() }
