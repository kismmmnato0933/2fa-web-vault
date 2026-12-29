<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ShieldCheck, Download } from '@lucide/vue'
import { master, provision, rescue, open, token, seal, type Profile } from '../shared/crypto'
import {
  api as request,
  ApiError,
  authDialog,
  me,
  sessionActive,
  locked,
  unlock,
  verifyPassword,
  download,
  message,
  forget,
  logout,
  logoutProblem,
} from './store'
import Modal from './Modal.vue'
import Copy from './Copy.vue'
import type { RegistrationMode, RegistrationSettings } from '../shared/registration'
const router = useRouter(),
  route = useRoute()
const initial = authDialog.value
const confirmNew = ref('')
const claiming = ref(false)
let activeSession: Profile | undefined
const stage = ref(['unlock', 'login', 'save'].includes(initial) ? 'checking' : initial),
  name = ref(me.value?.username || ''),
  pass = ref(''),
  pass2 = ref(''),
  inv = ref(''),
  mode = ref<RegistrationMode>(),
  code = ref(''),
  saved = ref(''),
  recover = ref(''),
  challenge = ref(''),
  seed = ref(''),
  qr = ref(''),
  busy = ref(false),
  backup = ref(false),
  error = ref(''),
  next = ref('login')
let credential: CryptoKey | undefined,
  raw = ''
