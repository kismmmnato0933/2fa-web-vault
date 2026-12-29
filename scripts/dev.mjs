import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { material } from './material.mjs'
import { build } from 'vite'
mkdirSync('dist', { recursive: true })
const vars = '.dev.vars.local'
const local = ['--local', '--persist-to', '.wrangler/local']
const configured = existsSync(vars)
if (!configured || process.argv.includes('--renew-claim')) {
  const { value, code } = await material(configured)
  if (configured) {
    const lines = readFileSync(vars, 'utf8')
      .split(/\r?\n/)
      .filter((s) => !s.startsWith('VAULT_BOOTSTRAP='))
    writeFileSync(vars, lines.join('\n').trimEnd() + '\nVAULT_BOOTSTRAP=' + value + '\n')
  } else {
    writeFileSync(vars, 'VAULT_SECRET=' + value + '\n', { mode: 0o600, flag: 'wx' })
  }
  console.log('本地一次性管理员认领码：\n' + code)
}
execFileSync('wrangler', ['d1', 'migrations', 'apply', 'DB', ...local], {
  stdio: ['ignore', 'inherit', 'inherit'],
})
const watcher = await build({ build: { watch: {} } })
let server
watcher.on('event', (ev) => {
  if (ev.code === 'END' && !server) {
    server = spawn(
      'wrangler',
      [
        'dev',
        ...local,
        '--env-file',
        vars,
        '--ip',
        '127.0.0.1',
        '--port',
        '8787',
        '--show-interactive-dev-session=false',
      ],
      { stdio: 'inherit' },
    )
    server.on('exit', async (code) => {
      await watcher.close()
      process.exit(code ?? 0)
    })
  }
})
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    server?.kill(sig)
    watcher.close()
  })
