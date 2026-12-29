<script setup lang="ts">
import { computed } from 'vue'
const props = defineProps<{ name: string }>()
const key = computed(() => props.name.toLowerCase().trim())
</script>
<template>
  <span class="logo"
    ><svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      v-if="['cloudflare', 'github', 'figma', 'linear', 'notion', 'stripe'].includes(key)"
    >
      <g v-if="key === 'cloudflare'">
        <path fill="#f48120" d="M1 16a5 5 0 0 1 5-6 7 7 0 0 1 13 3l-2 4H1Z" />
        <path fill="#faad3e" d="M18 17l2-4a4 4 0 0 1 4 4Z" />
        <path stroke="white" d="M6 15h12" />
      </g>
      <g v-if="key === 'github'">
        <circle cx="12" cy="12" r="10.4" fill="#151515" />
        <path fill="white" d="M6 7V4l4 2h4l4-2v3c3 4 1 8-4 9l.5 6h-5l.4-6C5 15 3 11 6 7" />
      </g>
      <g v-if="key === 'figma'">
        <path fill="#f24e1e" d="M12 1H8a3.7 3.7 0 0 0 0 7.4h4Z" />
        <path fill="#ff7262" d="M12 1h4a3.7 3.7 0 1 1 0 7.4h-4Z" />
        <path fill="#a259ff" d="M12 8.4H8a3.7 3.7 0 0 0 0 7.4h4Z" />
        <circle cx="15.7" cy="12.1" r="3.7" fill="#1abcfe" />
        <path fill="#0acf83" d="M12 15.8H8a3.7 3.7 0 1 0 4 3.7Z" />
      </g>
      <path
        v-if="key === 'linear'"
        fill="#5e6ad2"
        d="M3 7a10.3 10.3 0 0 1 14 14ZM2 9l13 13h-3L2 12Zm0 6 7 7a10 10 0 0 1-7-7Z"
      />
      <g v-if="key === 'notion'">
        <path
          stroke="#121212"
          stroke-width="1.5"
          fill="none"
          d="M3 3l16-1 2 3v15l-16 2-2-3ZM3 3l2 3 16-1M5 6v16"
        />
        <path fill="#121212" d="M7 8h4l5 7V7h2v12h-3l-5-8v8H8V9Z" />
      </g>
      <path
        v-if="key === 'stripe'"
        fill="#635bff"
        d="M18 3v5c-3-2-8-2-8-.3 0 2 9 1 9 8 0 6-7 8-14 5v-5c5 3 9 2 9 .4 0-2-9-1-9-8 0-6 7-8 13-5Z"
      /></svg
    ><span v-else>{{ name.trim()[0]?.toUpperCase() || '•' }}</span></span
  >
</template>
