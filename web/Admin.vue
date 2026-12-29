<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, me, message, notify } from './store'
import Updates from './Updates.vue'
import Modal from './Modal.vue'
import Copy from './Copy.vue'
import type { RegistrationMode, RegistrationSettings } from '../shared/registration'
const tab = ref(0),
  mode = ref<RegistrationMode>(),
  users = ref<any[]>([]),
  invites = ref<any[]>([]),
  logs = ref<any[]>([]),
  error = ref(''),
  busy = ref(false)
const days = ref(7),
  invite = ref(''),
  dialog = ref(''),
  target = ref<any>(),
  code = ref('')
const labels: Record<string, string> = {
  'approve-update': '确认版本更新',
  'cancel-update': '取消版本更新',
  'reset-2fa': '重置登录 2FA',
  enable: '启用账号',
  disable: '停用账号',
  'admin-rebind': '管理员重绑',
  register: '注册',
  'register-public': '公开注册',
  'registration-public': '切换为公开注册',
  'registration-invite': '切换为邀请注册',
  invite: '创建邀请',
  'revoke-invite': '撤销邀请',
  'enable-2fa': '启用 2FA',
  'backup-used': '使用备用码',
  recovery: '恢复密码库',
  'change-password': '修改主密码',
  'rotate-recovery': '更换恢复密钥',
}
const date = (s: number) => new Date(s * 1000).toLocaleString('zh-CN')
const status = (x: any) =>
  x.used_by ? '已使用' : x.revoked ? '已撤销' : x.expires * 1000 <= Date.now() ? '过期' : '有效'
async function load() {
  if (me.value?.role !== 'admin') return
  const [accounts, invitations, events, settings] = await Promise.all([
    api('/admin/users'),
    api('/admin/invites'),
    api('/admin/audit'),
    api<RegistrationSettings>('/auth/registration'),
  ])
  users.value = accounts
  invites.value = invitations
  logs.value = events
  mode.value = settings.mode
}
async function action(op: string, digest?: string) {
  busy.value = true
  error.value = ''
  try {
    if (op === 'invite') invite.value = (await api('/admin/invites', { days: days.value })).code
    else if (op === 'revoke') await api('/admin/invites/' + digest, {}, 'DELETE')
    else {
      if (op === 'registration-public' || op === 'registration-invite') {
        const next = op === 'registration-public' ? 'public' : 'invite'
        await api('/admin/registration', { mode: next, code: code.value })
        mode.value = next
      } else await api('/admin/users/' + target.value.id + '/' + op, { code: code.value })
      code.value = ''
      dialog.value = ''
      notify('操作成功')
    }
    await load()
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
function confirm(u: any, s: string) {
  target.value = u
  code.value = ''
  error.value = ''
  dialog.value = s
}
onMounted(() => load().catch((e) => (error.value = message(e))))
</script>
<template>
  <main class="pane stack" v-if="me?.role === 'admin'">
    <h1>管理后台</h1>
    <nav class="seg">
      <button
        v-for="(s, i) in ['用户管理', '注册与邀请', '安全记录', '系统更新']"
        :key="s"
        :class="{ active: tab === i }"
        @click="tab = i"
      >
        {{ s }}
      </button>
    </nav>
    <p v-if="error && !dialog" role="alert">{{ error }}</p>
    <div v-if="tab === 0">
      <div v-for="u in users" :key="u.id" class="field wrap">
        <div class="grow">
          <h3>{{ u.username }}</h3>
          <small
            >{{ u.role === 'admin' ? '管理员' : '用户' }} · {{ u.mfa ? '已启用 2FA' : '未启用 2FA' }} ·
            {{ u.status === 'active' ? '正常' : '已停用' }}</small
          >
        </div>
        <template v-if="u.role !== 'admin'"
          ><button v-if="u.mfa" class="outline" @click="confirm(u, 'reset-2fa')">重置 2FA</button
          ><button class="outline" @click="confirm(u, u.status === 'active' ? 'disable' : 'enable')">
            {{ u.status === 'active' ? '停用' : '启用' }}
          </button></template
        >
      </div>
    </div>
    <template v-if="tab === 1 && mode">
      <div class="field wrap">
        <div class="grow">
          <h3>注册方式 · {{ mode === 'public' ? '公开注册' : '邀请注册' }}</h3>
          <small>{{
            mode === 'public' ? '任何访客都可以创建普通账号。' : '新用户需要一次性邀请码才能注册。'
          }}</small>
        </div>
        <button
          class="outline"
          :disabled="busy"
          @click="confirm(null, mode === 'public' ? 'registration-invite' : 'registration-public')"
        >
          {{ mode === 'public' ? '切换为邀请注册' : '切换为公开注册' }}
        </button>
      </div>
      <div v-if="mode === 'invite'" class="row">
        <select v-model.number="days" aria-label="有效期">
          <option v-for="n in [1, 3, 7, 14, 30]" :value="n">{{ n }} 天</option></select
        ><button class="solid" :disabled="busy" @click="action('invite')">生成邀请码</button>
      </div>
      <p v-else class="muted">公开注册期间不消耗邀请码。切回邀请注册后，仍有效的邀请码可继续使用。</p>
      <div class="box" v-if="invite && mode === 'invite'">
        <small>仅本次显示，请通过可信渠道交付</small>
        <div class="row">
          <code class="grow">{{ invite }}</code><Copy label="邀请码" :value="invite" />
        </div>
      </div>
      <div>
        <div v-for="i in invites" :key="i.digest" class="field">
          <div class="grow">
            {{ i.digest.slice(0, 8) }} · {{ status(i) }}<small>到期时间 {{ date(i.expires) }}</small>
          </div>
          <button
            v-if="status(i) === '有效'"
            class="outline"
            :disabled="busy"
            @click="action('revoke', i.digest)"
          >
            撤销
          </button>
        </div>
      </div></template
    >
    <div v-if="tab === 2">
      <div v-for="x in logs" :key="x.id" class="field wrap">
        <div>
          {{ labels[x.action] || x.action
          }}<small>{{ x.actor }} → {{ x.action.startsWith('registration-') ? '本站' : x.target }}</small>
        </div>
        <small>{{ date(x.created) }}</small>
      </div>
    </div>
    <Updates v-if="tab === 3" />
    <Modal v-if="dialog" :title="labels[dialog]" @close="dialog = ''" :required="busy"
      ><form class="stack" @submit.prevent="action(dialog)">
        <p v-if="dialog === 'registration-public'">
          确认后，任何访客都能免邀请码创建普通账号。现有账号和邀请码不受影响。
        </p>
        <p v-else-if="dialog === 'registration-invite'">
          确认后，新用户必须使用有效邀请码注册。已注册的用户仍可正常登录。
        </p>
        <p v-else>目标账号 {{ target.username }}。此操作将撤销其现有会话。</p>
        <p v-if="dialog === 'reset-2fa'">
          请通过可信渠道核实对方身份。旧验证器和备用码将失效，用户仍需主密码或恢复密钥解锁。
        </p>
        <label
          >管理员动态验证码<input
            required
            pattern="[0-9]{6}"
            inputmode="numeric"
            v-model="code"
            placeholder="使用尚未提交的新验证码"
        /></label>
        <p role="alert" v-if="error">{{ error }}</p>
        <button class="solid" :disabled="busy">{{ target ? '已核实，确认操作' : '确认切换' }}</button>
      </form></Modal
    >
  </main>
  <div v-else class="empty">需要管理员权限</div>
</template>
