import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type * as HostShutdownState from '../../../startup/quit/host-shutdown-state'
import { setupTerminals } from '../../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import { DaemonServer } from '../../server/daemon-server'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

const shutdown = vi.hoisted(() => ({ requested: false }))
vi.mock('../../../startup/quit/host-shutdown-state', async (importOriginal) => ({
  ...(await importOriginal<typeof HostShutdownState>()),
  isHostShuttingDown: () => shutdown.requested
}))

type EndProcess = (code: number, cause?: TerminalExitCause) => void

const SIGTERM: TerminalExitCause = { kind: 'signaled', signal: 15 }

describe('terminals ending as their host goes down', () => {
  const cleanups: (() => unknown)[] = []

  afterEach(async () => {
    shutdown.requested = false
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  /** Saved, used terminal tabs whose processes run in a daemon, wired as the server wires them. */
  async function runningTabs(count: number, readHostStopping: () => Promise<boolean>) {
    const { runtime, store, terminals } = await setupTerminals(count)
    const dir = mkdtempSync(join(tmpdir(), 'orca-host-stop-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const endpoint = { socketPath: getDaemonSocketPath(dir), tokenPath: join(dir, 'daemon.token') }
    const processes: EndProcess[] = []
    const server = new DaemonServer({
      ...endpoint,
      hostTerminalLedgerDir: join(dir, 'terminals'),
      spawnSubprocess: (): SubprocessHandle => {
        const index = processes.push(() => {}) - 1
        const end: EndProcess = (code, cause) => processes[index]!(code, cause)
        return {
          pid: 45102,
          getForegroundProcess: () => null,
          write() {},
          resize() {},
          kill: () => end(0, SIGTERM),
          terminateOwnedTree: () => 'unavailable' as const,
          forceKill: () => end(0, SIGTERM),
          signal() {},
          onData() {},
          onExit(callback) {
            processes[index] = callback
          },
          dispose() {}
        }
      }
    })
    await server.start()
    cleanups.push(() => server.shutdown())
    const adapter = new DaemonPtyAdapter({ ...endpoint, readHostStopping })
    cleanups.push(() => adapter.dispose())
    const exits: DaemonPtyRouterExitEvent[] = []
    adapter.onExit((exit: DaemonPtyRouterExitEvent) => {
      exits.push(exit)
      void runtime.onPtyExit(exit.id, exit.code, undefined, {
        providerExitObserved: true,
        cause: exit.cause,
        hostLost: exit.hostLost
      })
    })
    for (let index = 1; index <= count; index += 1) {
      await adapter.spawn({ sessionId: `pty-${index}`, cols: 80, rows: 24 })
    }
    for (const { handle } of terminals) {
      await runtime.sendTerminal(
        handle,
        { text: 'ls', enter: true },
        { inputKind: 'driving', bypassPluginHooks: true }
      )
    }
    return {
      adapter,
      endAll: (code: number, cause?: TerminalExitCause) =>
        processes.forEach((end) => end(code, cause)),
      exits,
      savedTabs: () => Object.values(store.getWorkspaceSession().tabsByWorktree).flat()
    }
  }

  it.each<[string, number, TerminalExitCause | undefined]>([
    ['SIGTERM', 0, SIGTERM],
    ['SIGKILL, after the scope stop timed out', 0, { kind: 'signaled', signal: 9 }],
    ['a shell that turned the signal into a status', 143, { kind: 'exited', exitCode: 143 }],
    ['a daemon too old to report causes', 0, undefined]
  ])('keeps every saved tab: %s', async (_, code, cause) => {
    const { endAll, exits, savedTabs } = await runningTabs(3, async () => true)

    endAll(code, cause)

    await vi.waitFor(() => expect(exits).toHaveLength(3))
    expect(savedTabs()).toHaveLength(3)
    expect(exits[0]).toMatchObject({ code: -1, hostLost: true, hostStopping: true })
  })

  it('keeps the tabs once the server itself was told to stop, whatever systemd answers', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(2, async () => {
      shutdown.requested = true
      return false
    })

    endAll(0, SIGTERM)

    await vi.waitFor(() => expect(exits).toHaveLength(2))
    expect(savedTabs()).toHaveLength(2)
  })

  it('keeps the tab of a program that answers SIGTERM with a clean exit while the server stops', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(1, async () => false)
    shutdown.requested = true

    endAll(0, { kind: 'exited', exitCode: 0 })

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(savedTabs()).toHaveLength(1)
  })

  it('retires a terminal that a signal ends while its host keeps running', async () => {
    const { endAll, exits, savedTabs } = await runningTabs(1, async () => false)

    endAll(0, SIGTERM)

    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(exits[0]).toMatchObject({ code: 0, cause: SIGTERM })
    expect(savedTabs()).toHaveLength(0)
  })

  it('never asks the host about a clean exit or a requested close', async () => {
    const readHostStopping = vi.fn(async () => true)
    const { adapter, endAll, exits } = await runningTabs(1, readHostStopping)
    endAll(0, { kind: 'exited', exitCode: 0 })
    await vi.waitFor(() => expect(exits).toHaveLength(1))

    await adapter.spawn({ sessionId: 'closed', cols: 80, rows: 24 })
    await adapter.shutdown('closed', { immediate: true })
    await vi.waitFor(() => expect(exits).toHaveLength(2))

    expect(readHostStopping).not.toHaveBeenCalled()
  })
})
