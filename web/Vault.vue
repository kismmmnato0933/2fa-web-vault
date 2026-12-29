<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Search,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  LockKeyhole,
  Link2,
  Trash2,
  Check,
  Plus,
  Download,
  RefreshCw,
  Pencil,
} from '@lucide/vue'
import { items, remove, message, notify, refresh, download, verifyPassword, me } from './store'
import { backupVolumes, type Account, type Otp, type RecordItem } from '../shared/tools'
import Editor from './Editor.vue'
import Mark from './Mark.vue'
import Modal from './Modal.vue'
import Importer from './Importer.vue'
import Code from './Code.vue'
import Copy from './Copy.vue'
const route = useRoute(),
  router = useRouter()
const otpPage = computed(() => route.params.section === '2fa')
const q = ref(''),
  cat = ref(''),
  id = ref(''),
  detail = ref(false),
  show = ref(false),
  editor = ref(false),
  importing = ref(false),
  edit = ref<RecordItem>(),
  target = ref<RecordItem>(),
  error = ref(''),
  exporting = ref(false),
  busy = ref(false)
const accounts = computed(() =>
  items.value.filter((r): r is Account & RecordItem => r.kind === 'account'),
)
const otps = computed(() => items.value.filter((r): r is Otp & RecordItem => r.kind === 'otp'))
const categories = computed(() => [...new Set(accounts.value.map((x) => x.category).filter(Boolean))])
const search = (...values: string[]) =>
  values.join(' ').toLowerCase().includes(q.value.toLowerCase().trim())
const filtered = computed(() =>
  accounts.value.filter(
    (x) => (!cat.value || x.category === cat.value) && search(x.username, x.title, x.category, x.url),
  ),
)
const codes = computed(() => otps.value.filter((x) => search(x.issuer, x.account)))
const selected = computed(() => filtered.value.find((x) => x.id === id.value) || filtered.value[0])
const linked = computed(() => otps.value.find((o) => o.id === selected.value?.otpId))
function links(oid: string) {
  return accounts.value.filter((x) => x.otpId === oid)
}
function select(key: string) {
  id.value = key
  detail.value = true
  show.value = false
}
function editItem(item?: RecordItem) {
  edit.value = item
  editor.value = true
  show.value = false
}
function add() {
  if (otpPage.value) importing.value = true
  else editItem()
}
function saved(key?: string) {
  editor.value = false
  importing.value = false
  edit.value = undefined
  q.value = ''
  cat.value = ''
  if (key) select(key)
  notify('已加密保存')
}
watch(
  () => route.params.section,
  () => {
    show.value = false
    detail.value = false
    cat.value = ''
    q.value = ''
  },
)
watch(
  () => route.query.add,
  (a) => {
    if (a) {
      add()
      router.replace({ query: {} })
    }
  },
  { immediate: true },
)
watch(
  () => selected.value?.id,
  () => (show.value = false),
)
async function erase() {
  if (!target.value) return
  busy.value = true
  try {
    await remove(target.value)
    target.value = undefined
    detail.value = false
    notify('已删除')
  } catch (e) {
    error.value = message(e)
    await refresh()
  } finally {
    busy.value = false
  }
}
async function jump(key: string) {
  await router.push('/vault/accounts')
  select(key)
}
const exportPass = ref(''),
  volumes = ref<string[]>([]),
  exportError = ref('')
let exportTimer = 0,
  exportUntil = 0
