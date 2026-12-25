import { RustPtyHostClient } from '../src/main/pty/rust-pty-host/rust-pty-host-client'
import { resolveBundledConptyDllPath } from '../src/main/pty/rust-pty-host/rust-pty-conpty-path'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// bare.mjs PRESSES ROUNDS OUT : Ctrl+C with no daemon; the number is reader work in ms per MB
const [, , P, N, out] = process.argv
const W = path.join(os.homedir(), 'winlab')
const HOST = path.join(W, 'orca-terminal-host.exe')
const LAB = process.env.LAB
const COSTS = [0, 12, 25, 45]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
console.log('terminal layer', await resolveBundledConptyDllPath(HOST))
for (let i = 0; i < +N; i++) {
  for (let j = 0; j < COSTS.length; j++) {
    const cost = COSTS[(i + j) % COSTS.length]
    const c = new RustPtyHostClient(HOST, () => {})
    const t = await c.spawnPty('cmd.exe', [], { cols: 120, rows: 30, cwd: W, env: process.env })
    let last = 0
    let chars = 0
    t.onData((x) => {
      const end = performance.now() + (x.length / 1e6) * cost
      while (performance.now() < end) {}
      chars += x.length
      last = performance.now()
    })
    await sleep(1500)
    t.write('chcp 65001\r')
    await sleep(1000)
    const f = ['plain-23m', 'colour-23m', 'plain-23m', 'colour-23m']
      .map((x) => `"${path.join(W, 'gen', x)}"`)
      .join(' ')
    const ctrlc = []
    const rate = []
    for (let k = 0; k < +P; k++) {
      chars = 0
      const s = performance.now()
      t.write(`node "${path.join(LAB, 'flood.mjs')}" cc ${f}\r`)
      await sleep(700 + ((k * 37) % 101))
      const t0 = performance.now()
      rate.push(chars / 1e3 / (t0 - s))
      t.write('\x03')
      await sleep(200)
      while (performance.now() - last < 200) {
        await sleep(10)
      }
      ctrlc.push(+Math.max(0, last - t0).toFixed(2))
    }
    const rec = { i, arm: `bare${cost}`, ctrlc, rate }
    fs.appendFileSync(out, `${JSON.stringify(rec)}\n`)
    const m = [...ctrlc].sort((a, b) => a - b)
    console.log(rec.arm, 'median', m[m.length >> 1], 'p90', m[Math.floor(m.length * 0.9)])
    t.kill()
    await c.shutdown().catch(() => {})
    await sleep(500)
  }
}
process.exit(0)
