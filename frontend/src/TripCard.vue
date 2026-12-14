<script setup lang="ts">
import { computed } from 'vue'
import type { Trip } from './types'
import { b, show } from './store'
import { ongoing, range, num, tone, full, time } from './format'
const props = defineProps<{ trip: Trip }>()
const using = computed(() => ['out', 'late'].includes(props.trip.state))
const remaining = computed(() => {
  const minutes = (Date.parse(props.trip.end + 'Z') - Date.parse(b.now + 'Z')) / 60000
  if (minutes <= 0) return minutes === 0 ? '已到还车时间' : '超时 ' + -minutes + ' 分钟，待 HR 确认收车'
  return (
    '距还车还有 ' +
    (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') +
    (minutes % 60 ? (minutes % 60) + ' 分钟' : '')
  )
})
const canManage = computed(() => b.user.hr && b.approvalRequired)
const blocked = computed(() => {
  const t = props.trip,
    c = b.cars.find((c) => c.id === t.car)
  if (b.approvalRequired) {
    if (t.state === 'blocked' && t.end <= b.now)
      return (t.held ? '车辆已停用，' : '') + '预约时段内未能交接，请勿取车，等待 HR 核实。'
    if (t.state === 'blocked' && !t.held) return '前一单尚未交接，请勿取车，请联系 HR。'
    if (c?.alerts.length && ongoing(t)) return '车辆已停用，请勿取车或继续使用，请联系 HR。'
    return ''
  }
  if (c?.alerts.length && t.state === 'returning') return '车辆已停用。'
  if (c?.alerts.length && ongoing(t))
    return t.state === 'booked' ? '车辆停用，请联系 HR 改派。' : '车辆已停用，仍可正常提交还车。'
  if (t.state !== 'booked') return ''
  if (c && (['逾期未还', '待验收'].includes(c.status) || (t.start <= b.now && c.status === '用车中')))
    return '上一单尚未交接，请联系 HR。'
  if (
    t.start <= b.now &&
    b.mine.some((x) => x.id !== t.id && ['out', 'late', 'returning'].includes(x.state))
  )
    return '请先完成上一单的还车及验收。'
  return ''
})
</script>
<template>
  <article class="mytrip">
    <div class="row">
      <strong class="times">{{ range(trip, b.now) }}</strong>
      <span class="badge" :class="tone(trip.state)">{{ trip.label }}</span>
    </div>
    <p>
      <b v-if="trip.plate" class="plate">{{ trip.plate }}</b>
      {{ trip.purpose }}
    </p>
    <p v-if="trip.feedback">已确认还车 · {{ trip.feedback }}{{ using ? '，等 HR 收车' : '' }}</p>
    <p v-if="trip.note" :class="{ warn: trip.state !== 'done' }">
      <b v-if="trip.state === 'done' && trip.car">收车备注 ·</b>
      <b v-if="trip.picked && using && !trip.note.startsWith('延期')">验收退回 ·</b>
      {{ trip.note }}
    </p>
    <p v-if="blocked" class="warn">{{ blocked }}</p>
    <p v-if="trip.state === 'approving'">
      {{
        trip.oa === 'review'
          ? trip.method && trip.method !== 'company'
            ? '请在钉钉查看进度，审批通过后直接留档。'
            : trip.retro
              ? '请在钉钉「OA 审批」查看进度或撤销，通过后由 HR 核实。'
              : '请在钉钉「OA 审批」查看进度或撤销，通过后由 HR 派车。'
          : '正在向钉钉提交，请勿重复申请。'
      }}
    </p>
    <p v-else-if="trip.state === 'confirming'" class="warn">
      暂未确认审批结果，请核对钉钉审批记录，勿重复提交。
    </p>
    <p v-else-if="trip.state === 'sendfailed'" class="warn">
      未能发起钉钉审批，请联系 HR 核查原单，勿重复申请。
    </p>
    <p v-else-if="trip.filingReview && !trip.note" class="warn">
      审批已通过，用车时段与公司车交接重叠，等待 HR 核实。
    </p>
    <p
      v-else-if="
        trip.method && trip.method !== 'company' && trip.state === 'pending' && !trip.filingReview
      "
    >
      等待 HR 审批留档。
    </p>
    <p v-else-if="trip.retro && trip.state === 'pending' && !trip.filingReview">
      {{
        trip.retro === 'returned'
          ? '等待 HR 核实实际车辆和归还时间后归档。'
          : '等待 HR 核实车辆使用情况。'
      }}
    </p>
    <p v-else-if="trip.direct && trip.state === 'pending' && !trip.filingReview">等待 HR 审批派车。</p>
    <p v-else-if="!blocked && b.approvalRequired && (using || trip.state === 'booked')">
      {{
        trip.retro
          ? '用车结束后请将车辆和钥匙交还 HR。'
          : trip.end > b.now
            ? '请向 HR 领取钥匙，用车结束后将车辆和钥匙交还 HR。'
            : '已用车请交还车辆和钥匙，未领车请联系 HR 取消。'
      }}
    </p>
    <p v-else-if="!blocked && !trip.filingReview && trip.oa === 'approved' && trip.state === 'pending'">
      {{ canManage ? '钉钉已通过，可以分配车辆。' : '钉钉已通过，等待 HR 派车。' }}
    </p>
    <p v-else-if="trip.oa === 'approved' && trip.state === 'declined'">
      钉钉审批已通过，{{
        trip.method !== 'company' ? 'HR 已退回留档。' : trip.retro ? 'HR 已退回补申请。' : '本次未派车。'
      }}
    </p>
    <p v-else-if="trip.state === 'returning'">
      {{ canManage ? '已提交还车，请核对钥匙后验收。' : '已提交还车，等待 HR 验收。' }}
    </p>
    <p v-if="using && b.approvalRequired" class="countdown" :class="{ warn: trip.state === 'late' }">
      {{ remaining }}
    </p>
    <p v-if="trip.requested && !trip.held" class="warn">
      申请延期至 {{ full(trip.requested) }}，待 HR 处理。当前归还时间仍有效。
    </p>
    <p v-else-if="trip.originalEnd && trip.originalEnd !== trip.end">
      <small>原定 {{ full(trip.originalEnd) }} 归还，已延期。</small>
    </p>
    <details v-if="trip.oaNumber">
      <summary>审批详情</summary>
      <small>
        钉钉审批单 {{ trip.oaNumber }}
        <br v-if="ongoing(trip)" />
        {{
          !trip.filingReview && ['pending', 'booked'].includes(trip.state)
            ? '改期需取消后重新申请。'
            : ''
        }}
      </small>
    </details>
    <div class="row trip-foot">
      <small>{{ num(trip.id) }}　{{ trip.manager ? trip.manager + ' 办理' : '' }}</small>
      <div class="actions">
        <button v-if="trip.state === 'pending' && !b.approvalRequired" @click="show('move', trip)">
          改期
        </button>
        <button
          v-if="
            (trip.state === 'pending' && !trip.filingReview) ||
            (trip.state === 'booked' && (!b.approvalRequired || canManage))
          "
          @click="show('cancel', trip)"
        >
          取消申请
        </button>
        <button
          v-if="
            canManage &&
            trip.method === 'company' &&
            trip.state === 'pending' &&
            (trip.oa === 'approved' || trip.direct)
          "
          class="primary"
          @click="show('assign', trip)"
        >
          {{ trip.retro ? '核实补申请' : trip.direct ? '审批并派车' : '分配车辆' }}
        </button>
        <button
          v-if="canManage && (using || trip.state === 'returning')"
          class="primary"
          @click="show('receive', trip)"
        >
          确认收车
        </button>
        <small v-if="!blocked && trip.state === 'booked' && trip.start > b.now">
          {{ trip.start.slice(0, 10) === b.now.slice(0, 10) ? time(trip.start) : full(trip.start) }}
          起可取车
        </small>
        <button
          v-else-if="!b.approvalRequired && trip.state === 'booked'"
          :disabled="!!blocked"
          class="primary"
          @click="show('pickup', trip)"
        >
          确认取车
        </button>
        <template v-if="using && b.approvalRequired">
          <button v-if="!canManage && !trip.feedback" class="soft" @click="show('feedback', trip)">
            确认还车
          </button>
          <button @click="show('issue', trip)">故障上报</button>
          <button v-if="!trip.requested && !trip.held" class="soft" @click="show('extend', trip)">
            申请延期
          </button>
        </template>
        <template v-else-if="using">
          <button class="text" @click="show('alerts', trip)">还车提醒</button>
          <button class="primary" @click="show('return', trip)">确认还车</button>
        </template>
      </div>
    </div>
  </article>
</template>
<style scoped>
.countdown {
  font-weight: 600;
  color: var(--blue);
}
.mytrip .actions {
  flex-wrap: wrap;
}

details {
  margin-top: 8px;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
</style>