function endExport() {
  clearTimeout(exportTimer)
  exporting.value = false
  exportError.value = ''
  exportPass.value = ''
  volumes.value = []
}
onBeforeUnmount(endExport)
async function confirmExport() {
  if (busy.value) return
  const owner = me.value
  busy.value = true
  exportError.value = ''
  try {
    await verifyPassword(exportPass.value)
    if (!(await refresh())) throw Error('数据未完整加载，已停止导出。请刷新并核对密码库。')
    if (!owner || owner !== me.value || !exporting.value) return
    if (!otps.value.length) throw Error('没有可以备份的验证码')
    volumes.value = backupVolumes(otps.value)
    exportUntil = Date.now() + 60000
    exportTimer = window.setTimeout(endExport, 60000)
  } catch (e) {
    exportError.value = message(e)
  } finally {
    exportPass.value = ''
    busy.value = false
  }
}
function downloadPart(i: number) {
  if (Date.now() >= exportUntil) return endExport()
  if (!me.value || !volumes.value[i]) return
  download(volumes.value[i], 'vault-2fa-' + (i + 1) + '-of-' + volumes.value.length + '.json')
  if (volumes.value.length === 1) endExport()
}
</script>
<template>
  <main v-if="!otpPage" class="shell" :class="{ detail: detail && selected }">
    <aside>
      <label class="search row"
        ><Search /><input
          type="search"
          v-model="q"
          placeholder="搜索账号或网站"
          aria-label="搜索账号或网站"
      /></label>
      <div class="row between caption">
        <small>全部账号 · {{ filtered.length }}</small>
        <select v-if="categories.length" class="filter" aria-label="筛选分类" v-model="cat">
          <option value="">所有分类</option>
          <option v-for="c in categories" :key="c">{{ c }}</option>
        </select>
        <button class="icon" aria-label="刷新" @click="refresh"><RefreshCw /></button>
      </div>
      <button
        v-for="x in filtered"
        :key="x.id"
        class="entry"
        :class="{ active: x.id === selected?.id }"
        @click="select(x.id)"
      >
        <Mark :name="x.title" /><span class="grow"
          ><b>{{ x.title }}</b
          ><small>{{ x.username || x.url || '未填用户名' }}</small></span
        ><Check v-if="x.id === selected?.id" />
      </button>
      <div v-if="!filtered.length" class="empty">
        <Search />
        <p>{{ accounts.length ? '没有匹配的账号' : '还没有保存的账号' }}</p>
        <button class="outline" @click="add"><Plus />添加账号</button>
      </div>
    </aside>
    <article v-if="selected">
      <button class="mobile" @click="((detail = false), (show = false))"><ChevronLeft />全部账号</button>
      <div class="row hero">
        <Mark :name="selected.title" />
        <div class="grow">
          <h1>{{ selected.title }}</h1>
          <p class="muted">{{ selected.category || selected.url }}</p>
        </div>
        <button class="outline" @click="editItem(selected)">编辑</button>
      </div>
      <div class="field">
        <div class="grow"><small>用户名</small>{{ selected.username || '未填写' }}</div>
        <Copy v-if="selected.username" label="用户名" :value="selected.username" />
      </div>
      <div class="field">
        <div class="grow">
          <small>密码</small
          ><span class="pre">{{
            !selected.password ? '未填写' : show ? selected.password : '••••••••••••••'
          }}</span>
        </div>
        <div v-if="selected.password" class="row compact">
          <button class="icon" aria-label="显示或隐藏密码" @click="show = !show">
            <Eye v-if="!show" /><EyeOff v-else /></button
          ><Copy label="密码" :value="selected.password" />
        </div>
      </div>
      <div class="field">
        <div class="grow">
          <small>动态验证码</small><Code v-if="linked" :otp="linked" /><span v-else>{{
            selected.otpId ? '原记录已删除' : '未关联'
          }}</span>
        </div>
        <button class="outline" v-if="!linked" @click="editItem(selected)"><Link2 />关联 2FA</button>
      </div>
      <div class="field">
        <div class="grow"><small>网站</small>{{ selected.url || '未填写' }}</div>
        <Copy v-if="selected.url" label="网址" :value="selected.url" />
      </div>
      <div v-if="selected.notes" class="field">
        <div class="grow">
          <small>备注</small><span class="pre">{{ selected.notes }}</span>
        </div>
      </div>
      <div class="row between endrow">
        <small class="row"><LockKeyhole />仅在已解锁的设备上显示</small
        ><button class="icon" aria-label="删除账号" @click="((target = selected), (error = ''))">
          <Trash2 />
        </button>
      </div>
    </article>
    <div v-else class="empty blank">
      <LockKeyhole />
      <h2>个人密码库</h2>
      <p>添加网站账号后，可在这里查看密码和关联的动态码。</p>
    </div>
  </main>
  <main v-else class="pane stack">
    <div class="row between wrap">
      <h1>动态验证码</h1>
      <div class="row">
        <button v-if="otps.length" class="outline" @click="exporting = true"><Download />备份</button
        ><button class="outline" @click="add">批量导入</button>
      </div>
    </div>
    <label class="row search"
      ><Search /><input
        type="search"
        v-model="q"
        placeholder="搜索服务或账号"
        aria-label="搜索服务或账号"
    /></label>
    <div v-if="!codes.length" class="empty">
      <p>{{ q ? '没有匹配的验证码' : '添加密钥或扫描二维码，在这里查看动态验证码。' }}</p>
      <button @click="add" class="solid"><Plus />添加 2FA</button>
    </div>
    <div>
      <section class="otp-row" v-for="o in codes" :key="o.id">
        <div class="flexline">
          <Mark :name="o.issuer || o.account" />
          <div class="grow">
            <h3>{{ o.issuer || o.account }}</h3>
            <small>{{ o.account }}</small>
          </div>
        </div>
        <Code :otp="o" />
        <div class="row compact">
          <button class="icon" aria-label="编辑验证码" @click="editItem(o)"><Pencil /></button
          ><button class="icon" aria-label="删除验证码" @click="((target = o), (error = ''))">
            <Trash2 />
          </button>
        </div>
        <div v-if="links(o.id).length" class="row wrap links">
          <button v-for="a in links(o.id)" :key="a.id" @click="jump(a.id)">
            <Link2 />{{ a.title }} · {{ a.username }}<ChevronRight />
          </button>
        </div>
      </section>
    </div>
  </main>
  <Editor v-if="editor" :item="edit" @close="((editor = false), (edit = undefined))" @saved="saved" />
  <Modal v-if="importing" title="添加动态验证码" @close="importing = false"
    ><Importer @saved="saved"
  /></Modal>
  <Modal v-if="target" title="确认删除" :required="busy" @close="target = undefined"
    ><div class="stack">
      <p>
        确定删除「{{
          target.kind === 'otp' ? target.issuer + ' ' + target.account : target.title
        }}」吗？此操作无法撤销。
      </p>
      <p v-if="target.kind === 'otp'">
        请确认另有可用的验证方式。{{
          links(target.id).length
            ? '以下账号将失去关联，但不会被删除：' +
              links(target.id)
                .map((a) => a.title)
                .join('、')
            : ''
        }}
      </p>
      <p v-else>已关联的验证码仍将保留。</p>
      <p role="alert" v-if="error">{{ error }}</p>
      <button class="danger" :disabled="busy" @click="erase">确认删除</button>
    </div></Modal
  >
  <Modal v-if="exporting" title="导出 2FA 备份" :required="busy" @close="endExport"
    ><div class="stack">
      <p>
        备份包含
        {{ otps.length }} 条明文密钥，持有文件的人可以生成验证码。仅在可信设备下载，妥善保管文件。
      </p>
      <form v-if="!volumes.length" @submit.prevent="confirmExport" class="stack">
        <label
          >验证主密码<input
            type="password"
            v-model="exportPass"
            autocomplete="current-password"
            required
        /></label>
        <p v-if="exportError" role="alert">{{ exportError }}</p>
        <button class="solid" :disabled="busy">验证并准备备份</button>
      </form>
      <template v-else>
        <small>请在 60 秒内下载全部 {{ volumes.length }} 卷，恢复时逐卷导入。</small>
        <button v-for="(_, i) of volumes" :key="i" class="solid" @click="downloadPart(i)">
          下载明文 JSON · 第 {{ i + 1 }} 卷
        </button>
      </template>
    </div></Modal
  >
</template>
