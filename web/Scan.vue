<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { Camera, ImagePlus } from '@lucide/vue'
const emit = defineEmits<{ found: [s: string] }>()
const video = ref<HTMLVideoElement>(),
  file = ref<HTMLInputElement>(),
  error = ref(''),
  active = ref(false)
let stream: MediaStream | undefined,
  timer = 0,
  disposed = false
function stop() {
  active.value = false
  stream?.getTracks().forEach((t) => t.stop())
  clearInterval(timer)
  if (video.value) video.value.srcObject = null
}
async function read(source: CanvasImageSource, w: number, h: number) {
  const scale = Math.min(1, 1800 / Math.max(w, h)),
    canvas = document.createElement('canvas')
  canvas.width = w * scale
  canvas.height = h * scale
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const { default: jsQR } = await import('jsqr')
  const result = jsQR(data.data, data.width, data.height)
  if (result && !disposed) {
    stop()
    emit('found', result.data)
    return true
  }
  return false
}
async function load(f?: File) {
  if (!f) return
  error.value = ''
  stop()
  try {
    if (f.size > 10000000 || !/^image\/(png|jpeg|webp|gif)$/.test(f.type)) throw Error()
    const bitmap = await createImageBitmap(f)
    try {
      if (!(await read(bitmap, bitmap.width, bitmap.height))) throw Error()
    } finally {
      bitmap.close()
    }
  } catch {
    error.value = '未能识别二维码，请使用清晰的 PNG、JPG 或 WebP 图片（10 MB 以内）'
  }
  if (file.value) file.value.value = ''
}
async function start() {
  if (active.value) {
    stop()
    return
  }
  error.value = ''
  try {
    active.value = true
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
    })
    if (disposed || !active.value) {
      stop()
      return
    }
    const v = video.value!
    v.srcObject = stream
    await v.play()
    if (disposed || !active.value) return stop()
    let reading = false
    timer = window.setInterval(async () => {
      if (!reading && v.videoWidth) {
        reading = true
        try {
          await read(v, v.videoWidth, v.videoHeight)
        } catch {
          stop()
          error.value = '扫码失败，请使用图片或手动输入'
        } finally {
          reading = false
        }
      }
    }, 350)
  } catch {
    stop()
    error.value = '无法访问摄像头，请检查权限或使用二维码图片'
  }
}
function paste(e: ClipboardEvent) {
  const f = e.clipboardData?.files[0]
  if (f) {
    e.preventDefault()
    load(f)
  }
}
onMounted(() => window.addEventListener('paste', paste))
onBeforeUnmount(() => {
  disposed = true
  stop()
  window.removeEventListener('paste', paste)
})
</script>
<template>
  <div class="stack compact" @dragover.prevent @drop.prevent="load($event.dataTransfer?.files[0])">
    <div class="row wrap">
      <button type="button" class="outline" @click="file?.click()"><ImagePlus />二维码图片</button
      ><button type="button" class="outline" @click="start">
        <Camera />{{ active ? '停止扫码' : '摄像头' }}</button
      ><input class="hidden" ref="file" type="file" accept="image/*" @change="load(file?.files?.[0])" />
    </div>
    <small>支持拖入或粘贴截图，图片仅在本机识别。</small
    ><video v-show="active" ref="video" muted playsinline></video>
    <p role="alert" v-if="error">{{ error }}</p>
  </div>
</template>