let recovery: { uid: string; ticket: string; username: string } | undefined
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  recovery = undefined
  credential = undefined
  raw = ''
  saved.value = ''
  seed.value = ''
  qr.value = ''
})
async function api<T = any>(path: string, body?: unknown) {
  if (disposed) throw Error('验证已结束')
  const data = await request<T>(path, body)
  if (disposed) throw Error('验证已结束')
  return data
}
const titles: Record<string, string> = {
  checking: '检查登录状态',
  login: '登录密码库',
  unlock: '解锁密码库',
  register: '注册账号',
  recover: '恢复密码库',
  reset: '设置新主密码',
  backup: '保存密码库恢复密钥',
  codes: '保存一次性备用码',
  mfa: '双因素验证',
  bind: '绑定验证器',
  enable: '启用登录 2FA',
  disable: '关闭登录 2FA',
  change: '更改主密码',
  rotate: '重新生成恢复密钥',
}
const force = computed(() => busy.value || ['backup', 'codes'].includes(stage.value))
function change(s: string) {
  error.value = ''
  stage.value = s
  if (s === 'register') loadRegistration()
  pass.value = ''
  pass2.value = ''
  confirmNew.value = ''
  code.value = ''
  recover.value = ''
  backup.value = false
  seed.value = ''
  qr.value = ''
}
function close() {
  if (force.value) return
  if (locked.value || ['bind', 'mfa', 'reset'].includes(stage.value)) {
    location.replace('/tools/2fa')
    return
  }
  authDialog.value = ''
  if (!me.value && !route.path.startsWith('/tools/')) router.replace('/tools/2fa')
}
async function enroll(proof?: string) {
  const r = await api('/security/2fa/enroll', { proof })
  change('bind')
  seed.value = r.seed
  challenge.value = r.challenge
  const QR = await import('qrcode')
  qr.value = await QR.toDataURL(
    'otpauth://totp/Vault:' + encodeURIComponent(name.value) + '?secret=' + r.seed + '&issuer=Vault',
    { width: 208, margin: 2 },
  )
}
async function enterVault(p: Profile, key: CryptoKey | string) {
  if (disposed || p.scope !== 'full' || p.username !== name.value) throw Error('会话已变更，请重新登录')
  await unlock(p, key)
  if (me.value?.id !== p.id) return
  if (route.params.auth || (initial !== 'save' && route.path.startsWith('/tools/')))
    await router.replace('/vault/accounts')
}
async function proceed(scope: string) {
  if (scope === 'bind') return enroll()
  if (scope === 'full') {
    const p = await api<Profile>('/session')
    if (!credential) throw Error('请重新登录')
    return enterVault(p, credential)
  }
  if (scope === 'recover') {
    const p = await api<Profile>('/session')
    const k = await api('/vault/keys')
    if (p.username !== name.value || p.id !== k.uid || !k.ticket)
      throw Error('恢复会话已更改，请重新验证')
    recovery = { uid: k.uid, ticket: k.ticket, username: p.username }
    raw = await open(credential!, k.backup, 'rescue:' + p.id)
    change('reset')
    return
  }
  if (scope === 'mfa' || scope === 'recover-mfa') {
    change('mfa')
    return
  }
  change('login')
}
async function checkSession() {
  busy.value = true
  error.value = ''
  try {
    const p = await api<Profile>('/session')
    sessionActive.value = p.scope === 'full'
    activeSession = sessionActive.value ? p : undefined
    name.value = p.username
    change(activeSession ? 'unlock' : 'login')
  } catch (e) {
    if (disposed) return
    if (e instanceof ApiError && e.status === 401) {
      activeSession = undefined
      change('login')
    } else error.value = '无法确认登录状态，请检查网络后重试。'
  } finally {
    busy.value = false
  }
}
async function loadRegistration() {
  busy.value = true
  error.value = ''
  try {
    const { state } = await api<{ state: string }>('/setup/status')
    if (state === 'expired') throw Error('认领码已过期，请用部署向导换码')
    claiming.value = state === 'claim'
    mode.value = claiming.value ? 'invite' : (await api<RegistrationSettings>('/auth/registration')).mode
    if (mode.value === 'public') inv.value = ''
  } catch (e) {
    mode.value = undefined
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  if (stage.value === 'checking') return checkSession()
  if (stage.value === 'register') return loadRegistration()
})
async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const s = stage.value,
      username = (name.value = name.value.trim().toLowerCase())
    if (s === 'checking') return await checkSession()
    if (s === 'register' && !mode.value) return await loadRegistration()
    if (s === 'register' || s === 'reset') {
      if (pass.value !== pass2.value) throw Error('两次输入的密码不同')
      if (s === 'reset' && (!raw || !recovery)) throw Error('请重新验证恢复密钥')
      const id = s === 'register' ? crypto.randomUUID() : recovery!.uid
      const p = await provision(
        s === 'reset' ? recovery!.username : username,
        pass.value,
        id,
        s === 'reset' ? raw : undefined,
      )
      const r =
        s === 'register'
          ? await api('/auth/register', {
              username,
              id,
              invite: mode.value === 'invite' ? inv.value : undefined,
              ...p.body,
            })
          : await api('/auth/recovery/finish', { ...p.body, ...recovery })
      credential = p.login.key
      raw = ''
      saved.value = p.code
      inv.value = ''
      next.value = r.scope || 'login'
      change('backup')
    } else if (s === 'backup' || s === 'codes') {
      await proceed(next.value)
      saved.value = ''
    } else if (s === 'unlock') {
      if (!activeSession) return await checkSession()
      await enterVault(activeSession, pass.value)
    } else if (s === 'login') {
      const { salt } = await api('/auth/login/start', { username })
      const k = await master(pass.value, salt, username)
      credential = k.key
      await proceed((await api('/auth/login/finish', { username, proof: k.proof })).scope)
    } else if (s === 'recover') {
      const k = await rescue(recover.value, username)
      credential = k.key
      await proceed((await api('/auth/recovery/start', { username, proof: k.proof })).scope)
    } else if (s === 'mfa') {
      const r = await api('/auth/2fa/' + (backup.value ? 'backup' : 'verify'), {
        code: code.value.trim(),
      })
      code.value = ''
      await proceed(r.scope)
    } else if (s === 'bind') {
      const r = await api('/security/2fa/confirm', { challenge: challenge.value, code: code.value })
      saved.value = r.codes.join('\n')
      next.value = 'login'
      if (me.value) {
        forget()
      }
      change('codes')
    } else {
      if (s === 'change' && pass2.value !== confirmNew.value) throw Error('两次新密码不一致')
      const { proof, raw } = await verifyPassword(pass.value)
      const id = me.value!.id
      if (s === 'enable') return await enroll(proof)
      if (s === 'disable') {
        await api('/security/2fa/disable', { proof, code: code.value })
        forget()
        change('login')
        return
      }
      if (s === 'rotate') {
        const key = 'V1-' + token(),
          rec = await rescue(key, username)
        await api('/security/recovery-key', {
          proof,
          recovery: rec.proof,
          backup: await seal(rec.key, raw, 'rescue:' + id),
          code: code.value || undefined,
        })
        saved.value = key
      } else {
        const p = await provision(username, pass2.value, id, raw)
        await api('/security/password', { ...p.body, old: proof, code: code.value || undefined })
        saved.value = p.code
      }
      forget()
      next.value = 'login'
      change('backup')
    }
  } catch (e) {
    if (stage.value === 'unlock' && e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      change('checking')
      await checkSession()
      if (!sessionActive.value && !error.value) error.value = '登录已失效，请重新登录。'
    } else if (stage.value === 'backup' && e instanceof ApiError && e.status === 401) {
      next.value = 'login'
      error.value = '会话已过期，保存密钥后请重新登录。'
    } else if (stage.value === 'register' && e instanceof ApiError && [400, 409].includes(e.status)) {
      const previous = mode.value
      await loadRegistration()
      if (mode.value)
        error.value = previous === mode.value ? message(e) : '注册方式已变更，请检查后重新提交。'
    } else error.value = message(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    :title="stage === 'register' && claiming ? '创建首个管理员' : titles[stage] || '登录'"
    :required="force"
    @close="close"
  >
    <form class="stack" @submit.prevent="submit">
      <div v-if="logoutProblem" role="alert">
        {{ logoutProblem }}<button type="button" @click="logout()">重试退出</button>
      </div>
      <template v-if="stage === 'backup' || stage === 'codes'">
        <p>
          {{
            stage === 'backup'
              ? '请离线保存这份独立密钥。忘记主密码时需要它才能恢复数据。'
              : '每个备用码只能使用一次。请与密码库恢复密钥分开保存，重新登录时使用新一组动态码。'
          }}
        </p>
        <p class="muted">请立即保存。闲置 5 分钟、离开页面或切换登录账号后将清除显示。</p>
        <pre class="secret">{{ saved }}</pre>
        <div class="row">
          <button
            type="button"
            class="outline"
            @click="download(saved, stage === 'backup' ? 'vault-recovery.txt' : 'login-codes.txt')"
          >
            <Download />下载保存</button
          ><Copy label="恢复材料" :value="saved" />
        </div>
      </template>
      <p v-else-if="stage === 'register' && !mode" class="muted">
        {{ busy ? '正在获取注册方式…' : '无法获取注册方式，请重试。' }}
      </p>
      <template v-else>
        <p v-if="stage === 'unlock'" class="muted">登录仍有效，输入主密码即可解锁。</p>
        <p v-if="stage === 'bind'">使用外部验证器扫描，或手动输入下方密钥。请勿只保存在本密码库内。</p>
        <template v-if="stage === 'bind'"
          ><img v-if="qr" class="qr" alt="登录验证器二维码" :src="qr" />
          <div class="row">
            <code class="grow">{{ seed }}</code><Copy label="密钥" :value="seed" /></div
        ></template>
        <p v-if="claiming && stage === 'register'" class="muted">
          请核对本站域名。注册后请离线保存个人恢复密钥，并用外部验证器完成绑定。
        </p>
        <label v-if="['login', 'register', 'recover', 'unlock'].includes(stage)"
          >用户名<input
            v-model.trim="name"
            required
            autocomplete="username"
            pattern="[a-zA-Z0-9._\-]{3,48}"
            placeholder="3–48 位字母、数字、点、下划线或短横线"
            :readonly="stage === 'unlock' || busy"
        /></label>
        <label v-if="stage === 'register' && mode === 'invite'"
          >{{ claiming ? '管理员认领码' : '一次性邀请码'
          }}<input
            required
            v-model.trim="inv"
            autocomplete="off"
            :placeholder="claiming ? '建站时生成的一次性认领码' : '管理员提供的邀请码'"
        /></label>
        <label v-if="stage === 'recover'"
          >密码库恢复密钥<input
            required
            type="password"
            placeholder="V1-…"
            v-model.trim="recover"
            autocomplete="off"
        /></label>
        <label
          v-if="
            ['login', 'register', 'unlock', 'reset', 'change', 'enable', 'disable', 'rotate'].includes(
              stage,
            )
          "
          >{{ stage === 'reset' ? '新主密码' : '主密码'
          }}<input
            v-model="pass"
            required
            type="password"
            :autocomplete="['register', 'reset'].includes(stage) ? 'new-password' : 'current-password'"
            :minlength="12"
            maxlength="256"
            placeholder="至少 12 位"
        /></label>
        <label v-if="['register', 'reset', 'change'].includes(stage)"
          >{{ stage === 'change' ? '新主密码' : '确认主密码'
          }}<input
            type="password"
            required
            v-model="pass2"
            minlength="12"
            maxlength="256"
            autocomplete="new-password"
        /></label>
        <label v-if="stage === 'change'"
          >确认新主密码<input
            type="password"
            required
            v-model="confirmNew"
            minlength="12"
            maxlength="256"
            autocomplete="new-password"
        /></label>
        <label
          v-if="
            stage === 'mfa' ||
            stage === 'bind' ||
            (me?.mfa && ['disable', 'change', 'rotate'].includes(stage))
          "
          >{{ backup ? '一次性备用码' : '验证器动态码'
          }}<input
            required
            v-model.trim="code"
            :inputmode="backup ? 'text' : 'numeric'"
            :pattern="backup ? '.{8,64}' : '[0-9]{6}'"
            :placeholder="backup ? '输入备用码' : '6 位数字'"
            autocomplete="one-time-code"
        /></label>
        <button type="button" v-if="stage === 'mfa'" @click="((backup = !backup), (code = ''))">
          {{ backup ? '使用验证器' : '使用一次性备用码' }}
        </button>
        <p v-if="stage === 'change' || stage === 'rotate'" class="muted">
          完成后原恢复密钥失效，所有设备都需要重新登录。
        </p>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
      <button class="solid" :disabled="busy">
        <ShieldCheck />{{
          busy
            ? '处理中…'
            : stage === 'checking' || (stage === 'register' && !mode)
              ? '重试'
              : stage === 'backup' || stage === 'codes'
                ? '已妥善保存，继续'
                : stage === 'register'
                  ? '注册'
                  : stage === 'login'
                    ? '登录'
                    : stage === 'unlock'
                      ? '解锁'
                      : '确认'
        }}
      </button>
      <div class="row between" v-if="['login', 'register', 'recover', 'unlock', 'mfa'].includes(stage)">
        <button v-if="stage === 'login'" type="button" :disabled="busy" @click="change('register')">
          注册账号
        </button>
        <button v-else type="button" :disabled="busy" @click="change('login')">
          {{ stage === 'unlock' ? '切换账号' : '返回登录' }}
        </button>
        <button
          type="button"
          v-if="['login', 'unlock'].includes(stage)"
          :disabled="busy"
          @click="change('recover')"
        >
          忘记主密码
        </button>
      </div>
    </form></Modal
  >
</template>
