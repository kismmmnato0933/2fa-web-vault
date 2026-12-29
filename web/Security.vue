<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { defaultLockMinutes, maxLockMinutes, validLockMinutes } from '../shared/auto-lock'
import { me, openAuth, logout, notify, message, saveAutoLock } from './store'

const minutes = ref<number | string>(me.value?.autoLockMinutes ?? defaultLockMinutes)
const saving = ref(false)
const failure = ref('')
const valid = computed(() => validLockMinutes(minutes.value))
watch(
  () => me.value?.autoLockMinutes,
  (value, previous) => {
    if (value && minutes.value === previous) minutes.value = value
  },
)
async function save() {
  if (!validLockMinutes(minutes.value) || saving.value || minutes.value === me.value?.autoLockMinutes)
    return
  saving.value = true
  failure.value = ''
  try {
    await saveAutoLock(minutes.value)
  } catch (e) {
    failure.value = message(e)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <main v-if="me" class="pane">
    <h1>安全设置</h1>
    <p class="intro muted">{{ me.username }} · {{ me.role === 'admin' ? '管理员' : '普通用户' }}</p>
    <div class="field">
      <div class="grow">
        <h3>登录双因素认证</h3>
        <p class="muted">{{ me.mfa ? '已启用外部验证器' : '可添加外部验证器保护登录' }}</p>
      </div>
      <button
        v-if="me.role !== 'admin'"
        class="outline"
        @click="openAuth(me.mfa ? 'disable' : 'enable')"
      >
        {{ me.mfa ? '关闭' : '开启' }}</button><small v-else>管理员必须启用</small>
    </div>
    <div class="field">
      <div class="grow">
        <h3>主密码</h3>
        <p class="muted">更改后需重新登录并保存新恢复密钥。</p>
      </div>
      <button class="outline" @click="openAuth('change')">更改</button>
    </div>
    <div class="field">
      <div class="grow">
        <h3>密码库恢复密钥</h3>
        <p class="muted">请与一次性备用码分开保管。</p>
      </div>
      <button class="outline" @click="openAuth('rotate')">重新生成</button>
    </div>
    <form class="field lock-setting" @submit.prevent="save">
      <div class="grow">
        <h3><label for="idle-minutes">自动锁定</label></h3>
        <p class="muted" id="idle-help">
          当前闲置 {{ me.autoLockMinutes }} 分钟后锁定。默认 {{ defaultLockMinutes }} 分钟。
        </p>
      </div>
      <div class="row">
        <div class="duration">
          <input
            id="idle-minutes"
            type="number"
            inputmode="numeric"
            min="1"
            :max="maxLockMinutes"
            step="1"
            required
            v-model.number="minutes"
            :disabled="saving"
            :aria-invalid="!valid"
            aria-describedby="idle-help idle-range"
            @input="failure = ''"
          />
          <span class="muted">分钟</span>
        </div>
        <button class="solid" :disabled="saving || !valid || minutes === me.autoLockMinutes">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
      <small id="idle-range" :class="{ muted: valid }" :role="valid ? undefined : 'alert'"
        >请输入 1 至 {{ maxLockMinutes }} 之间的整数，设置随账号同步。</small
      >
      <p v-if="failure" role="alert">{{ failure }}</p>
    </form>
    <div class="field">
      <div class="grow">
        <h3>登录会话</h3>
        <p class="muted">登录有效期为 15 天，期间解锁只需主密码。</p>
      </div>
      <button class="outline" @click="logout().catch((e) => notify(message(e)))">退出登录</button>
    </div>
  </main>
</template>

<style scoped>
.lock-setting {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 16px;
}
.lock-setting small,
.lock-setting [role='alert'] {
  grid-column: 1 / -1;
  margin: 0;
}
.duration {
  position: relative;
  width: 126px;
}
.duration input {
  padding-right: 52px;
  font-variant-numeric: tabular-nums;
}
.duration span {
  position: absolute;
  right: 12px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  font-size: 14px;
}
@media (max-width: 600px) {
  .lock-setting {
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .duration {
    flex: 1;
  }
}
</style>
