<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import Importer from './Importer.vue'
import Generator from './Generator.vue'
import Editor from './Editor.vue'
import { me, sessionActive, openAuth, notify } from './store'
const route = useRoute(),
  router = useRouter()
const generator = computed(() => route.params.section === 'password'),
  pass = ref('')
watch(generator, () => (pass.value = ''))
function usePassword(s: string) {
  pass.value = s
  if (!me.value) openAuth('save')
}
function saved() {
  notify('已加密保存')
  router.push(generator.value ? '/vault/accounts' : '/vault/2fa')
}
</script>
<template>
  <main class="tool stack">
    <div>
      <h1>{{ generator ? '密码生成器' : '动态验证码' }}</h1>
      <p class="muted intro">在当前浏览器内生成，临时内容不会上传或保留历史。</p>
    </div>
    <nav class="seg wide">
      <RouterLink to="/tools/2fa" :class="{ active: !generator }">双因素认证</RouterLink
      ><RouterLink to="/tools/password" :class="{ active: generator }">密码生成器</RouterLink>
    </nav>
    <Generator
      v-if="generator"
      :label="me ? '新建账号并填入密码' : sessionActive ? '解锁后保存' : '登录后保存'"
      @use="usePassword"
    />
    <Importer v-else @saved="saved" />
    <Editor v-if="me && pass" :password="pass" @close="pass = ''" @saved="saved" />
  </main>
</template>
