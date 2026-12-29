<script setup lang="ts">
import { ref, computed } from 'vue'
import { WandSparkles, Eye, EyeOff } from '@lucide/vue'
import { type RecordItem, type Entry, parseOtp } from '../shared/tools'
import { items, save, ApiError, message, refresh } from './store'
import Generator from './Generator.vue'
import Modal from './Modal.vue'
const p = defineProps<{ item?: RecordItem; password?: string }>()
const emit = defineEmits<{ close: []; saved: [id: string] }>()
const draft = ref<Entry>(
  p.item
    ? { ...p.item }
    : {
        kind: 'account',
        title: '',
        url: '',
        username: '',
        password: p.password || '',
        notes: '',
        category: '',
        otpId: '',
      },
)
const show = ref(false),
  gen = ref(false),
  busy = ref(false),
  error = ref(''),
  conflict = ref(false)
const newer = computed(() => items.value.find((v) => v.id === p.item?.id))
async function send(copy = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const d = draft.value
    if (d.kind === 'account' && !d.title.trim()) throw Error('请填写名称')
    if (d.kind === 'otp' && !d.issuer.trim() && !d.account.trim()) throw Error('请填写服务或账号')
    const data = d.kind === 'otp' ? parseOtp(d.secret, d) : d
    const id = await save(data, copy ? undefined : p.item)
    emit('saved', id)
  } catch (e) {
    error.value = message(e)
    if (e instanceof ApiError && e.status === 412) {
      conflict.value = true
      await refresh()
    }
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    :title="
      gen
        ? '生成密码'
        : (item ? '编辑' : '添加') + (draft.kind === 'account' ? '网站账号' : '动态验证码')
    "
    :required="busy"
    @close="gen ? (gen = false) : emit('close')"
  >
    <Generator
      v-if="gen && draft.kind === 'account'"
      label="填入密码"
      @use="
        (v) => {
          if (draft.kind === 'account') draft.password = v
          gen = false
        }
      "
    />
    <form v-else class="stack" @submit.prevent="send()">
      <template v-if="draft.kind === 'account'">
        <label
          >名称<input required v-model="draft.title" maxlength="200" placeholder="例如 GitHub"
        /></label>
        <label
          >网站<input v-model.trim="draft.url" maxlength="2048" placeholder="https://example.com"
        /></label>
        <label>用户名<input v-model="draft.username" autocomplete="off" maxlength="200" /></label>
        <div>
          <label for="epass">密码</label>
          <div class="row">
            <input
              id="epass"
              :type="show ? 'text' : 'password'"
              v-model="draft.password"
              autocomplete="new-password"
              maxlength="2048"
            /><button class="icon" type="button" aria-label="显示或隐藏密码" @click="show = !show">
              <EyeOff v-if="show" /><Eye v-else /></button
            ><button
              type="button"
              class="icon"
              title="生成密码"
              aria-label="生成密码"
              @click="gen = true"
            >
              <WandSparkles />
            </button>
          </div>
        </div>
        <label
          >关联已有 2FA<select v-model="draft.otpId">
            <option value="">不关联</option>
            <template v-for="x in items" :key="x.id"
              ><option v-if="x.kind === 'otp'" :value="x.id">
                {{ x.issuer }} · {{ x.account }}
              </option></template
            >
          </select></label
        >
        <label>分类<input v-model="draft.category" placeholder="工作、个人…" maxlength="200" /></label>
        <label>备注<textarea v-model="draft.notes" maxlength="5000" rows="2"></textarea></label>
      </template>
      <template v-else>
        <label>服务名称<input v-model="draft.issuer" maxlength="200" /></label
        ><label>账号<input v-model="draft.account" maxlength="200" /></label>
        <div>
          <label for="otp-secret">密钥</label>
          <div class="row">
            <input
              id="otp-secret"
              required
              :type="show ? 'text' : 'password'"
              autocomplete="off"
              v-model="draft.secret"
            /><button type="button" class="icon" aria-label="显示或隐藏密钥" @click="show = !show">
              <Eye />
            </button>
          </div>
        </div>
        <div class="cols">
          <label
            >算法<select v-model="draft.algorithm">
              <option>SHA1</option>
              <option>SHA256</option>
              <option>SHA512</option>
            </select></label
          ><label
            >位数<select v-model.number="draft.digits">
              <option>6</option>
              <option>8</option>
            </select></label
          ><label
            >周期（秒）<input required type="number" min="1" max="86400" v-model.number="draft.period"
          /></label>
        </div>
      </template>
      <p role="alert" v-if="error">{{ error }}</p>
      <template v-if="conflict"
        ><p class="muted">
          {{
            !newer
              ? '原记录已被删除'
              : newer.kind === 'account'
                ? '新版 · ' + newer.title + ' · ' + newer.username
                : '新版 · ' + newer.issuer + ' · ' + newer.account
          }}
        </p>
        <button type="button" class="outline" @click="emit('close')">放弃草稿，查看新版</button
        ><button type="button" :disabled="busy" class="solid" @click="send(true)">
          另存为新记录
        </button></template
      >
      <button v-else class="solid" :disabled="busy">{{ busy ? '保存中…' : '保存' }}</button>
    </form>
  </Modal>
</template>
