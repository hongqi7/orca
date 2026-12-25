process.stdin.setRawMode(true)
process.stdin.on('data', (b) => process.stdout.write(b))
process.stdout.write('ready\r\n')
