import { DaemonClient } from '../src/main/daemon/transport/client/daemon-client'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID as ru } from 'node:crypto'
// win.mjs ROUNDS OUT : released Node daemon versus this branch's Bun AOT daemon, on Windows
const [, , N, out] = process.argv,
  W = path.join(os.homedir(), 'winlab'),
  APP = path.join(W, 'app'),
  R = path.join(APP, 'resources'),
  G = path.join(W, 'gen'),
  HOST = path.join(W, 'orca-terminal-host.exe')
const EN = path.join(R, 'app.asar.unpacked', 'out', 'main', 'daemon-entry.js'),
  EXE = path.join(APP, 'Orca.exe'),
  LAB = process.env.LAB
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  q = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]
const ps = (s) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', s], { encoding: 'utf8' }).trim()
const cpu = (p) =>
  Math.round(+ps(`(Get-Process -Id ${p}).TotalProcessorTime.TotalMilliseconds`).replace(',', '.'))
// pd = private working set, pss = committed private bytes (names kept for lab.py)
const mem = (p) => {
  const [a, b, c] = ps(
    `$x=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "IDProcess=${p}"; "$($x.WorkingSetPrivate) $($x.PrivateBytes) $($x.WorkingSet)"`
  )
    .split(' ')
    .map((v) => +v / 1048576)
  return { pd: a, pss: b, ws: c }
}
const KINDS = process.env.KINDS.split(','),
  CC = +process.env.CC,
  ARMS = process.env.ARMS.split(',')
