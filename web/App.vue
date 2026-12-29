<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Vault,
  KeyRound,
  Clock3,
  WandSparkles,
  Sun,
  Moon,
  Plus,
  Settings2,
  LockKeyhole,
  ShieldCheck,
  LogOut,
  RefreshCw,
  Monitor,
} from '@lucide/vue'
import {
  me,
  sessionActive,
  api,
  locked,
  channel,
  lock,
  authDialog,
  toast,
  openAuth,
  problem,
  refresh,
  time,
  logout,
  notify,
  message,
} from './store'
import Auth from './Auth.vue'
import { idleLimitMs } from '../shared/auto-lock'
const route = useRoute(),
  router = useRouter(),
  ready = ref(false),
  menu = ref(false)
const setupIssue = ref('')
const theme = ref(localStorage.getItem('appearance') || 'system')
const themes = ['system', 'light', 'dark']
watch(
  theme,
  (v) => {
    document.documentElement.style.colorScheme = v === 'system' ? 'light dark' : v
    localStorage.setItem('appearance', v)
  },
  { immediate: true },
)
const nav = [
  ['账号密码', '/vault/accounts', KeyRound],
  ['2FA 管理', '/vault/2fa', Clock3],
  ['公开工具', '/tools/2fa', WandSparkles],
] as const
const publicView = computed(() => route.path.startsWith('/tools') || !!route.params.auth)
function guard() {
  menu.value = false
  if (!ready.value || locked.value) return
  if (route.params.auth) {
    if (me.value) router.replace('/vault/accounts')
    else openAuth(String(route.params.auth))
  } else if (!publicView.value && !me.value) openAuth()
}
watch(() => route.path, guard)
let last = Date.now()
const dialogId = ref(0)
function expire() {
  if (!me.value && !authDialog.value) return
  dialogId.value++
  last = Date.now()
  lock()
}
watch(authDialog, () => {
  last = Date.now()
})
function expireIfIdle() {
  if (Date.now() - last >= idleLimitMs(me.value?.autoLockMinutes, !!authDialog.value)) expire()
}
function activity() {
  expireIfIdle()
  last = Date.now()
}
function check() {
  time.value = Date.now()
  expireIfIdle()
}
function visible() {
  check()
  document.documentElement.classList.toggle('obscured', document.hidden)
  if (document.visibilityState === 'visible' && me.value && !document.querySelector('dialog')) refresh()
}
function pageHidden() {
  expire()
}
const timer = setInterval(check, 1000)
channel?.addEventListener('message', ({ data }) => {
  if (data === 'lock') expire()
  else if (data?.type === 'auto-lock' && me.value?.id === data.owner) refresh()
})
watch(
  () => me.value?.autoLockMinutes,
  (next, prev) => {
    if (next && prev && next < prev) expireIfIdle()
  },
)
watch(me, (next, old) => {
  if (next) last = Date.now()
  if (!next && old) menu.value = false
})
const events = ['pointerdown', 'keydown', 'wheel', 'touchstart']
onMounted(async () => {
  events.forEach((e) => window.addEventListener(e, activity, { passive: true }))
  window.addEventListener('pagehide', pageHidden)
  document.addEventListener('visibilitychange', visible)
  await router.isReady()
  if (!route.path.startsWith('/tools/')) {
    try {
      const r = await fetch('/api/v1/setup/status', { cache: 'no-store' })
      const { state } = (await r.json()) as { state: string }
      if (state === 'claim' && route.path !== '/register') await router.replace('/register')
      else if (state !== 'ready' && state !== 'claim') {
        setupIssue.value =
          state === 'secret'
            ? '请核对 Cloudflare 运行时机密 VAULT_SECRET 并重新部署，已有站点请使用原密钥。'
            : state === 'expired'
              ? '认领码已失效。请在部署向导选择「更换认领码」，将新配置保存为 VAULT_BOOTSTRAP，保留原服务密钥。'
              : '请核对 D1 的 DB 绑定、迁移状态和构建权限，再重试。'
        return
      }
    } catch {
      setupIssue.value = '无法确认服务状态，请检查网络后重试。'
      return
    }
  }
  try {
    const p = await api('/session')
    sessionActive.value = p.scope === 'full'
    if (sessionActive.value && !publicView.value) {
      locked.value = true
      authDialog.value = 'unlock'
    }
  } catch {}
  ready.value = true
  if (!authDialog.value) guard()
})
onUnmounted(() => {
  events.forEach((e) => window.removeEventListener(e, activity))
  window.removeEventListener('pagehide', pageHidden)
  document.removeEventListener('visibilitychange', visible)
  clearInterval(timer)
  channel?.close()
})
function retrySetup() {
  location.reload()
}
async function signout() {
  try {
    await logout()
  } catch (e) {
    notify(message(e))
  }
}
</script>
<template>
  <div class="stage" @click="menu = false" @keydown.esc="menu = false">
    <header>
      <div class="brand row">
        <span><Vault /></span>密码库
      </div>
      <nav class="seg">
        <RouterLink
          v-for="[label, path, icon] of nav"
          :key="path"
          :to="path"
          :class="{ active: route.path === path || (path.startsWith('/tools') && publicView) }"
          ><component :is="icon" />{{ label }}</RouterLink
        >
      </nav>
      <div class="row actions">
        <button
          class="icon"
          :aria-label="'切换主题，当前' + { system: '跟随系统', light: '浅色', dark: '深色' }[theme]"
          :title="'切换主题 · ' + { system: '跟随系统', light: '浅色', dark: '深色' }[theme]"
          @click="theme = themes[(themes.indexOf(theme) + 1) % 3]"
        >
          <Sun v-if="theme === 'light'" /><Moon v-else-if="theme === 'dark'" /><Monitor v-else />
        </button>
        <button v-if="!me" class="solid" @click="openAuth()">
          {{ sessionActive ? '解锁' : '登录' }}
        </button>
        <template v-else
          ><button
            v-if="route.path.startsWith('/vault/')"
            class="solid"
            @click="router.replace({ query: { add: '1' } })"
          >
            <Plus />添加
          </button>
          <button class="avatar" title="账号与安全" :aria-expanded="menu" @click.stop="menu = !menu">
            {{ me.username.slice(0, 1).toUpperCase() }}
          </button>
          <div v-if="menu" class="popover stack">
            <b>{{ me.username }}</b><RouterLink to="/settings/security"><Settings2 />安全设置</RouterLink
            ><RouterLink v-if="me.role === 'admin'" to="/admin"><ShieldCheck />管理后台</RouterLink>
            <button @click="refresh"><RefreshCw />刷新密码库</button
            ><button @click="lock"><LockKeyhole />锁定</button
            ><button @click="signout"><LogOut />退出登录</button>
          </div></template
        >
      </div>
    </header>
    <p v-if="problem" role="alert">{{ problem }} <button @click="refresh">重试</button></p>
    <div v-if="setupIssue" class="pane stack">
      <h1>站点尚未就绪</h1>
      <p role="alert">{{ setupIssue }}</p>
      <button class="solid" @click="retrySetup">重新检查</button>
    </div>
    <RouterView v-else-if="ready && !locked && (publicView || me)" />
    <div v-else class="empty"><LockKeyhole />{{ ready ? '密码库已锁定' : '载入中…' }}</div>
    <footer>
      <span class="row"
        ><ShieldCheck />{{
          me ? '个人密码库 · ' + me.username : sessionActive ? '密码库已锁定' : '访客模式 · 本地计算'
        }}</span
      ><button v-if="me" @click="lock"><LockKeyhole />锁定</button
      ><button v-else @click="openAuth('register')">注册账号</button>
    </footer>
    <Auth v-if="authDialog" :key="authDialog + dialogId" />
    <div v-if="toast" class="toast" role="status">{{ toast }}</div>
  </div>
</template>
