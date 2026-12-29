<script setup lang="ts">
import { ref, watch } from 'vue'
import { RefreshCw } from '@lucide/vue'
import Copy from './Copy.vue'
import { password } from '../shared/tools'
const emit = defineEmits<{ use: [s: string] }>()
defineProps<{ label: string }>()
const length = ref(20),
  options = ref([true, true, true, true]),
  exclude = ref(false),
  value = ref('')
function generate() {
  value.value = options.value.some(Boolean) ? password(length.value, options.value, exclude.value) : ''
}
watch([length, options, exclude], generate, { deep: true, immediate: true })
</script>
<template>
  <div class="stack">
    <div class="generated row">
      <code class="grow">{{ value || '请选择至少一种字符' }}</code><button
        class="icon"
        type="button"
        @click="generate"
        aria-label="重新生成"
      >
        <RefreshCw /></button
      ><Copy v-if="value" label="密码" :value="value" />
    </div>
    <div class="row between">
      <label for="length">密码长度</label><b>{{ length }} 位</b>
    </div>
    <input id="length" type="range" v-model.number="length" min="4" max="128" />
    <div>
      <label
        class="setting"
        v-for="(label, i) of ['大写字母 A–Z', '小写字母 a–z', '数字 0–9', '特殊符号 !@#']"
        :key="label"
        >{{ label }}<input type="checkbox" role="switch" v-model="options[i]"
      /></label>
      <label class="setting"
        >排除易混淆字符<input type="checkbox" role="switch" v-model="exclude"
      /></label>
    </div>
    <button type="button" class="solid" :disabled="!value" @click="emit('use', value)">
      {{ label }}
    </button>
  </div>
</template>
