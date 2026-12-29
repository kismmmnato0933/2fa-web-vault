<script setup lang="ts">
import { computed } from 'vue'
import Copy from './Copy.vue'
import { time } from './store'
import { generateCode, type Otp } from '../shared/tools'
const p = defineProps<{ otp: Otp }>()
const left = computed(() => p.otp.period - (Math.floor(time.value / 1000) % p.otp.period))
const step = computed(() => Math.floor(time.value / (p.otp.period * 1000)))
const digits = computed(() => {
  const code = generateCode(p.otp, step.value * p.otp.period * 1000)
  return code.slice(0, code.length / 2) + ' ' + code.slice(code.length / 2)
})
</script>
<template>
  <div class="row otp">
    <strong>{{ digits }}</strong><span
      class="timer"
      :class="{ end: left <= 5 }"
      :style="{ '--progress': (left / otp.period) * 100 + '%' }"
      :aria-label="'剩余 ' + left + ' 秒'"
      ><span>{{ left }}</span></span
    ><Copy label="验证码" :value="() => generateCode(otp)" />
  </div>
</template>
