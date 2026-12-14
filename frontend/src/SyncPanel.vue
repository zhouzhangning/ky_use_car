<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { api } from './api'
import { b, load, show } from './store'
import { full, num, message } from './format'

type Exception = {
  method?: string
  retro?: number
  id: number
  person: string
  status: string
  message: string
  end: string
}
type Review = {
  exceptions: Exception[]
  jobs: { name: string; checked: string; result: string }[]
  duty?: boolean
  warnings: { trip: number | null; phase: string; created: string; status: string; code?: string }[]
}
const data = ref<Review>(),
  error = ref(''),
  busy = ref(false)
let timer = 0
async function refresh() {
  if (document.hidden || busy.value) return
  try {
    data.value = await api<Review>('hr/review')
    error.value = ''
  } catch (e) {
    error.value = message(e)
  }
}
onMounted(() => {
  refresh()
  timer = window.setInterval(refresh, 60000)
})
onUnmounted(() => window.clearInterval(timer))
async function handle(id: number, operation: string) {
  if (busy.value) return
  if (
    operation === 'dismiss' &&
    !window.confirm(
      '请先到钉钉核对，确认未发起或已撤销。仅关闭本地异常单，不会撤销或通过钉钉审批。继续关闭？'
    )
  )
    return
  if (operation === 'retry' && !window.confirm('确认原单未送达钉钉？将沿用原申请重新发起一次。')) return
  busy.value = true
  try {
    await api('hr/reconcile', { id, operation })
    await load()
    data.value = await api<Review>('hr/review')
    error.value = ''
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="panel">
    <div class="section">
      <h2>审批与通知</h2>
      <button class="text" :disabled="busy" @click="refresh">核查</button>
    </div>
    <p class="warn" role="alert" v-if="error">{{ error }}</p>
    <template v-if="data">
      <small v-if="data.duty">HR 待办通知已开启</small>
      <small v-if="!data.jobs.length">等待首次定时同步</small>
      <div v-for="j in data.jobs" :key="j.name" class="row sync-line">
        <small>{{ j.name === 'oa' ? '审批同步' : '工作通知' }} · {{ full(j.checked) }}</small>
        <span
          class="badge amber"
          v-if="j.result !== 'ok' || Date.parse(b.now + 'Z') - Date.parse(j.checked + 'Z') > 180000"
        >
          待核查
        </span>
      </div>
      <article v-for="t in data.exceptions" :key="t.id" class="task">
        <div class="row">
          <b>{{ t.person }}</b>
          <button class="text" @click="show('history', undefined, t.id)">{{ num(t.id) }}</button>
        </div>
        <p>
          {{ t.message }} · {{ t.retro ? '补申请至 ' + t.end.replace('T', ' ') : full(t.end) + ' 截止' }}
        </p>
        <div class="actions">
          <button
            v-if="t.status === 'review'"
            :disabled="busy"
            class="soft"
            @click="handle(t.id, 'check')"
          >
            重新查询
          </button>
          <template v-else>
            <button class="plain" :disabled="busy" @click="handle(t.id, 'dismiss')">核对后关闭</button>
            <button
              v-if="
                t.status === 'failed' &&
                ((t.method && t.method !== 'company') || t.retro || t.end > b.now)
              "
              :disabled="busy"
              class="soft"
              @click="handle(t.id, 'retry')"
            >
              重试发起
            </button>
          </template>
        </div>
      </article>
      <p v-for="(w, i) in data.warnings" :key="i" class="warn">
        {{ w.trip ? num(w.trip) : w.phase === 'hrissue' ? '异常上报' : '测试消息' }} ·
        {{ full(w.created) }} 通知{{
          w.code === 'identity'
            ? '未发送，请核对收件人绑定与权限。'
            : w.status === 'failed'
              ? '发送失败'
              : '未确认送达'
        }}
      </p>
    </template>
  </section>
</template>
<style scoped>
.sync-line {
  padding: 6px 0;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
