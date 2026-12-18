<script setup lang="ts">
import { requestId } from './mobile'
import { privatePlate } from '../../shared/privatePlate.mjs'
import { computed, watch, ref } from 'vue'
import { application, chooseDuration, chooseStart, timeCaption, timeProblem } from './bookingTime'
import { b, cfg, state, navigate, draft, focus, show, submit, fail, refresh } from './store'
import { dayName, time, indexOfDay, dayShift, shortDate, ongoing, message } from './format'
import TripCard from './TripCard.vue'
import TripHistory from './TripHistory.vue'
import Timeline from './Timeline.vue'
import Calendar from './Calendar.vue'
import ScheduleCalendar from './ScheduleCalendar.vue'
import { available } from './avail'
const cloud = import.meta.env.MODE === 'cloud'
const active = computed(() => b.mine.filter(ongoing).sort((a, b) => a.start.localeCompare(b.start)))
const closed = computed(() => b.mine.filter((t) => !ongoing(t)))
const selected = computed(() => draft.value.start.slice(0, 10))
const strip = computed(() => {
  const p = b.policy
  const offset = Math.max(
    0,
    Math.min(Math.floor(indexOfDay(selected.value, p.first) / 7) * 7, indexOfDay(p.last, p.first) - 6)
  )
  return Array.from({ length: 7 }, (_, k) => {
    const i = offset + k,
      day = dayShift(p.first, i)
    const name =
      i === 0
        ? '今天'
        : i === 1
          ? '明天'
          : day.endsWith('-01')
            ? Number(day.slice(5, 7)) + ' 月'
            : dayName(day).slice(-2)
    return { day, i, name }
  })
})
const problem = computed(() => timeProblem(draft.value, b.now, b.policy.last, b.approvalRequired))
const caption = computed(() => timeCaption(draft.value))
const nextDay = computed(() => dayShift(selected.value, 1))
const formError = ref('')
const retro = computed(() => b.approvalRequired && !draft.value.immediate && draft.value.start < b.now)
const returned = computed(() => retro.value && draft.value.end <= b.now)
const methods = { company: '申请公司车', private: '自用车', other: '其它' }
const company = computed(() => draft.value.method === 'company')
const needsPlate = computed(
  () => b.approvalRequired && cfg.value?.ding?.automatic && draft.value.method === 'private'
)
const limit = computed(() => (b.approvalRequired ? 280 : 300))
const purpose = computed(() => draft.value.purpose.trim())
const noCar = computed(
  () =>
    b.approvalRequired &&
    b.plan &&
    company.value &&
    !retro.value &&
    !problem.value &&
    available(draft.value.start, draft.value.end).length === 0
)
const reached = computed(
  () =>
    b.approvalRequired &&
    company.value &&
    draft.value.start > b.now &&
    !!b.policy.maxAdvance &&
    (b.policy.used || 0) >= b.policy.maxAdvance
)
function payload() {
  const d = draft.value
  const values = application(d, purpose.value)
  if (b.approvalRequired) {
    delete values.purpose
    values.method = d.method || 'company'
    values.remark = purpose.value
    if (needsPlate.value) values.privatePlate = privatePlate(d.privatePlate)
  }
  return values
}
const expanded = ref(!draft.value.immediate || draft.value.minutes === null)
watch(draft, (next) => {
  expanded.value = !next.immediate || next.minutes === null
})
function nowOnly() {
  changeStart(b.now, true)
  if (draft.value.minutes === null) chooseDuration(draft.value, 60)
  expanded.value = false
}
function chooseDay(day: string) {
  expanded.value = true
  pick(day)
}
const fields = [
  ['start', '出发'],
  ['end', '预计返回'],
] as const
function changeStart(next: string, immediate = false) {
  chooseStart(draft.value, next, immediate)
  const day = immediate ? '' : selected.value
  if (b.day !== selected.value || state.focus !== day) focus(day).catch(fail)
}
function pick(day: string) {
  const v = day + 'T' + time(draft.value.start)
  if (!b.approvalRequired && day === b.policy.first && v <= b.now) changeStart(b.now, true)
  else changeStart(v)
}
function setEnd(next: string) {
  draft.value.minutes = null
  draft.value.end = next
}
function edit(event: Event, k: 'start' | 'end', isDate: boolean) {
  const input = event.target as HTMLInputElement
  const original = draft.value[k]
  if (!input.value || !input.validity.valid) {
    input.value = isDate ? original.slice(0, 10) : time(original)
    formError.value = '请选择有效时间，出发和返回日期均需在可预约范围内。'
    return
  }
  formError.value = ''
  const next = isDate ? input.value + original.slice(10) : original.slice(0, 11) + input.value
  if (k === 'start') changeStart(next)
  else setEnd(next)
}
watch(
  () => JSON.stringify(payload()),
  () => {
    draft.value.token = requestId()
    formError.value = ''
  },
  { flush: 'sync' }
)
async function apply() {
  const d = draft.value
  if (state.busy || problem.value || reached.value || b.user.needsReviewer) return
  if (needsPlate.value && !privatePlate(d.privatePlate)) {
    formError.value = '请填写完整的自用车车牌号，例如浙A12345。'
    return
  }
  if (purpose.value.length > limit.value) {
    formError.value = '备注过长，请缩短到 ' + limit.value + ' 字以内。'
    return
  }
  if (!purpose.value && (!b.approvalRequired || d.method === 'other')) {
    formError.value = b.approvalRequired ? '请填写备注。' : '请填写用车事由。'
    return
  }
  formError.value = ''
  try {
    await submit('apply', payload(), d.token)
  } catch (e) {
    formError.value = message(e)
  }
}
</script>
<template>
  <div class="title">
    <div>
      <h1>{{ state.tab === 'mine' ? '我的用车' : '申请用车' }}</h1>
      <p>
        {{
          state.tab === 'mine'
            ? cfg?.ding?.automatic
              ? '用车号 ' + b.user.id.slice(0, 8)
              : cloud
                ? '查看用车进度与记录'
                : '进行中的申请和最近 50 笔记录'
            : b.approvalRequired && !company
              ? '审批通过即留档，无需派车和收车。'
              : retro
                ? b.directApproval
                  ? '补申请由 HR 审批并核实。'
                  : '钉钉审批通过后由 HR 核实补申请。'
                : b.approvalRequired
                  ? b.directApproval
                    ? 'HR 审批并派车，线下交接钥匙。'
                    : '钉钉审批通过后由 HR 派车。'
                  : '由 HR 统一派车，领到钥匙后再确认取车。'
        }}
      </p>
    </div>
    <div class="actions">
      <button
        v-if="cloud"
        type="button"
        :disabled="state.busy || state.loading || state.refreshing"
        @click="refresh"
      >
        <Icon name="RefreshCw" />
        刷新
      </button>
      <button
        v-if="!b.approvalRequired || !active.some((t) => ['out', 'late'].includes(t.state))"
        @click="show('issue')"
      >
        <Icon name="Wrench" />
        上报异常
      </button>
    </div>
  </div>
  <section v-if="state.tab === 'mine'" class="panel">
    <div class="section">
      <h2>
        进行中
        <span class="badge">{{ active.length }}</span>
      </h2>
      <button class="primary" @click="navigate('apply')">
        <Icon name="Plus" />
        申请用车
      </button>
    </div>
    <div class="mine-grid">
      <TripCard v-for="t in active" :trip="t" :key="t.id" />
      <div v-if="!active.length" class="empty">暂无进行中的申请</div>
    </div>
    <TripHistory v-if="cloud" :key="b.user.id" :active="active" />
    <details v-else-if="closed.length" :open="!active.length">
      <summary class="past-list">已结束 · {{ closed.length }}</summary>
      <div class="mine-grid">
        <TripCard v-for="t in closed" :key="t.id" :trip="t" />
      </div>
    </details>
  </section>
  <div v-else class="employee-grid">
    <form id="request" class="panel request" @submit.prevent="apply">
      <div class="row date-caption">
        <h2>用车时间</h2>
        <small>可约至 {{ shortDate(b.policy.last) }}</small>
        <button class="text" type="button" @click="state.calendar = true">
          <Icon name="CalendarDays" />
          全部日期
        </button>
      </div>
      <div class="quick week" v-if="!b.approvalRequired">
        <button
          v-for="d in strip"
          :key="d.day"
          type="button"
          data-act="day"
          :data-id="d.i"
          :class="{ chosen: selected === d.day }"
          :aria-pressed="selected === d.day"
          :title="dayName(d.day)"
          @click="pick(d.day)"
        >
          <span>{{ d.name }}</span>
          <b>{{ Number(d.day.slice(8)) }}</b>
        </button>
      </div>
      <div v-if="b.approvalRequired" class="time-mode">
        <button type="button" :aria-pressed="!expanded" @click="nowOnly">现在出发</button>
        <button type="button" :aria-pressed="expanded" @click="expanded = true">预约 / 自选时间</button>
      </div>
      <div v-if="b.approvalRequired && !expanded" class="booking-brief">
        <span>
          现在
          <b>{{ time(draft.start) }}</b>
        </span>
        <Icon name="ArrowRight" />
        <span>
          {{ nextDay === draft.end.slice(0, 10) ? '次日' : '预计' }}还车
          <b>{{ time(draft.end) }}</b>
        </span>
      </div>
      <div v-else-if="!b.approvalRequired" class="trip-summary">
        <button
          type="button"
          class="depart-now"
          :aria-pressed="draft.immediate"
          @click="changeStart(b.now, true)"
        >
          <Icon name="Clock3" />
          现在出发
        </button>
        <span v-if="!problem">{{ caption }}</span>
      </div>
      <div class="datepair" v-if="expanded || !b.approvalRequired">
        <template v-for="[k, name] in fields" :key="k">
          <Icon v-if="k === 'end'" name="ArrowRight" />
          <fieldset>
            <legend>{{ k === 'end' && returned ? '实际归还' : name }}</legend>
            <input
              type="date"
              :aria-label="(k === 'end' && returned ? '实际归还' : name) + '日期'"
              :name="k + 'Day'"
              required
              :min="k === 'end' ? selected : b.approvalRequired ? undefined : b.policy.first"
              :max="b.policy.last"
              :value="draft[k].slice(0, 10)"
              @change="edit($event, k, true)"
            />
            <input
              type="time"
              :aria-label="(k === 'end' && returned ? '实际归还' : name) + '时间'"
              :name="k + 'Time'"
              required
              :value="time(draft[k])"
              @change="edit($event, k, false)"
            />
          </fieldset>
        </template>
      </div>
      <div v-if="problem" role="alert" class="warn">
        {{ problem }}
        <button
          type="button"
          v-if="draft.end <= draft.start && nextDay <= b.policy.last"
          @click="setEnd(nextDay + draft.end.slice(10))"
        >
          次日返回
        </button>
      </div>
      <div class="quick durations">
        <button
          v-for="h in [1, 2, 4, 8]"
          :key="h"
          data-act="duration"
          :data-id="h * 60"
          type="button"
          :class="{ chosen: draft.minutes === h * 60 }"
          :aria-pressed="draft.minutes === h * 60"
          @click="chooseDuration(draft, h * 60)"
        >
          {{ h }} 小时
        </button>
      </div>
      <p v-if="retro && !problem" class="retro-note" role="status">
        <b>补申请</b>
        {{
          !company
            ? '请填写实际出行时间，审批通过后留档。'
            : returned
              ? '请填写实际用车和归还时间，由 HR 核实后归档。'
              : '请核对实际出发和预计归还时间，由 HR 补派车辆。'
        }}
      </p>
      <small v-else-if="b.approvalRequired" class="time-note">
        {{
          expanded
            ? '出发时间早于当前时间会自动转为补申请。'
            : '如需补申请，请选“预约 / 自选时间”填写实际时间。'
        }}
      </small>
      <template v-if="b.approvalRequired">
        <div class="row field-head">
          <h2 id="purpose-label">用车方式</h2>
          <small v-if="company && b.policy.maxAdvance">
            提前占位 {{ b.policy.used || 0 }} / {{ b.policy.maxAdvance }} 段
          </small>
        </div>
        <div class="quick durations purpose-options" role="group" aria-labelledby="purpose-label">
          <button
            v-for="(title, key) in methods"
            :key="key"
            type="button"
            :aria-pressed="draft.method === key"
            :class="{ chosen: draft.method === key }"
            @click="draft.method = key"
          >
            {{ title }}
          </button>
        </div>
        <p v-if="noCar" role="status" class="warn">
          所选时段暂无全程可用的公司车。可更换时段、选择其他方式，或提交给 HR 协调。
          <button class="text" type="button" @click="state.calendar = true">查看空档</button>
        </p>
        <p v-if="reached" class="warn">已达提前占位上限，出发、取消或驳回后释放。</p>
      </template>
      <template v-if="needsPlate">
        <div class="row remark-head">
          <label for="private-plate">车牌号（必填）</label>
          <small>随申请提交钉钉审批</small>
        </div>
        <input
          id="private-plate"
          name="privatePlate"
          v-model="draft.privatePlate"
          placeholder="例如浙A12345"
          maxlength="24"
          required
          autocomplete="off"
          autocapitalize="characters"
        />
      </template>
      <div class="row" :class="b.approvalRequired ? 'remark-head' : 'field-head'">
        <label v-if="b.approvalRequired" for="why">
          {{ draft.method === 'other' ? '备注（必填）' : '备注（选填）' }}
        </label>
        <h2 v-else><label for="why">用车事由</label></h2>
        <small>{{ draft.purpose.length }} / {{ limit }}</small>
      </div>
      <textarea
        id="why"
        v-model="draft.purpose"
        name="purpose"
        :maxlength="limit"
        :required="!b.approvalRequired || draft.method === 'other'"
        :rows="b.approvalRequired ? 2 : 3"
        :placeholder="b.approvalRequired ? '可说明目的地或出行安排' : '例如，前往客户现场验收设备'"
      />
      <p v-if="formError" class="warn" role="alert">{{ formError }}</p>
      <p v-if="b.user.needsReviewer" class="warn" role="alert">
        尚未匹配审批人，请联系管理员核对钉钉直属主管及审批模板。
      </p>
      <button
        class="wide primary"
        :disabled="state.busy || !!problem || reached || b.user.needsReviewer"
      >
        {{
          state.busy
            ? '正在提交…'
            : retro
              ? b.directApproval
                ? '提交补申请'
                : '提交钉钉补申请'
              : b.approvalRequired && !b.directApproval
                ? '提交钉钉审批'
                : '提交申请'
        }}
        <Icon name="ArrowRight" />
      </button>
    </form>
    <details v-if="b.approvalRequired" class="panel plan">
      <summary class="past-list">查看车队排期 · {{ dayName(b.day) }}</summary>
      <Timeline personal />
    </details>
    <section v-else class="panel plan">
      <div class="section">
        <h2>车队排期</h2>
        <small>{{ dayName(b.day) }}</small>
      </div>
      <Timeline personal />
    </section>
    <section v-if="!b.approvalRequired || b.user.hr" class="panel trips">
      <div class="section">
        <h2>
          我的行程
          <span class="badge">{{ active.length }}</span>
        </h2>
        <button class="text more" @click="navigate('mine')">
          <Icon name="ChevronRight" />
          全部
        </button>
      </div>
      <TripCard v-for="t in active.slice(0, 2)" :key="t.id" :trip="t" />
      <div v-if="!active.length" class="empty">暂无进行中的行程</div>
    </section>
  </div>
  <ScheduleCalendar v-if="state.calendar && b.approvalRequired" personal @pick="chooseDay" />
  <Calendar v-else-if="state.calendar" personal @pick="chooseDay" />
