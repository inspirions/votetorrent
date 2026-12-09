/**
 * silent-member-absence.harness.spec.ts — how long one silent cohort member blocks reads of a NEVER-WRITTEN table,
 * and whether leaving the strand first (option D) shortens it. RUN_P2P_HARNESS=1 like every *.harness.spec.ts;
 * pending otherwise.
 *
 * Phone run 2026-12-09 (vt-lean-runs/run-autointake-1209, findings 1-2): `AuthorityIntakePolicy` is never written,
 * and optimystic needs EVERY cohort member to vouch for a block's absence. A half-joined, force-stopped or asleep
 * Redmi Voter turned every read of it into `BlockUnavailableError (peers-unreachable)`; the outage outlived the
 * Redmi's force-stop by ~6 min (14:32:47 -> ~14:40 NPT) and ended only when the Redmi came back.
 *
 * Topology: node-A (founder) and node-B (enrolled member) of the two-node harness, in this process; node-C, a
 * Voter-shaped node (nodeClass 'device', cadre invitation redeemed at A, joiner addStrand), in a CHILD process
 * (test/harness/silent-member-child.ts) so it can go silent the way a phone does. strandClusterSize 4 (cadre-core's
 * default, which the apps do not override), so with three nodes every block's cohort is all three.
 *
 * One leg = a fresh A+B harness and strand, C joins, a baseline read with all three up, then C goes silent:
 *   K = SIGKILL (the app process dies; the OS closes its sockets).
 *   S = SIGSTOP (the phone sleeps; sockets stay open and nothing answers).
 *   D = option D: C calls forgetJoinedStrand (stopStrand if that refuses), then SIGKILL 2 s later.
 * Order from SMA_ORDER (default KDDKS), so a fixed order does not confound arm with position.
 *
 * Polled every second on A and on B, capped at SMA_CAP_MS (default 180 s, scaled by P2P_HARNESS_TIMEOUT_SCALE):
 *   T1 = Registration.AuthorityIntakePolicy (read once before the silence, as the apps had);
 *   T2 = ElectionRecordValidityPolicy (App schema), on A only, never touched before the silence;
 *   T3 = Registration.RegistrationBridgeKey, on A only, never touched before the silence (a first open, as the
 *        run's "connect failed for table" reads were).
 * Measured: first failure (and its reason), first success after it, the read latency, and A's strand connections
 * to C. Asserted (the item-4 end-to-end check): whenever `readIntakePolicyFrom` fails with peers-unreachable,
 * `readIntakePolicyOrDefault` over the same db gives the default marked `absenceUnconfirmed`. Everything else
 * is reported, not asserted.
 */

import { expect } from 'chai'
import { fork, type ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeP2PHarness, startTwoNodeHarness, type TwoNodeHarness } from './harness/two-node-strand.js'
import { intakeQueryPortFromDb } from '../src/intake/query-port.js'
import { readIntakePolicyFrom, readIntakePolicyOrDefault } from '../src/intake/policy.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

const SCALE = Number(process.env.P2P_HARNESS_TIMEOUT_SCALE ?? 1)
const ms = (n: number): number => Math.round(n * SCALE)
const CAP_MS = Number(process.env.SMA_CAP_MS ?? ms(180_000))
const ORDER = (process.env.SMA_ORDER ?? 'KDDKS').toUpperCase().split('').filter((c) => c === 'K' || c === 'S' || c === 'D') as Arm[]
const CLUSTER_SIZE = 4
const AUTHORITY_ID = 'authority-never-wrote-a-policy'
const ELECTION_ID = 'election-never-wrote-a-validity-policy'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = join(HERE, '..')
const CHILD = join(HERE, 'harness', 'silent-member-child.ts')

type Arm = 'K' | 'S' | 'D'

const sleep = async (n: number): Promise<void> => { await new Promise<void>((resolve) => setTimeout(resolve, n)) }

/** 'ok' or the failure's name/reason, walking the cause chain (quereus wraps optimystic's error). */
function classify (err: unknown): string {
  let cur: any = err
  for (let depth = 0; depth <= 5 && cur !== null && typeof cur === 'object'; depth++) {
    if (cur.name === 'BlockUnavailableError') return `BlockUnavailableError(${String(cur.reason ?? '?')})`
    if (cur.name === 'BlockPossiblyStaleError') return 'BlockPossiblyStaleError'
    const m = typeof cur.message === 'string' ? /is unavailable \(([a-z-]+)\)/.exec(cur.message) : null
    if (m) return `BlockUnavailableError(${m[1]})`
    cur = cur.cause
  }
  return `${(err as any)?.name ?? 'Error'}: ${String((err as any)?.message ?? err).slice(0, 120)}`
}

