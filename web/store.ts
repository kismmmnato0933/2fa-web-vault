import { ref, shallowRef } from 'vue'
import { validLockMinutes } from '../shared/auto-lock'
import { decode, open, aes, itemAAD, seal, master, type Profile, type WireItem } from '../shared/crypto'
import { recordSchema, type Entry, type RecordItem } from '../shared/tools'
// Session presence only controls labels. The server checks the cookie on every unlock.
export const sessionActive = ref(false)
export const me = ref<Profile | null>(null),
  items = ref<RecordItem[]>([]),
  authDialog = ref(''),
  toast = ref(''),
  problem = ref(''),
  locked = ref(false)
const vault = shallowRef<CryptoKey>()
let generation = 0,
  noticeTimer = 0,
  fetchId = 0
export function notify(t: string) {
  toast.value = t
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => (toast.value = ''), 2300)
}
export function message(e: unknown) {
  return e instanceof ApiError || (e instanceof Error && e.name === 'Error')
    ? e.message
    : '操作失败，请检查输入或重新登录'
}
export class ApiError extends Error {
  constructor(
    public status: number,
    text: string,
  ) {
    super(text)
  }
}
export async function api<T = any>(
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  version?: number,
  owner = me.value?.id,
): Promise<T> {
  let r: Response
  try {
    r = await fetch('/api/v1' + path, {
      method,
      cache: 'no-store',
      signal: path === '/auth/logout' ? AbortSignal.timeout(10000) : undefined,
      headers: {
        'X-Vault': '1',
        ...(owner ? { 'X-Vault-Owner': owner } : {}),
        'Content-Type': 'application/json',
        ...(version ? { 'If-Match': '"' + version + '"' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw Error('网络连接失败，请检查连接后重试')
  }
  const data: any = await r.json().catch(() => null)
  if (
    r.ok &&
    method === 'POST' &&
    [
      '/auth/login/finish',
      '/auth/register',
      '/auth/recovery/start',
      '/auth/recovery/finish',
      '/security/2fa/confirm',
      '/security/2fa/disable',
      '/security/password',
      '/security/recovery-key',
    ].includes(path)
  )
    otherTabsLock()
  if (!r.ok || data === null) {
    if (r.status === 401) {
      sessionActive.value = false
      if (me.value) lock()
    }
    throw new ApiError(r.status, data?.error || '服务响应异常')
  }
  return data
}
export function forget() {
  generation++
  vault.value = undefined
  items.value = []
  problem.value = ''
  toast.value = ''
  me.value = null
  locked.value = true
}
export function lock() {
  forget()
  authDialog.value = 'unlock'
}
export const channel = 'BroadcastChannel' in window ? new BroadcastChannel('vault-activity') : null
function otherTabsLock() {
  channel?.postMessage('lock')
}
export const logoutProblem = ref('')
let logoutOwner = ''
export async function logout() {
  const id = me.value?.id || logoutOwner
  if (!id) return
  logoutOwner = id
  logoutProblem.value = ''
  const request = api('/auth/logout', {}, 'POST', undefined, id)
  lock()
  otherTabsLock()
  try {
    await request
  } catch {
    if (!me.value && logoutOwner === id)
      logoutProblem.value = '本机已锁定，未能确认服务器退出。请联网后重试。'
    return
  }
  location.replace('/tools/2fa')
}
export async function unlock(profile: Profile, credential: CryptoKey | string) {
  if (profile.scope !== 'full') throw Error('请先完成登录验证')
  const stamp = generation
  const { wrapped, salt } = await api('/vault/keys', undefined, 'GET', undefined, profile.id)
  if (stamp !== generation) return
  const key =
    typeof credential === 'string' ? (await master(credential, salt, profile.username)).key : credential
  const raw = await open(key, wrapped, 'master:' + profile.id).catch(() => {
    throw Error('密码库解锁失败，请核对主密码或使用恢复密钥')
  })
  const k = await aes(decode(raw))
  if (stamp !== generation) return
  generation++
  vault.value = k
  logoutOwner = ''
  logoutProblem.value = ''
  sessionActive.value = true
  me.value = profile
  locked.value = false
  items.value = []
  authDialog.value = ''
  await refresh()
}
export async function verifyPassword(password: string) {
  const { salt, wrapped } = await api('/vault/keys')
  const u = me.value!
  const cred = await master(password, salt, u.username)
  const raw = await open(cred.key, wrapped, 'master:' + u.id).catch(() => {
    throw Error('主密码不正确')
  })
  return { raw, proof: cred.proof }
}
export async function saveAutoLock(minutes: number) {
  const owner = me.value
  if (!owner || !validLockMinutes(minutes)) throw Error('请检查自动锁定时长')
  const saved = await api<{ autoLockMinutes: number }>('/security/auto-lock', {
    autoLockMinutes: minutes,
  })
  if (owner !== me.value) return
  if (saved.autoLockMinutes !== minutes) throw Error('时长未保存，请刷新重试')
  owner.autoLockMinutes = saved.autoLockMinutes
  channel?.postMessage({ type: 'auto-lock', owner: owner.id })
  notify('已设置为闲置 ' + minutes + ' 分钟后锁定')
}

export async function refresh() {
  if (!me.value || !vault.value) return
  const stamp = generation,
    seq = ++fetchId,
    uid = me.value.id,
    initialMinutes = me.value.autoLockMinutes,
    k = vault.value
  try {
    let after = '',
      bad = 0
    const list: RecordItem[] = []
    do {
      const page = await api<{ autoLockMinutes: number; items: WireItem[]; next: string | null }>(
        '/vault/items?after=' + after,
      )
      if (generation !== stamp || seq !== fetchId || !me.value) return
      // A settings save can finish while this page is in flight.
      if (
        !after &&
        me.value.autoLockMinutes === initialMinutes &&
        validLockMinutes(page.autoLockMinutes)
      ) {
        me.value.autoLockMinutes = page.autoLockMinutes
      }
      for (const w of page.items) {
        if (generation !== stamp || seq !== fetchId) return
        try {
          const data = recordSchema.parse(
            JSON.parse(await open(k, w.box!, itemAAD(uid, w.id, w.version))),
          )
          list.push({ ...data, id: w.id, version: w.version, updated: w.updated })
        } catch {
          bad++
        }
      }
      after = page.next || ''
    } while (after)
    if (generation !== stamp || seq !== fetchId) return
    items.value = list.sort((a, b) => b.updated - a.updated)
    problem.value = bad ? bad + ' 条记录未能解密，已保留原始数据，请检查备份。' : ''
    return !bad
  } catch (e) {
    if (generation === stamp && seq === fetchId) problem.value = message(e)
  }
}
export function prepare(data: Entry, id: string = crypto.randomUUID(), version = 1) {
  const result = recordSchema.safeParse(data)
  if (!result.success) throw Error('请检查必填项、字段长度和验证码参数')
  return seal(vault.value!, JSON.stringify(result.data), itemAAD(me.value!.id, id, version)).then(
    (box) => ({ id, box }),
  )
}
export async function save(data: Entry, item?: RecordItem) {
  const owner = me.value
  const w = await prepare(data, item?.id, (item?.version || 0) + 1)
  if (!owner || me.value !== owner) throw Error('登录账号已变更，请重新登录')
  await api('/vault/items' + (item ? '/' + item.id : ''), w, item ? 'PUT' : 'POST', item?.version)
  await refresh()
  return w.id
}
export async function remove(item: RecordItem) {
  await api('/vault/items/' + item.id, {}, 'DELETE', item.version)
  await refresh()
}
export function download(text: string, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
export function openAuth(mode = 'login') {
  locked.value = false
  authDialog.value = mode
}
export const time = ref(Date.now())
