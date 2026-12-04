import { expect } from 'chai'
import { holdBackgroundWork, holdWhileUnshared, setBackgroundWorkPort, withBackgroundWork, type BackgroundWorkReason } from '../../src/common/background-work.js'

function recordingPort () {
  const held: BackgroundWorkReason[] = []
  const log: string[] = []
  return {
    held,
    log,
    port: {
      hold (reason: BackgroundWorkReason) {
        held.push(reason)
        log.push(`hold ${reason}`)
        return () => {
          held.splice(held.lastIndexOf(reason), 1)
          log.push(`release ${reason}`)
        }
      },
    },
  }
}

describe('background-work seam', () => {
  afterEach(() => setBackgroundWorkPort(undefined))

  it('is a no-op without a port (the CLI)', async () => {
    const release = holdBackgroundWork('vote-send')
    release()
    expect(await withBackgroundWork('vote-send', async () => 'done')).to.equal('done')
  })

  it('holds for the whole run and releases on success, on a failure result and on a throw', async () => {
    const rec = recordingPort()
    setBackgroundWorkPort(rec.port)

    const ok = await withBackgroundWork('network-join', async () => {
      expect(rec.held).to.deep.equal(['network-join'])
      return { ok: true }
    })
    expect(ok).to.deep.equal({ ok: true })
    expect(rec.held).to.deep.equal([])

    const failed = await withBackgroundWork('network-join', async () => ({ ok: false }))
    expect(failed).to.deep.equal({ ok: false })
    expect(rec.held).to.deep.equal([])

    let caught: unknown
    try {
      await withBackgroundWork('network-join', async () => {
        throw new Error('boom')
      })
    } catch (err) {
      caught = err
    }
    expect((caught as Error).message).to.equal('boom')
    expect(rec.held).to.deep.equal([])
    expect(rec.log).to.deep.equal([
      'hold network-join', 'release network-join',
      'hold network-join', 'release network-join',
      'hold network-join', 'release network-join',
    ])
  })

  it('a release called twice releases once', () => {
    const rec = recordingPort()
    setBackgroundWorkPort(rec.port)
    const a = holdBackgroundWork('key-release')
    const b = holdBackgroundWork('key-release')
    a()
    a()
    expect(rec.held).to.deep.equal(['key-release'])
    b()
    expect(rec.held).to.deep.equal([])
  })

  it('a port that throws never breaks the workflow', async () => {
    setBackgroundWorkPort({
      hold () {
        throw new Error('native gone')
      },
    })
    expect(await withBackgroundWork('results', async () => 7)).to.equal(7)
    setBackgroundWorkPort({
      hold: () => () => {
        throw new Error('release failed')
      },
    })
    expect(await withBackgroundWork('results', async () => 8)).to.equal(8)
  })
})

describe('holdWhileUnshared', () => {
  function fakeSource () {
    const listeners = new Set<() => void>()
    const src = {
      unsharedCount: 0,
      unfollowedCount: 0,
      subscribe (l: () => void) {
        listeners.add(l)
        return () => { listeners.delete(l) }
      },
      set (unshared: number, unfollowed = 0) {
        src.unsharedCount = unshared
        src.unfollowedCount = unfollowed
        for (const l of [...listeners]) l()
      },
      listenerCount: () => listeners.size,
    }
    return src
  }

  afterEach(() => setBackgroundWorkPort(undefined))

  it('holds while a commit is held only here, and lets go once another member holds it', () => {
    const held: string[] = []
    setBackgroundWorkPort({ hold: (r) => { held.push(r); return () => { held.splice(held.lastIndexOf(r), 1) } } })
    const src = fakeSource()
    const stop = holdWhileUnshared(src)
    expect(held).to.deep.equal([])
    src.set(1)
    expect(held).to.deep.equal(['share-changes'])
    src.set(2)
    expect(held).to.deep.equal(['share-changes'])
    src.set(0)
    expect(held).to.deep.equal([])
    stop()
    expect(src.listenerCount()).to.equal(0)
  })

  it('does not wait for commits nothing will ever report', () => {
    const held: string[] = []
    setBackgroundWorkPort({ hold: (r) => { held.push(r); return () => { held.splice(held.lastIndexOf(r), 1) } } })
    const src = fakeSource()
    const stop = holdWhileUnshared(src)
    src.set(2, 2)
    expect(held).to.deep.equal([])
    src.set(3, 2)
    expect(held).to.deep.equal(['share-changes'])
    stop()
    expect(held).to.deep.equal([])
  })

  it('lets go after maxHoldMs with no change, and holds again on the next change', async () => {
    const held: string[] = []
    setBackgroundWorkPort({ hold: (r) => { held.push(r); return () => { held.splice(held.lastIndexOf(r), 1) } } })
    const src = fakeSource()
    const stop = holdWhileUnshared(src, { maxHoldMs: 20 })
    src.set(1)
    expect(held).to.deep.equal(['share-changes'])
    await new Promise((r) => setTimeout(r, 40))
    expect(held).to.deep.equal([])
    src.set(1)
    expect(held, 'a report with no change does not take it again').to.deep.equal([])
    src.set(2)
    expect(held).to.deep.equal(['share-changes'])
    stop()
    expect(held).to.deep.equal([])
  })
})
