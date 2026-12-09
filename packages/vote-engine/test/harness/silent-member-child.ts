/**
 * silent-member-child.ts — node-C of `silent-member-absence.harness.spec.ts`, run in its OWN process (child_process.fork)
 * so the parent can make it silent the way a phone goes silent: SIGKILL (the app process dies, the OS closes its
 * sockets) or SIGSTOP (the phone sleeps: sockets stay open and nothing answers).
 *
 * The Voter shape that matters here: nodeClass 'device', a cadre invitation redeemed at node-A (the Voter's join),
 * then a joiner addStrand of the harness strand with the real votetorrent schema. It listens directly on loopback
 * (no relay), like node-A and node-B.
 *
 * IPC (process.send / 'message'):
 *   parent -> { type: 'join', partyId, bootstrap, invitation, strandId, clusterSize }
 *   child  -> { type: 'ready', ctlPeerId, strandPeerId, joinMs } | { type: 'error', error }
 *   parent -> { type: 'leave' }   option D: forgetJoinedStrand (falling back to stopStrand); the process stays up
 *   child  -> { type: 'left', how, ms, error? }
 */

import { registerVoteTorrentFunctions } from '../../src/database/initialize.js'
import { VOTETORRENT_SCHEMA_SQL } from '../../src/database/schema-sql.js'
import { VOTETORRENT_SCHEMA_VERSION } from '../../src/database/schema-version.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

const INNER_DDL = VOTETORRENT_SCHEMA_SQL
  .replace(/^\s*declare\s+schema\s+\w+\s*\{/, '')
  .replace(/\}\s*apply\s+schema\s+\w+\s*;\s*$/, '')
  .trim()

let node: any
let strandId = ''

function send (msg: Record<string, unknown>): void {
  if (process.send) process.send(msg)
}

async function join (msg: any): Promise<void> {
  const t0 = Date.now()
  const cadre: any = await import('@serfab/cadre-core')
  const { memoryNodeStorage } = await import('@optimystic/db-p2p')
  const { webSockets } = await import('@libp2p/websockets')
  const { generateKeyPair } = await import('@libp2p/crypto/keys')
  strandId = msg.strandId
  const storage = new Map<string, any>()
  node = new cadre.CadreNode({
    privateKey: await generateKeyPair('Ed25519'),
    controlNetwork: { partyId: msg.partyId, bootstrapNodes: [msg.bootstrap] },
    // Test posture only (as the harness buildConfig) — never a production config.
    requireSignedSchemas: false,
    strandFilter: { mode: 'all' },
    storage: {
      open: async (scope: string) => {
        let s = storage.get(scope)
        if (!s) { s = memoryNodeStorage(); storage.set(scope, s) }
        return s
      }
    },
    strandClusterSize: msg.clusterSize,
    hibernation: { enabled: false },
    nodeClass: 'device',
    network: { transports: [webSockets()], listenAddrs: ['/ip4/127.0.0.1/tcp/0/ws'] },
    strandDatabaseSetup: registerVoteTorrentFunctions
  })
  await node.start()
  await node.redeemCadreInvitation(cadre.decodeCadreInvitation(msg.invitation))
  await node.addStrand({
    strandRow: { Id: strandId, MemberPrivateKey: null, Type: 'o', FounderOwnerKey: null, FounderPeerId: null },
    sAppConfig: { id: 'org.votetorrent', version: '1.0.0', schema: INNER_DDL, schemaVersion: VOTETORRENT_SCHEMA_VERSION, latencyHint: 'interactive' },
    founder: false,
    awaitFirstSync: false
  })
  await node.whenStrandWritable(strandId, { timeoutMs: 180_000 })
  send({
    type: 'ready',
    ctlPeerId: node.peerId.toString(),
    strandPeerId: node.getStrand(strandId).libp2pNode.peerId.toString(),
    joinMs: Date.now() - t0
  })
}

async function leave (): Promise<void> {
  const t0 = Date.now()
  try {
    await node.forgetJoinedStrand(strandId, { discardQueued: true })
    send({ type: 'left', how: 'forgetJoinedStrand', ms: Date.now() - t0 })
  } catch (err) {
    const forgetError = `${(err as Error)?.name ?? 'Error'}: ${String((err as Error)?.message ?? err).slice(0, 200)}`
    try {
      if (node.getStrand(strandId)) await node.stopStrand(strandId)
      send({ type: 'left', how: 'stopStrand', ms: Date.now() - t0, error: forgetError })
    } catch (err2) {
      send({ type: 'left', how: 'none', ms: Date.now() - t0, error: `${forgetError}; stopStrand: ${String((err2 as Error)?.message ?? err2).slice(0, 200)}` })
    }
  }
}

process.on('message', (msg: any) => {
  const run = msg?.type === 'join' ? join(msg) : msg?.type === 'leave' ? leave() : Promise.resolve()
  run.catch((err) => { send({ type: 'error', error: `${(err as Error)?.name ?? 'Error'}: ${String((err as Error)?.message ?? err).slice(0, 300)}` }) })
})

process.on('disconnect', () => { process.exit(0) })
