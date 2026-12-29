import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { material } from './material.mjs'

const [action, mode, username, confirm] = process.argv.slice(2)
if (action === 'init' && !mode) {
  const { value, code } = await material()
  writeFileSync('.env.production.json', JSON.stringify({ VAULT_SECRET: value }), {
    flag: 'wx',
    mode: 0o600,
  })
  console.log('已生成 .env.production.json，请单独保存一次性管理员认领码：\n' + code)
} else if (action === 'reset-2fa' && ['--local', '--remote'].includes(mode)) {
  if (!/^[a-z0-9._-]{3,48}$/.test(username || '')) throw Error('请指定管理员用户名')
  if (mode === '--remote') {
    const cfg = JSON.parse(readFileSync('wrangler.jsonc', 'utf8')).d1_databases[0]
    if (!cfg.database_id || cfg.database_id.startsWith('00000000-0000') || confirm !== cfg.database_id)
      throw Error('远程操作须在最后一个参数填写目标数据库 ID 以确认环境')
  }
  const target = mode === '--local' ? [mode, '--persist-to', '.wrangler/local'] : [mode]
  const command = "INSERT INTO operator_resets VALUES('" + username + "')"
  execFileSync('wrangler', ['d1', 'execute', 'DB', ...target, '--command', command, '--json'])
  console.log('已撤销会话，管理员必须重新绑定验证器：' + username)
} else {
  console.error(
    'pnpm admin init | pnpm admin reset-2fa --local <username> | pnpm admin reset-2fa --remote <username> <database-id>',
  )
  process.exit(1)
}
