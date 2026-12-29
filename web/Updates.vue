<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { api, message } from './store'
import Modal from './Modal.vue'
import Copy from './Copy.vue'
import { RefreshCw, ArrowUpCircle, CheckCircle2 } from '@lucide/vue'
type Release = { version: string; digest: string; notes: string; migrations: string[] }
type Job = { id: string; state: string; target: string; expires: number }
type Status = { version: string; hook: boolean; latest?: Release; job?: Job; warning?: string }
const status = ref<Status>(),
  code = ref(''),
  manual = ref(false),
  dialog = ref(false),
  error = ref(''),
  info = ref(''),
  busy = ref(false),
  checked = ref('')
const path = '/admin/updates'
const stateNames: Record<string, string> = {
  approved: '等待构建',
  building: '正在部署',
  checking: '等待线上版本核对',
  done: '已完成',
  cancelled: '已取消',
  failed: '未完成，请检查构建日志',
  expired: '确认已过期，请重新确认',
}
const job = computed(() => status.value?.job)
const now = ref(Date.now())
const state = computed(() =>
  job.value?.state === 'approved' && job.value.expires * 1000 <= now.value
    ? 'expired'
    : job.value?.state || '',
)
const active = computed(() => ['approved', 'building', 'checking'].includes(state.value))
let timer: number
async function load(refresh = false) {
  if (busy.value || dialog.value) return
  busy.value = true
  error.value = ''
  try {
    status.value = await api<Status>(path + (refresh ? '?refresh=1' : ''))
    if (!status.value.warning) checked.value = new Date().toLocaleString('zh-CN')
    if (!active.value) info.value = ''
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  load()
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (active.value && !document.hidden) load()
  }, 15000)
})
onBeforeUnmount(() => clearInterval(timer))
function closeDialog() {
  dialog.value = false
  code.value = ''
  error.value = ''
}
function openDialog(fallback: boolean) {
  manual.value = fallback
  code.value = ''
  error.value = ''
  dialog.value = true
}
async function submit(cancel = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (cancel) await api(path + '/cancel', { id: job.value?.id })
    else {
      const r = status.value!.latest!
      const result = await api(path + '/confirm', {
        code: code.value,
        version: r.version,
        digest: r.digest,
        manual: manual.value,
      })
      info.value = result.submitted
        ? '已提交构建，等待站点确认版本。'
        : manual.value
          ? '已确认版本，请按下方步骤提交更新编号。'
          : '未收到触发回执。先检查构建历史，尚未执行时可改用手动更新。'
    }
    dialog.value = false
  } catch (e) {
    error.value = message(e)
    return
  } finally {
    busy.value = false
    code.value = ''
  }
  await load()
}
</script>
<template>
  <section class="stack">
    <div class="field wrap">
      <div class="grow">
        <h3>Worker 2FA {{ status?.version ? 'v' + status.version : '' }}</h3>
        <small>{{ checked ? '上次检查成功 · ' + checked : '检查稳定版本' }}</small>
      </div>
      <button class="outline" :disabled="busy" @click="load(true)">
        <RefreshCw />{{ busy ? '检查中…' : '检查更新' }}
      </button>
    </div>
    <p v-if="error && !dialog" role="alert">{{ error }}</p>
    <template v-if="status">
      <p v-if="status.warning" class="muted">{{ status.warning }}</p>
      <div v-if="job" class="box stack compact" aria-live="polite">
        <h3>v{{ job.target }} · {{ stateNames[state] }}</h3>
        <p v-if="info">{{ info }}</p>
        <template v-if="state === 'approved'">
          <small>请在 {{ new Date(job.expires * 1000).toLocaleTimeString('zh-CN') }} 前启动构建。</small>
          <details :open="!status.hook || manual">
            <summary>手动更新步骤</summary>
            <p>
              先在 Cloudflare 查看构建记录。若尚未开始，在自己的 Git 仓库网页编辑
              <code>update-request.txt</code
              >，将内容替换为以下编号并提交到生产分支。已配置命令行的站点也可直接运行更新向导。
            </p>
            <div class="row">
              <code class="grow">{{ job.id }}</code><Copy label="更新编号" :value="job.id" />
            </div>
          </details>
          <div>
            <button class="outline" :disabled="busy" @click="submit(true)">取消待执行更新</button>
          </div>
        </template>
        <p v-else-if="active">
          请等待版本核对。长时间没有变化时，请查看 Cloudflare 构建日志，勿重复提交。
        </p>
      </div>
      <template v-if="!active">
        <div v-if="status.latest" class="stack compact">
          <h2>发现新版本 v{{ status.latest.version }}</h2>
          <p class="pre">{{ status.latest.notes }}</p>
          <small
            >发布包包含
            {{ status.latest.migrations.length }}
            个迁移文件，只执行尚未应用的迁移。将保留数据库、服务密钥和域名设置。</small
          >
          <div class="row wrap">
            <button v-if="status.hook" class="solid" @click="openDialog(false)" :disabled="busy">
              <ArrowUpCircle />立即更新
            </button>
            <button
              :class="status.hook ? 'outline' : 'solid'"
              @click="openDialog(true)"
              :disabled="busy"
            >
              手动更新
            </button>
          </div>
        </div>
        <div v-else-if="!status.warning" class="row"><CheckCircle2 />当前已是最新稳定版</div>
      </template>
      <details>
        <summary>站内更新 · {{ status.hook ? '已配置' : '可选' }}</summary>
        <p>
          在 Cloudflare 连接自己的 Git 仓库，为生产分支创建 Deploy Hook，再将私密链接添加为 Worker
          运行时机密 VAULT_DEPLOY_HOOK。请勿将链接粘贴到仓库。未配置时可手动更新。
        </p>
      </details>
      <details>
        <summary>绑定自定义域名</summary>
        <p>
          在 Cloudflare 的 Worker 设置中打开「域和路由」，添加自定义域名。用新地址确认 HTTPS
          访问正常后，在部署配置中保存路由并关闭 workers_dev，保留 preview_urls 为 false。
        </p>
      </details>
    </template>
    <Modal v-if="dialog && status?.latest" :required="busy" title="确认更新" @close="closeDialog">
      <form class="stack" @submit.prevent="submit()">
        <p>
          仅批准从 {{ status.version }} 更新至 {{ status.latest.version }}。{{
            manual ? '确认后仍需手动触发部署。' : '确认后将启动构建。'
          }}请确认已备份服务密钥。
        </p>
        <label
          >管理员动态验证码<input
            required
            v-model.trim="code"
            pattern="[0-9]{6}"
            inputmode="numeric"
            autocomplete="one-time-code"
            placeholder="6 位数字"
        /></label>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="solid" :disabled="busy">确认此版本</button>
      </form>
    </Modal>
  </section>
</template>
