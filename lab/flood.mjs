import fs from 'node:fs'
const [, , mark, ...files] = process.argv
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8')
  for (let i = 0; i < s.length; i += 32768) {
    process.stdout.write(s.slice(i, i + 32768))
  }
}
process.stdout.write(`\x1b[0m\r\nZ${mark}Q\r\n`)