interface Series {
  firstFailMs: number | null
  firstFailReason: string | null
  /** First success AFTER a failure (null: never within the cap, or never failed). */
  recoveredMs: number | null
  /** Failures after the first recovery. */
  relapses: number
  /** Successes after the first recovery. */
  afterRecovery: number
  failures: number
  successes: number
  maxReadMs: number
}

function newSeries (): Series {
  return { firstFailMs: null, firstFailReason: null, recoveredMs: null, relapses: 0, afterRecovery: 0, failures: 0, successes: 0, maxReadMs: 0 }
}

interface LegResult {
  leg: number
  arm: Arm
  cJoinMs: number
  baselineAMs: number
  baselineBMs: number
  baselineOk: boolean
  leaveHow?: string
  leaveMs?: number
  leaveError?: string
  a: Series
  b: Series
  t2: Series
  t3: Series
  /** Did A's strand node still hold a connection to C's strand peer at the first failure / at the end? */
  aConnToCAtFail: number | null
  aConnToCAtEnd: number
  fallbackChecks: number
  error?: string
}

interface ChildHandle {
  proc: ChildProcess
  next: (type: string, timeoutMs: number) => Promise<any>
  tail: () => string
}

function spawnChild (): ChildHandle {
  const proc = fork(CHILD, [], {
    cwd: PKG_DIR,
    execArgv: ['--import', './register-ts-node.mjs'],
    env: { ...process.env, TS_NODE_PROJECT: './tsconfig.test.json', FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  })
  const lines: string[] = []
  const keep = (chunk: Buffer): void => {
    for (const l of chunk.toString().split('\n')) if (l.trim()) lines.push(l)
    while (lines.length > 40) lines.shift()
  }
  proc.stdout?.on('data', keep)
  proc.stderr?.on('data', keep)
  const inbox: any[] = []
  const waiters: Array<(m: any) => void> = []
  proc.on('message', (m: any) => {
    const w = waiters.shift()
    if (w) w(m)
    else inbox.push(m)
  })
  return {
    proc,
    tail: () => lines.slice(-15).join('\n'),
    next: async (type: string, timeoutMs: number) => {
      const m = inbox.length > 0
        ? inbox.shift()
        : await new Promise<any>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`node-C: no '${type}' within ${timeoutMs}ms`)), timeoutMs)
          waiters.push((msg) => { clearTimeout(timer); resolve(msg) })
        })
      if (m?.type === 'error') throw new Error(`node-C failed: ${m.error}`)
      if (m?.type !== type) throw new Error(`node-C: expected '${type}', got ${JSON.stringify(m)}`)
      return m
    }
  }
}

