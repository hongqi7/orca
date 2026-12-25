const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)]
const spin = (ms) => {
  const end = performance.now() + ms
  while (performance.now() < end) {}
}
const once = (ms) =>
  new Promise((r) => {
    const t = performance.now()
    const f = () => r(performance.now() - t)
    if (ms === 'immediate') {
      setImmediate(f)
    } else {
      setTimeout(f, ms)
    }
  })
const kind = 'bun' in process.versions ? 'bun' : 'node'
for (const work of [0, 1, 3]) {
  for (const ms of [1, 2, 3, 'immediate']) {
    const got = []
    for (let i = 0; i < 400; i++) {
      // Work first in the same turn, as the daemon does when it handles output
      await new Promise((r) => setImmediate(r))
      spin(work)
      got.push(await once(ms))
    }
    const row = [0.05, 0.5, 0.95].map((p) => q(got, p).toFixed(2)).join(' ')
    console.log(`${process.env.ARM ?? kind} work ${work} timer ${ms}: ${row}`)
  }
}
