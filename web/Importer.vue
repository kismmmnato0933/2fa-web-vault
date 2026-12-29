<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { FileUp, ChevronDown, Trash2, Download } from '@lucide/vue'
import { parseOtp, migration, parseRecords, type Preview } from '../shared/tools'
import {
  items,
  me,
  sessionActive,
  authDialog,
  api,
  prepare,
  openAuth,
  refresh,
  message,
  download,
} from './store'
import Scan from './Scan.vue'
import Code from './Code.vue'
const emit = defineEmits<{ saved: [] }>()
const input = ref(''),
  error = ref(''),
  busy = ref(false),
  file = ref<HTMLInputElement>(),
  show = ref(false)
type Row = Preview & {
  selected: boolean
  duplicate: boolean
  clash: boolean
  done?: boolean
  conflict?: boolean
  wire?: { id: string; box: string }
}
const rows = ref<Row[]>([]),
  parts = shallowRef(new Map<number, Preview[]>()),
  size = ref(0),
  batch = ref(0)
const selected = computed(() => rows.value.filter((r) => r.selected && r.otp && !r.done))
const pending = computed(() => size.value > parts.value.size)
function check(list: Row[]) {
  const known = items.value.filter((x) => x.kind === 'otp')
  const seen = new Set(known.map((x) => x.secret))
  const names = new Set(known.map((x) => JSON.stringify([x.issuer, x.account])))
  for (const r of list) {
    if (!r.otp) continue
    const o = r.otp
    r.duplicate = seen.has(o.secret)
    const name = JSON.stringify([o.issuer, o.account])
    r.clash = !r.duplicate && !!(o.issuer || o.account) && names.has(name)
    names.add(name)
    if (r.duplicate || r.clash) r.selected = false
    seen.add(o.secret)
  }
}
watch(items, () => check(rows.value))
function preview(data: Preview[]) {
  const list = data.map((x) => ({ ...x, selected: !!x.otp, duplicate: false, clash: false }))
  if (!list.length || list.length > 500) throw Error('单次请导入 1 至 500 条')
  check(list)
  rows.value = list
  error.value = ''
}
function reset() {
  input.value = ''
  rows.value = []
  parts.value = new Map()
  size.value = 0
  error.value = ''
  show.value = false
}
function parse(text: string, format = 'txt') {
  try {
    error.value = ''
    if (text.length > 2000000) throw Error('输入过长')
    if (text.trim().startsWith('otpauth-migration:')) {
      const result = migration(text.trim())
      if (size.value && (result.batch !== batch.value || result.size !== size.value))
        throw Error('不是同一批迁移码，请清空后重试')
      size.value = result.size
      batch.value = result.batch
      if (parts.value.has(result.index)) throw Error('已识别该分片，请继续扫描下一张')
      parts.value = new Map(parts.value).set(result.index, result.rows)
      rows.value = []
      input.value = ''
      if (!pending.value)
        preview(
          [...parts.value.entries()]
            .sort(([a], [b]) => a - b)
            .flatMap(([, list]) => list)
            .map((r, i) => ({ ...r, line: i + 1 })),
        )
    } else {
      if (pending.value) throw Error('当前迁移尚未完成，请继续扫码或先清空')
      size.value = 0
      parts.value = new Map()
      preview(parseRecords(text.trim(), format))
    }
  } catch (e) {
    error.value = e instanceof Error && e.name === 'Error' ? e.message : '解析失败，请检查输入格式'
  }
}
async function load() {
  const f = file.value?.files?.[0]
  if (!f) return
  const ext = f.name.split('.').at(-1)?.toLowerCase() || ''
  if (f.size > 2000000 || !['csv', 'json', 'txt'].includes(ext))
    error.value = '请选择 2 MB 以内的 CSV、TXT 或 JSON'
  else
    try {
      parse(await f.text(), ext)
    } catch {
      error.value = '读取失败'
    }
  file.value!.value = ''
}
function found(s: string) {
  if (!/^(otpauth(-migration)?:\/\/|[a-z2-7\s]+=*$)/i.test(s)) error.value = '无法识别为 2FA 二维码'
  else parse(s)
}
async function submit() {
  if (!me.value) {
    openAuth('save')
    return
  }
  const owner = me.value
  const todo = selected.value
  if (todo.some((r) => !r.otp!.issuer.trim() && !r.otp!.account.trim())) {
    error.value = '保存前请填写服务名称或账号标签'
    return
  }
  busy.value = true
  error.value = ''
  try {
    for (let i = 0; i < todo.length; i += 12) {
      const part = todo.slice(i, i + 12)
      for (const r of part) r.wire ??= await prepare(parseOtp(r.otp!.secret, r.otp))
      if (me.value !== owner) throw Error('登录账号已变更，请重新登录')
      const { results } = await api(
        '/vault/items/batch',
        part.map((r) => r.wire),
      )
      part.forEach((r, j) => {
        r.done = !results[j].error
        r.conflict = !r.done
        if (r.done) r.selected = false
      })
      if (part.some((r) => r.conflict)) throw Error('部分记录冲突，已保留原记录，请核对后再导入')
    }
    await refresh()
    emit('saved')
  } catch (e) {
    error.value = message(e) + '。重试不会重复创建已提交的记录。'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="stack">
    <div class="stack compact">
      <label
        >密钥或验证器链接<textarea
          :disabled="busy"
          rows="3"
          :class="{ conceal: !show && input }"
          spellcheck="false"
          autocomplete="off"
          v-model="input"
          placeholder="输入 Base32 密钥或 otpauth:// 链接，每行一条"
          @input="rows = []"
        ></textarea>
      </label>
      <div class="row between">
        <button class="subtle" @click="show = !show">{{ show ? '隐藏输入' : '显示输入' }}</button><button
          class="solid"
          :disabled="!input.trim() || busy"
          @click="parse(input)"
        >
          生成验证码
        </button>
      </div>
    </div>
    <Scan v-if="!busy && !authDialog" @found="found" />
    <details>
      <summary class="row"><FileUp />批量导入文件<ChevronDown /></summary>
      <div class="stack compact">
        <small>支持 TXT、CSV、本系统的 2FA JSON 备份。Google 验证器迁移码请逐张扫码。</small>
        <input type="file" accept=".csv,.txt,.json" :disabled="busy" ref="file" @change="load" />
        <button
          class="outline"
          @click="download('issuer,account,secret,algorithm,digits,period\r\n', 'template.csv')"
        >
          <Download />CSV 模板
        </button>
      </div>
    </details>
    <p v-if="size" class="muted">
      迁移二维码 · 已识别 {{ parts.size }}/{{ size }} {{ pending ? '，请继续扫码' : '' }}
    </p>
    <div class="row between" v-if="rows.length || size || input">
      <b>{{ rows.length ? '预览 · ' + rows.length + ' 条' : '' }}</b><button
        :disabled="busy"
        @click="reset"
      >
        <Trash2 />清空
      </button>
    </div>
    <small v-if="rows.some((r) => r.wire)"
      >已保存 {{ rows.filter((r) => r.done).length }} · 待确认
      {{ rows.filter((r) => r.wire && !r.done && !r.conflict).length }} · 冲突
      {{ rows.filter((r) => r.conflict).length }}</small
    >
    <div v-for="(r, i) in rows" :key="i" class="box stack compact">
      <div class="row between">
        <label class="row"
          ><input type="checkbox" v-model="r.selected" :disabled="busy || r.done || !r.otp" />第
          {{ r.line }} 行</label
        ><small>{{
          r.done
            ? '已保存'
            : r.conflict
              ? '冲突'
              : r.wire
                ? '待确认'
                : r.duplicate
                  ? '重复项，默认跳过'
                  : r.clash
                    ? '同名不同密钥，请核对'
                    : ''
        }}</small>
      </div>
      <p v-if="r.error" role="alert">{{ r.error }}</p>
      <template v-if="r.otp"
        ><Code :otp="r.otp" />
        <div class="cols">
          <input
            aria-label="服务名称"
            v-model="r.otp.issuer"
            :disabled="!!r.wire"
            placeholder="服务名称"
            maxlength="200"
          /><input
            aria-label="账号标签"
            v-model="r.otp.account"
            :disabled="!!r.wire"
            placeholder="账号标签"
            maxlength="200"
          />
        </div>
        <details>
          <summary>参数 · {{ r.otp.algorithm }} · {{ r.otp.digits }} 位 · {{ r.otp.period }} 秒</summary>
          <div class="cols">
            <select aria-label="算法" :disabled="!!r.wire" v-model="r.otp.algorithm">
              <option>SHA1</option>
              <option>SHA256</option>
              <option>SHA512</option></select
            ><select aria-label="位数" :disabled="!!r.wire" v-model.number="r.otp.digits">
              <option>6</option>
              <option>8</option></select
            ><input
              aria-label="周期秒数"
              type="number"
              :value="r.otp.period"
              :disabled="!!r.wire"
              min="1"
              max="86400"
              @change="
                (e) => {
                  const el = e.target as HTMLInputElement
                  if (el.valueAsNumber > 0 && el.validity.valid) r.otp!.period = el.valueAsNumber
                  else el.value = String(r.otp!.period)
                }
              "
            />
          </div>
        </details>
      </template>
    </div>
    <p role="alert" v-if="error">{{ error }}</p>
    <button
      v-if="rows.length"
      :disabled="busy || pending || !selected.length"
      class="solid"
      @click="submit"
    >
      {{
        busy
          ? '正在保存…'
          : !me
            ? sessionActive
              ? '解锁后保存'
              : '登录后保存'
            : '保存到密码库 · ' + selected.length
      }}
    </button>
  </div>
</template>