</template>
<style scoped>
.retro-note {
  color: var(--ink);
  background: var(--tint);
  padding: 9px 11px;
  margin: 0 0 12px;
  border-radius: 8px;
  font-size: 13px;
}
.retro-note b {
  color: var(--blue);
  margin-right: 5px;
}
.request .purpose-options {
  grid-template-columns: 1.45fr 1fr 1fr;
  margin: 0;
}
.remark-head {
  margin: 12px 0 6px;
}
.time-mode {
  display: grid;
  grid-template-columns: 1fr 1.3fr;
  margin: 16px 0;
  padding: 3px;
  border-radius: 9px;
  background: var(--subtle);
  gap: 3px;
}
.time-mode button {
  background: transparent;
  border: 0;
  box-shadow: none;
  color: var(--muted);
  padding: 7px 3px;
  font-size: 13px;
}
.time-mode button[aria-pressed='true'] {
  color: var(--ink);
  background: white;
  box-shadow: 0 1px 4px #182c491c;
  font-weight: 600;
}
.booking-brief {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: var(--muted);
  font-size: 12px;
  gap: 6px;
}
.booking-brief b {
  display: block;
  color: var(--ink);
  font: 600 24px/1.4 var(--num);
}
.booking-brief span:last-child {
  text-align: right;
}
.time-note {
  display: block;
  margin: 12px 0 14px;
  line-height: 1.5;
}
.past-list {
  padding: 16px;
  cursor: pointer;
  font-weight: 600;
  font-size: 13px;
  color: var(--muted);
}
</style>
