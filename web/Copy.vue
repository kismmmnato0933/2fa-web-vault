<script setup lang="ts">
import { ref } from 'vue'
import { Check, Copy } from '@lucide/vue'
const p = defineProps<{ label: string; value: string | (() => string) }>()
const state = ref('')
let timer = 0
async function copy() {
  try {
    await navigator.clipboard.writeText(typeof p.value === 'string' ? p.value : p.value())
    state.value = '已复制'
  } catch {
    state.value = '复制失败，请手动选择'
  }
  clearTimeout(timer)
  timer = window.setTimeout(() => (state.value = ''), 2000)
}
</script>
<template>
  <button
    type="button"
    class="icon copy"
    :aria-label="'复制' + label"
    :data-hint="state || '复制' + label"
    :class="{ feedback: state }"
    @click="copy"
  >
    <Check v-if="state === '已复制'" /><Copy v-else /><span class="sr-only" role="status">{{
      state
    }}</span>
  </button>
</template>
