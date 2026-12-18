<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { api } from './api'
import Modal from './Modal.vue'
import { b, load, show, state } from './store'
import { full, num, message } from './format'

type Exception = {
  rev: number
  issue?: string
  ticket?: string
  method?: string
  retro?: number
  id: number
  person: string
  status: string
  message: string
  end: string
}
type Review = {
  checkedAt?: string
  exceptions: Exception[]
  jobs: { name: string; checked: string; result: string }[]
  duty?: boolean
  warnings: { trip: number | null; phase: string; created: string; status: string; code?: string }[]
}
const data = ref<Review>(),
  error = ref(''),
  busy = ref(false)
const details = ref<HTMLElement>()
const jobName = (name: string) =>
  ({ oa: '审批同步', directory: '成员同步', availability: '入口监测', notice: '工作通知' })[name] ||
  '同步'
function attention(job: Review['jobs'][number]) {
  const now = data.value?.checkedAt || b.now
  const age = Date.parse(now + 'Z') - Date.parse(job.checked + 'Z')
  if (age > (data.value?.checkedAt ? 300000 : 180000)) return '未按时更新'
  if (job.name === 'availability') {
    if (job.result === 'delivery') return '钉钉预警未确认送达'
    if (job.result === 'error') return '用车入口异常'
    if (job.result === 'checking') return ''
  }
  return job.result === 'ok' ? '' : '待核查'
}
const alertText = computed(() => {
  const review = data.value
  if (!review?.checkedAt) return ''
  const messages = []
  if (review.exceptions.length) messages.push('有审批单需核对，请先查钉钉原单，勿重复提交')
  for (const job of review.jobs) {
    const issue = attention(job)
    if (issue) messages.push(jobName(job.name) + ' · ' + issue)
  }
  if (review.warnings.length) messages.push('有工作通知发送异常')
  return messages.join('。')
})
const closing = ref<Exception>()
const reason = ref(''),
  verified = ref(false)
function openClose(t: Exception) {
  error.value = reason.value = ''
  verified.value = false
  closing.value = t
}
let checking = false
async function refresh() {
  if (document.hidden || busy.value || closing.value || checking) return
  checking = true
  try {
    data.value = await api<Review>('hr/review')
    error.value = ''
  } catch (e) {
    error.value = message(e)
  } finally {
    checking = false
  }
}
watch(
  () => state.idle,
  (idle, _, cleanup) => {
    if (!idle) refresh()
    const timer = window.setInterval(refresh, idle ? 300000 : 60000)
    cleanup(() => window.clearInterval(timer))
  },
  { immediate: true }
)
onMounted(() => {
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('online', refresh)
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', refresh)
  window.removeEventListener('online', refresh)
})
async function handle(id: number, operation: string) {
  if (busy.value) return
  const t = closing.value
  if (operation === 'close' && (!t?.issue || t.id !== id || !verified.value || !reason.value.trim())) {
    error.value = '请填写核实原因并确认已核对原审批。'
    return
  }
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
    await api('hr/reconcile', {
      id,
      operation,
      ...(operation === 'close' && t?.issue
        ? {
            rev: t.rev,
            issue: t.issue,
            reason: reason.value.trim(),
            confirmed: 1,
          }
        : {}),
    })
    closing.value = undefined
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
  <Teleport defer to="#dispatch-sync-alert">
    <div v-if="alertText" class="warn" role="alert">
      {{ alertText }}
      <button @click="details?.scrollIntoView({ block: 'center' })">查看明细</button>
    </div>
  </Teleport>
  <section class="panel" ref="details">
    <div class="section">
      <h2>审批与通知</h2>
      <button class="text" :disabled="busy" @click="refresh">核查</button>
    </div>
    <p class="warn" role="alert" v-if="error && !closing">{{ error }}</p>
    <template v-if="data">
      <small v-if="data.duty">HR 待办通知已开启</small>
      <small v-if="!data.jobs.length">等待首次定时同步</small>
      <div v-for="j in data.jobs" :key="j.name" class="row sync-line">
        <small>{{ jobName(j.name) }} · {{ full(j.checked) }}</small>
        <span class="badge amber" v-if="attention(j)">{{ attention(j) }}</span>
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
          <button
            v-if="t.status === 'review' && t.issue"
            class="plain"
            :disabled="busy"
            @click="openClose(t)"
          >
            核实后关闭
          </button>
          <template v-if="t.status !== 'review'">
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
        {{ w.phase === 'approvalcc' ? '审批抄送' : '' }}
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
  <Modal
    v-if="closing"
    title="关闭本地异常申请"
    :error="error"
    @close="!busy && (closing = undefined)"
    @submit="handle(closing.id, 'close')"
  >
    <div class="recap">
      <b>{{ num(closing.id) }} · {{ closing.person }}</b>
      <p>{{ closing.message }}</p>
      <p v-if="closing.ticket">钉钉审批单号 {{ closing.ticket }}</p>
    </div>
    <p>
      只关闭本地申请并释放该时段的占位，保留原审批记录。不会撤销或批准钉钉审批。请先核实没有派车，仍在审批中的单据请先在钉钉处理。
    </p>
    <label>
      核实原因
      <textarea
        v-model="reason"
        maxlength="300"
        required
        rows="3"
        placeholder="说明核实结果及关闭原因"
      />
    </label>
    <label class="verified">
      <input type="checkbox" v-model="verified" required />
      已核对原审批和车辆交接情况
    </label>
    <button class="wide primary" :disabled="busy || !verified || !reason.trim()">
      确认关闭本地申请
    </button>
  </Modal>
</template>
<style scoped>
.verified {
  display: flex;
  align-items: center;
  gap: 8px;
}
.verified input {
  width: 17px;
  height: 17px;
  flex: none;
  margin: 0;
}
.sync-line {
  padding: 6px 0;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
