#!/usr/bin/env node
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { root, deploy, readConfig, channel, verifySite } from './deploy.mjs'
import { material } from './material.mjs'
import { cloud } from './cloud.mjs'
const [action = 'install', nameArg] = process.argv.slice(2)
const rl = createInterface({ input: stdin, output: stdout })
const ask = async (q) => (await rl.question(q + ' ')).trim()
const save = (path, value) => writeFileSync(path, value, { flag: 'wx', mode: 0o600 })
const quote = (s) => "'" + String(s).replaceAll("'", "''") + "'"
async function confirm(name) {
  if ((await ask('输入 Worker 名称 ' + name + ' 确认，直接回车退出')) !== name)
    throw Error('未确认，已退出')
}
async function main() {
  if (!['install', 'update', 'status', 'resume', 'reconcile'].includes(action)) {
    console.log('worker-2fa [install | resume | status | update | reconcile] [站点名称]')
    return
  }
  if (!channel.publicKey) throw Error('请从审核过的公开模板或已签名的发行包运行向导。')
  const base = resolve('.vault-install')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  if (!existsSync(join(base, '.gitignore'))) save(join(base, '.gitignore'), '*\n')
  const auth = cloud(base)
  let user
  try {
    user = auth.json('whoami')
  } catch {
    auth.run(['login'], true)
    user = auth.json('whoami')
  }
  if (!user.accounts?.length) throw Error('未找到可用的 Cloudflare 账号')
  user.accounts.forEach((x, i) => console.log(i + 1, x.name))
  const account =
    user.accounts.length === 1 ? user.accounts[0] : user.accounts[Number(await ask('选择账号序号')) - 1]
  if (!account) throw Error('无效账号')
  process.env.CLOUDFLARE_ACCOUNT_ID = account.id
  const name = nameArg || (await ask('Worker 名称（小写字母、数字及短横线）'))
  if (!/^[a-z][a-z0-9-]{1,47}[a-z0-9]$/.test(name)) throw Error('名称应为 3 到 49 位')
  const dir = join(base, name)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cfg = join(dir, 'wrangler.jsonc')
  const first = join(dir, 'first.json')
  const pending = join(dir, 'pending')
  const client = cloud(dir)
  if (!existsSync(cfg)) {
    if (action !== 'install') throw Error('没有本地站点记录，请核对安装目录和站点名称')
    console.log('新建', account.name, name, '数据库 ' + name + '-db，使用 workers.dev')
    await confirm(name)
    const config = JSON.parse(readFileSync(join(root, 'wrangler.example.jsonc')))
    config.name = name
    config.account_id = account.id
    config.workers_dev = true
    config.d1_databases = []
    save(cfg, JSON.stringify(config, null, 2))
    save(pending, 'new')
  }
  const config = readConfig(dir)
  if (config.name !== name || config.account_id !== account.id) throw Error('本机站点记录与账号不符')
  const creating = existsSync(pending)
  if (action === 'status') return deploy(dir, { check: true })
  if (action === 'reconcile') {
    await reconcile(client, name)
    if (creating) finish(dir)
    return
  }
  if (creating) {
    if (!['resume', 'install'].includes(action)) throw Error('首次安装未结束，请运行 resume')
    try {
      const history = client.json('deployments', 'list', '--name', name)
      if (history.length !== 0)
        throw Error('Worker 已存在。若是上次安装已提交，请先运行 reconcile 核实。')
    } catch (e) {
      if (!['10007', '10090'].includes(e.tag)) throw e
    }
    if (!config.d1_databases.length) {
      client.run(['d1', 'create', name + '-db', '--binding', 'DB', '--update-config'])
      if (!readConfig(dir).d1_databases.some((d) => d.binding === 'DB' && d.database_id))
        throw Error('未确认新数据库绑定，请检查配置，禁止重复创建')
    }
    if (!existsSync(first)) {
      const data = await material()
      save(join(dir, 'vault-service-backup.txt'), data.value)
      save(join(dir, 'vault-claim-once.txt'), data.code)
      save(first, JSON.stringify({ VAULT_SECRET: data.value }))
    }
    console.log(
      '请离线分开保存 ' + dir + ' 下的 vault-service-backup.txt 和 vault-claim-once.txt，勿上传该目录。',
    )
    await confirm(name)
    await deploy(dir, { cli: true, secrets: first })
  } else {
    if (action !== 'update') throw Error('站点已存在，请使用 status 或 update')
    const task = client.query(
      "SELECT base,target,id FROM upgrades WHERE state='approved' AND expires>unixepoch()",
    )[0]
    if (!task) throw Error('请先在管理后台确认目标版本，选择手动更新。')
    console.log('将升级', task.base, '→', task.target)
    await confirm(name)
    await deploy(dir, { cli: true, expected: task.id })
  }
  if (creating) finish(dir)
}
function finish(dir) {
  for (const file of ['pending', 'first.json'])
    if (existsSync(join(dir, file))) unlinkSync(join(dir, file))
  console.log('请在自己的站点输入认领码，绑定外部验证器。')
}
async function reconcile(client, name) {
  const origin = await ask('输入 Cloudflare 显示的站点 HTTPS 地址')
  const site = client.query('SELECT * FROM installation')[0]
  const job = client.query("SELECT * FROM upgrades WHERE state IN ('building','checking')")[0]
  console.log('仅在已确认没有正在执行的构建时继续。将核对运行版本，不恢复数据库。')
  await confirm(name)
  if (
    !job &&
    site.initial_build &&
    site.worker === name &&
    (await verifySite(origin, site.installed || channel.version, site.initial_build, 1))
  ) {
    client.query(
      'UPDATE installation SET installed=' +
        quote(site.installed || channel.version) +
        ',marker=initial_build,initial_build=NULL WHERE initial_build=' +
        quote(site.initial_build),
    )
  } else if (job && (await verifySite(origin, job.target, job.build, 1))) {
    client.query(
      'UPDATE installation SET installed=' +
        quote(job.target) +
        ',marker=' +
        quote(job.build) +
        ' WHERE site=' +
        quote(site.site),
    )
    client.query("UPDATE upgrades SET state='done' WHERE build=" + quote(job.build))
  } else if (job && site.marker && (await verifySite(origin, site.installed, site.marker, 1))) {
    client.query("UPDATE upgrades SET state='failed' WHERE build=" + quote(job.build))
  } else throw Error('无法匹配已有发布标识，请按恢复手册核对构建和部署记录')
  console.log('已核对线上版本')
}
try {
  await main()
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  rl.close()
}