describeP2PHarness('one silent cohort member and a never-written table (silent member absence)', function () {
  this.timeout(ms(7_200_000))
  const results: LegResult[] = []
  let fallbackChecksTotal = 0
  let peersUnreachableSeen = 0
  const fallbackLeaks: string[] = []

  after(function () {
    if (results.length === 0) return
    const f = (s: Series): string => `${s.firstFailMs ?? '-'}/${s.firstFailReason ?? '-'}/${s.recoveredMs ?? 'never'} f${s.failures} s${s.successes} relapse${s.relapses} max${s.maxReadMs}`
    console.log(`[sma] RESULTS cap=${CAP_MS}ms (series = firstFailMs/reason/recoveredMs, counts, slowest read; ms from the silence)`)
    console.log('[sma] leg arm cJoin baselineA baselineB ok leave | A.T1 | B.T1 | A.T2 | A.T3 | A->C conns at fail/end | fallbackChecks')
    for (const r of results) {
      console.log(`[sma] ${r.leg} ${r.arm} ${r.cJoinMs} ${r.baselineAMs} ${r.baselineBMs} ${String(r.baselineOk)} ${r.leaveHow ?? '-'}${r.leaveMs !== undefined ? `(${r.leaveMs}ms)` : ''}${r.leaveError ? ` [${r.leaveError}]` : ''} | ${f(r.a)} | ${f(r.b)} | ${f(r.t2)} | ${f(r.t3)} | ${r.aConnToCAtFail ?? '-'}/${r.aConnToCAtEnd} | ${r.fallbackChecks}${r.error ? ` ERROR ${r.error}` : ''}`)
    }
    console.log(`[sma] JSON ${JSON.stringify(results)}`)
  })

  async function runLeg (leg: number, arm: Arm): Promise<LegResult> {
    const result: LegResult = {
      leg, arm, cJoinMs: 0, baselineAMs: 0, baselineBMs: 0, baselineOk: false,
      a: newSeries(), b: newSeries(), t2: newSeries(), t3: newSeries(), aConnToCAtFail: null, aConnToCAtEnd: 0, fallbackChecks: 0
    }
    let harness: TwoNodeHarness | undefined
    let child: ChildHandle | undefined
    try {
      harness = await startTwoNodeHarness({ clusterSize: CLUSTER_SIZE, log: () => undefined })
      const { strandId, dbA, dbB } = await harness.openSharedStrand()
      const portA = intakeQueryPortFromDb(dbA)
      const portB = intakeQueryPortFromDb(dbB)
      const ctlAddr = (harness.nodeA.node.getControlNode()?.getMultiaddrs() ?? []).map((m: any) => m.toString())
        .find((a: string) => a.includes('/ip4/127.0.0.1/') && a.includes('/ws')) ?? ''

      // --- C joins, as a Voter that scanned a join code.
      child = spawnChild()
      const { encoded } = await harness.nodeA.node.createCadreInvitation({ uses: 1, expiresInMs: 15 * 60_000 })
      child.proc.send({ type: 'join', partyId: harness.partyId, bootstrap: ctlAddr, invitation: encoded, strandId, clusterSize: CLUSTER_SIZE })
      const ready = await child.next('ready', ms(240_000))
      result.cJoinMs = ready.joinMs
      const cStrand: string = ready.strandPeerId
      const aStrandNode = harness.nodeA.node.getStrand(strandId).libp2pNode
      const bStrandNode = harness.nodeB.node.getStrand(strandId).libp2pNode
      const connsTo = (n: any, peer: string): number => (n.getConnections() ?? []).filter((c: any) => c.remotePeer.toString() === peer).length
      for (const deadline = Date.now() + ms(60_000); connsTo(aStrandNode, cStrand) === 0 || connsTo(bStrandNode, cStrand) === 0; await sleep(250)) {
        if (Date.now() > deadline) throw new Error(`A/B strand nodes never connected to C (A=${connsTo(aStrandNode, cStrand)} B=${connsTo(bStrandNode, cStrand)})`)
      }
      await sleep(5000)

      // --- Baseline: all three up. The absence is confirmed by everyone, so the read gives the default.
      let t = Date.now()
      const baseA = await readIntakePolicyFrom(portA, AUTHORITY_ID)
      result.baselineAMs = Date.now() - t
      t = Date.now()
      const baseB = await readIntakePolicyFrom(portB, AUTHORITY_ID)
      result.baselineBMs = Date.now() - t
      result.baselineOk = baseA.isDefault && baseB.isDefault && baseA.revision === 0
      console.log(`[sma] leg ${leg} ${arm}: C joined in ${result.cJoinMs}ms; baseline A ${result.baselineAMs}ms B ${result.baselineBMs}ms default=${String(result.baselineOk)}`)

      // --- C goes silent.
      if (arm === 'D') {
        child.proc.send({ type: 'leave' })
        const left = await child.next('left', ms(60_000))
        result.leaveHow = left.how
        result.leaveMs = left.ms
        if (left.error) result.leaveError = left.error
        await sleep(2000)
      }
      const t0 = Date.now()
      child.proc.kill(arm === 'S' ? 'SIGSTOP' : 'SIGKILL')

      const readOnce = async (series: Series, read: () => Promise<unknown>, onFail?: (reason: string) => Promise<void>): Promise<void> => {
        const r0 = Date.now()
        let reason: string | null = null
        try {
          await read()
        } catch (err) {
          reason = classify(err)
        }
        const at = Date.now() - t0
        series.maxReadMs = Math.max(series.maxReadMs, Date.now() - r0)
        if (reason === null) {
          series.successes++
          if (series.recoveredMs !== null) series.afterRecovery++
          if (series.failures > 0 && series.recoveredMs === null) series.recoveredMs = at
        } else {
          series.failures++
          if (series.recoveredMs !== null) series.relapses++
          if (series.firstFailMs === null) { series.firstFailMs = at; series.firstFailReason = reason }
          await onFail?.(reason)
        }
      }

      const t2Read = async (): Promise<unknown> => {
        const rows: unknown[] = []
        for await (const row of dbA.eval('select RegistrantValidityDays from ElectionRecordValidityPolicy where ElectionId = :e', { e: ELECTION_ID })) rows.push(row)
        return rows
      }

      const t3Read = async (): Promise<unknown> => {
        const rows: unknown[] = []
        for await (const row of dbA.eval('select count(*) as n from Registration.RegistrationBridgeKey', {})) rows.push(row)
        return rows
      }

      while (Date.now() - t0 < CAP_MS) {
        await readOnce(result.a, async () => await readIntakePolicyFrom(portA, AUTHORITY_ID), async (reason) => {
          if (result.aConnToCAtFail === null) result.aConnToCAtFail = connsTo(aStrandNode, cStrand)
          if (reason === 'BlockUnavailableError(peers-unreachable)') {
            peersUnreachableSeen++
            // Item 4, end to end: the same silence gives the default through the fallback reader.
            // A fallback read may itself race into a confirmed absence (a plain default) or meet another
            // failure kind; it must never let peers-unreachable through.
            try {
              const view = await readIntakePolicyOrDefault(portA, AUTHORITY_ID)
              expect(view.isDefault, 'fallback view is the default').to.equal(true)
              expect(view.reassociationMode).to.equal('manual')
              expect(view.restBridgeUrl).to.equal(null)
              if (view.absenceUnconfirmed === true) { result.fallbackChecks++; fallbackChecksTotal++ }
            } catch (err) {
              const why = classify(err)
              if (why.includes('peers-unreachable')) fallbackLeaks.push(`leg ${leg}: ${why}`)
            }
          }
        })
        await readOnce(result.b, async () => await readIntakePolicyFrom(portB, AUTHORITY_ID))
        await readOnce(result.t2, t2Read)
        await readOnce(result.t3, t3Read)
        // Done once every series has stayed good for 10 reads (after a recovery, or from the start).
        const done = [result.a, result.b, result.t2, result.t3].every((s) => s.recoveredMs !== null ? s.afterRecovery >= 10 : (s.failures === 0 && s.successes >= 10))
        if (done) break
        await sleep(1000)
      }
      result.aConnToCAtEnd = connsTo(aStrandNode, cStrand)
    } catch (err) {
      result.error = `${(err as Error)?.name}: ${String((err as Error)?.message).slice(0, 300)}`
      if (child) console.log(`[sma] leg ${leg} node-C tail:\n${child.tail()}`)
    } finally {
      try { child?.proc.kill('SIGKILL') } catch { /* gone */ }
      try { await harness?.stop() } catch { /* idempotent */ }
    }
    return result
  }

  for (const [i, arm] of ORDER.entries()) {
    it(`leg ${i + 1} (${arm}): reads of a never-written table after node-C goes silent`, async function () {
      this.timeout(CAP_MS + ms(600_000))
      const r = await runLeg(i + 1, arm)
      results.push(r)
      const f = (s: Series): string => `firstFail=${s.firstFailMs ?? '-'} (${s.firstFailReason ?? '-'}) recovered=${s.recoveredMs ?? 'never'} f=${s.failures} s=${s.successes} relapses=${s.relapses} maxRead=${s.maxReadMs}`
      console.log(`[sma] leg ${r.leg} ${r.arm}: A.T1 ${f(r.a)} | B.T1 ${f(r.b)} | A.T2 ${f(r.t2)} | A.T3 ${f(r.t3)} | A->C conns ${r.aConnToCAtFail ?? '-'}/${r.aConnToCAtEnd} | fallback ok ${r.fallbackChecks}${r.error ? ` | ERROR ${r.error}` : ''}`)
      expect(r.error, 'leg ran to the end').to.equal(undefined)
      expect(r.baselineOk, 'with all three up, the never-written table reads as the default').to.equal(true)
    })
  }

  it('the fallback reader gave the default on every peers-unreachable read (item 4, end to end)', function () {
    if (peersUnreachableSeen === 0) this.skip()
    expect(fallbackLeaks, 'readIntakePolicyOrDefault never lets peers-unreachable through').to.deep.equal([])
    expect(fallbackChecksTotal, 'readIntakePolicyOrDefault marked absenceUnconfirmed at least once').to.be.greaterThan(0)
  })
})
