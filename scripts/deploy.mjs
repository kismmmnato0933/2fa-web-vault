import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { experimental_readRawConfig } from 'wrangler'
import { getBundle, unpack } from './bundle.mjs'
import { cloud } from './cloud.mjs'
import { newer } from '../shared/releases.mjs'
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const channel = JSON.parse(readFileSync(join(root, 'shared/channel.json')))
const quote = (s) => "'" + String(s).replaceAll("'", "''") + "'"
export function readConfig(dir) {
  return experimental_readRawConfig({ config: join(dir, 'wrangler.jsonc') }).rawConfig
}
export function productionOnly(env) {
  if (env.WORKERS_CI === '1' && env.WORKERS_CI_BRANCH !== (env.VAULT_PRODUCTION_BRANCH || 'main'))
    throw Error('只允许在生产分支执行部署')
}
export function planUpdate(site, job, request, now) {
  if (site.paused) throw Error('站点已暂停发布，请先核对回滚版本')
  if (!job) return site.installed
  if (job.state !== 'approved') throw Error('上一次部署结果待核对，请先确认线上版本')
  if (
    job.site !== site.site ||
    job.base !== site.installed ||
    !newer(job.target, job.base) ||
    job.expires <= now
  )
    throw Error('更新确认已失效')
  if (job.manual && request !== job.id) throw Error('请在仓库 update-request.txt 填入本次确认编号')
  return job.target
}
export async function verifySite(url, version, marker, tries = 10) {
  const origin = new URL(url)
  if (origin.protocol !== 'https:' || origin.username || origin.password) throw Error('站点地址无效')
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(origin.origin + '/api/v1/setup/status', {
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      })
      const s = await r.json()
      if (
        r.ok &&
        s.version === version &&
        s.marker === marker &&
        ['claim', 'ready', 'expired'].includes(s.state)
      )
        return true
    } catch {}
    if (i + 1 < tries) await new Promise((r) => setTimeout(r, 3500))
  }
  return false
}
export async function deploy(
  dir,
  { cli = false, secrets, expected, check = false } = {},
  provider = cloud,
) {
  productionOnly(process.env)
  const config = readConfig(dir)
  const db = config.d1_databases?.find((b) => b.binding === 'DB')
  if (!db?.database_id || /^0[0-]+$/.test(db.database_id) || !config.name)
    throw Error('请先完成 DB 绑定')
  const { query, json } = provider(dir)
  const tableExists = query("SELECT 1 FROM sqlite_master WHERE name='installation'").length
  if (
    (!tableExists || !query('SELECT worker FROM installation WHERE worker IS NOT NULL').length) &&
    query("SELECT 1 FROM sqlite_master WHERE name='users'").length &&
    query('SELECT 1 FROM users LIMIT 1').length
  )
    throw Error('检测到已有密码库，首次安装请使用新的 D1 数据库')
  const site = tableExists ? query('SELECT * FROM installation WHERE id=1')[0] : {}
  if (site.initial_build && !check)
    throw Error('上次安装尚未核对。请先查看构建记录，使用 reconcile 或按恢复手册处理。')
  if (site.worker && site.worker !== config.name) throw Error('站点名称不匹配，请核对数据库')
  if (tableExists && !check)
    query("UPDATE upgrades SET state='cancelled' WHERE state='approved' AND expires<=unixepoch()")
  const job = tableExists
    ? query("SELECT * FROM upgrades WHERE state IN ('approved','building','checking')")[0]
    : null
  if (check) {
    console.log(
      '当前版本',
      site.installed || '尚未安装',
      '待处理',
      job?.target || '无',
      job?.state || '',
    )
    return
  }
  if (expected && expected !== job?.id) throw Error('版本确认已变化')
  const path = join(dir, 'update-request.txt')
  const request = cli ? job?.id : existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
  const version = planUpdate(site, job, request, Math.floor(Date.now() / 1000)) || channel.version
  if (secrets && site.installed) throw Error('已安装站点不能重复写入服务密钥')
  const { release, files } = await getBundle(
    root,
    channel,
    version,
    job ? JSON.parse(job.manifest) : undefined,
  )
  if (job && release.digest !== job.digest) throw Error('审批摘要不符')
  const stage = mkdtempSync(join(tmpdir(), 'vault-build-'))
  const build = randomUUID()
  let claimed = false,
    uploading = false
  try {
    unpack(stage, files)
    const cfg = {
      ...config,
      main: 'index.js',
      assets: { ...config.assets, directory: './dist' },
      d1_databases: [{ ...db, migrations_dir: 'migrations' }],
      vars: { ...config.vars, VAULT_BUILD: build },
    }
    writeFileSync(join(stage, 'wrangler.jsonc'), JSON.stringify(cfg))
    const { run } = provider(stage)
    run(['deploy', '--dry-run', '--no-bundle'])
    if (job) {
      const bookmark = json('d1', 'time-travel', 'info', 'DB').bookmark
      if (!bookmark) throw Error('未能取得恢复书签')
      const rows = query(
        "UPDATE upgrades SET state='building',build=" +
          quote(build) +
          ',bookmark=' +
          quote(bookmark) +
          ' WHERE id=' +
          quote(job.id) +
          " AND site=(SELECT site FROM installation) AND base=(SELECT installed FROM installation) AND state='approved' AND expires>unixepoch() RETURNING id",
      )
      if (!rows.length) throw Error('更新已取消、失效或被其他构建领取')
      claimed = true
      console.log('已记录恢复书签。正在安装', version)
    }
    if (site.installed && !job) {
      const locked = query(
        'UPDATE installation SET initial_build=' +
          quote(build) +
          ' WHERE installed=' +
          quote(site.installed) +
          " AND paused=0 AND initial_build IS NULL AND NOT EXISTS(SELECT 1 FROM upgrades WHERE state IN ('approved','building','checking')) RETURNING site",
      )
      if (!locked.length) throw Error('构建状态已变化，请重新核对站点')
    }
    // A plain rebuild never follows the upstream main branch.
    run(['d1', 'migrations', 'apply', 'DB', '--remote'])
    const args = ['deploy', '--no-bundle', '--keep-vars']
    if (secrets) args.push('--secrets-file', resolve(secrets))
    if (
      !site.installed &&
      !query(
        'UPDATE installation SET initial_build=' +
          quote(build) +
          ',worker=' +
          quote(config.name) +
          ' WHERE installed IS NULL AND initial_build IS NULL RETURNING site',
      ).length
    )
      throw Error('上次安装待核对，请先确认是否已发布')
    uploading = true
    const output = run(args)
    if (claimed) query("UPDATE upgrades SET state='checking' WHERE build=" + quote(build))
    const custom = config.routes?.find((x) => x.custom_domain)?.pattern
    const origin = custom ? 'https://' + custom : output.match(/https:\/\/[\w.-]+\.workers\.dev\b/)?.[0]
    if (!origin || !(await verifySite(origin, version, build)))
      throw Error('部署已提交，版本未核实。请检查域名、运行时机密及构建历史，不要重复迁移。')
    query(
      'UPDATE installation SET worker=' +
        quote(config.name) +
        ',installed=' +
        quote(version) +
        ',marker=' +
        quote(build) +
        ',initial_build=NULL WHERE id=1',
    )
    if (claimed) query("UPDATE upgrades SET state='done' WHERE build=" + quote(build))
    console.log('已验证 v' + version, origin)
    return origin
  } catch (e) {
    if (!claimed && site.installed && !uploading)
      query('UPDATE installation SET initial_build=NULL WHERE initial_build=' + quote(build))
    if (claimed && !uploading) query("UPDATE upgrades SET state='failed' WHERE build=" + quote(build))
    throw e
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await deploy(process.cwd()).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