for (let i = 0; i < +N; i++) {
  for (let j = 0; j < ARMS.length; j++) {
    const arm = ARMS[(i % 2 ? ARMS.length - 1 - j + i : j + i) % ARMS.length],
      bun = arm.startsWith('aot')
    const d = path.join(W, 'h', `${i}-${arm}`)
    fs.mkdirSync(path.join(d, 'daemon'), { recursive: true })
    const S = `\\\\.\\pipe\\orca-lab-${process.pid}-${ru()}`,
      T = path.join(d, 'daemon', 'd.token')
    const a = [
      '--socket',
      S,
      '--token',
      T,
      '--pid-record',
      path.join(d, 'daemon', 'd.pid'),
      '--launch-nonce',
      ru(),
      '--entry-path',
      EN,
      '--app-version',
      '1.4.322',
      '--spawner-exec-path',
      EXE
    ]
    const env = {
      ...process.env,
      ORCA_USER_DATA_PATH: d,
      ELECTRON_RUN_AS_NODE: '1',
      ORCA_TELEMETRY_DISABLED: '1',
      DO_NOT_TRACK: '1',
      ORCA_TERMINAL_HOST_BIN: HOST,
      ORCA_APP_RESOURCES_PATH: R,
      ...(bun
        ? { BUN_OPTIONS: '--smol', ORCA_LAB_BATCH_MS: { aot: '2', aot1: '1', aotimm: '-1' }[arm] }
        : {})
    }
    const t0 = performance.now()
    const c = spawn(
      bun ? path.join(W, 'aot', 'orca-runtime.exe') : EXE,
      bun ? ['--orca-internal-child', 'daemon-entry', ...a] : ['--max-semi-space-size=4', EN, ...a],
      { cwd: d, env, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }
    )
    let err = ''
    c.stderr.on('data', (b) => (err += b))
    await new Promise((r, x) => {
      c.on('message', (m) => m.type === 'ready' && r())
      c.on('error', x)
      c.on('exit', (v) => x(new Error(`${arm} exit ${v} ${err}`)))
    })
    const rec = { i, arm, load: 0, ready: performance.now() - t0, cells: {} },
      cl = new DaemonClient({ socketPath: S, tokenPath: T })
    await cl.ensureConnected()
    const on = {},
      heard = {}
    cl.onEvent((e) => {
      if (e.event === 'data') {
        const id = e.sessionId ?? e.payload?.sessionId,
          x = String(e.payload?.data ?? '')
        heard[id] = ((heard[id] ?? '') + x).slice(-3000)
        on[id]?.(x)
      }
    })
    const until = (id, mark, ms = 180000) => {
      let tail = ''
      return Promise.race([
        new Promise(
          (r) =>
            (on[id] = (x) => {
              const y = tail + x
              tail = y.slice(-64)
              if (y.includes(mark)) {
                r(true)
              }
            })
        ),
        sleep(ms).then(() => false)
      ])
    }
    const need = async (p, id, what) => {
      if (!(await p)) {
        throw new Error(`${arm}: no ${what}; heard ${JSON.stringify(heard[id])}; ${err}`)
      }
    }
    const w = (id, data) => cl.notify('write', { sessionId: id, data })
    const open = async () => {
      const id = ru(),
        p = until(id, '>', 60000)
      await cl.request(
        'createOrAttach',
        { sessionId: id, cols: 120, rows: 30, cwd: d, shellOverride: 'cmd.exe' },
        60000
      )
      await need(p, id, 'prompt')
      return id
    }
    const A = await open(),
      B = await open()
    const flood = (mark, ...f) =>
      w(
        A,
        `node "${path.join(LAB, 'flood.mjs')}" ${mark} ${f.map((x) => `"${path.join(G, x)}"`).join(' ')}\r`
      )
    w(A, 'chcp 65001\r')
    await sleep(1000)
    const r = until(B, 'ready', 60000)
    w(B, `node "${path.join(LAB, 'echo.mjs')}"\r`)
    await need(r, B, 'echo helper')
    const tk = until(A, 'ZwarmQ')
    flood('warm')
    await need(tk, A, 'flood helper')
    rec.mem0 = mem(c.pid)
    const cells = KINDS.map((k) => `${k}-8m`)
    if (i % 2) {
      cells.reverse()
    }
    for (const k of cells) {
      const m = k.replace('-', ''),
        c0 = cpu(c.pid),
        p = until(A, `Z${m}Q`),
        t = performance.now()
      flood(m, k)
      await need(p, A, k)
      const ms = performance.now() - t
      rec.cells[k] = [ms, cpu(c.pid) - c0]
      await sleep(250)
    }
    const echo = async (n, stop, gap = 15) => {
      const lat = []
      for (let k = 0; k < n && !stop?.(); k++) {
        const t = performance.now(),
          p = new Promise((v) => {
            on[B] = () => v(performance.now() - t)
          })
        w(B, 'x')
        lat.push(await Promise.race([p, sleep(5000).then(() => 5000)]))
        await sleep(gap + (k % 7))
      }
      return lat
    }
    const idle = await echo(80)
    rec.typeIdle = [q(idle, 0.5), q(idle, 0.95)]
    let done = false
    const fl = until(A, 'ZtypeQ').then((v) => {
      done = true
      return v
    })
    flood('type', 'plain-23m', 'colour-23m')
    await sleep(400)
    const busy = await echo(400, () => done, 5)
    await need(fl, A, 'typing flood')
    rec.typeFlood = [q(busy, 0.5), q(busy, 0.95), Math.max(...busy), busy.length]
    rec.ctrlc = []
    for (let k = 0; k < CC; k++) {
      let last = 0
      on[A] = () => (last = performance.now())
      flood('cc', 'plain-23m', 'colour-23m', 'plain-23m', 'colour-23m')
      await sleep(700 + ((k * 37) % 101))
      const t = performance.now()
      w(A, '\x03')
      await sleep(200)
      while (performance.now() - last < 200) {
        await sleep(10)
      }
      rec.ctrlc.push(+Math.max(0, last - t).toFixed(2))
    }
    rec.layer = ps(
      "(Get-Process conhost,OpenConsole -ErrorAction SilentlyContinue | Group-Object Name | ForEach-Object { $_.Name + '=' + $_.Count }) -join ' '"
    )
    rec.mem1 = mem(c.pid)
    await sleep(20000)
    rec.mem20 = mem(c.pid)
    fs.appendFileSync(out, `${JSON.stringify(rec)}\n`)
    console.log(arm, JSON.stringify(rec))
    cl.disconnect()
    let h = 0
    try {
      h = JSON.parse(fs.readFileSync(path.join(d, 'daemon', 'pty-host-v2.pid'), 'utf8')).pid
    } catch {}
    c.removeAllListeners('exit')
    for (const p of [c.pid, h]) {
      try {
        if (p) {
          process.kill(p, 'SIGKILL')
        }
      } catch {}
    }
    await sleep(500)
  }
}
process.exit(0)
