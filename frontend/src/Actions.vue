<script setup lang="ts">
import { requestId } from './mobile'
import { computed, ref, reactive, onMounted, watch } from 'vue'
import { b, popup, submit } from './store'
import type { Trip, Entry, DialogType, Choice, CommandData } from './types'
import { api, download } from './api'
import { range, num, full, labelWindow, verbs, message, bump } from './format'
import { enabled, toggle } from './notifications'
import Modal from './Modal.vue'
const props = defineProps<{ dialog: { type: DialogType; trip?: Trip; id?: number } }>()
const { type, trip, id } = props.dialog
const row = ref(trip)
const events = ref<Entry[]>([]),
  choices = ref<Choice[]>([]),
  error = ref('')
const retro = type === 'assign' && trip?.retro
const elapsed = retro && trip.end <= b.now
const delayed = elapsed && retro === 'using'
const assigning = type === 'assign' || type === 'swap'
const form = reactive<CommandData>({})
const loan = type === 'reloan' || type === 'release' ? b.loans?.find((x) => x.id === id) : undefined
const releaseLabel = loan && loan.start > b.now ? '取消计划' : '提前释放'
if (type === 'loan' && id) Object.assign(form, { car: id, start: b.now })
if (loan) {
  Object.assign(form, { car: loan.car, id: loan.id, rev: loan.rev })
  if (type === 'reloan') Object.assign(form, { start: loan.start, end: loan.end, note: loan.note })
}
const selectedCar = computed(() => choices.value.find((c) => c.id === form.car))
const release =
  type === 'resolve' &&
  b.issues.find((i) => i.id === id && (i.verifyKeys || (i.plannedEnd && i.opened <= b.now)))
if (retro)
  watch(
    () => form.car,
    (next, previous) => {
      if (previous && next && previous !== next) delete form.handover
    },
    { flush: 'sync' }
  )
const reasons = ['cancel', 'deny', 'reject', 'resolve', 'decline']
const reason = ref('')
const extending = type === 'extend' || type === 'adjust'
const base = trip && trip.end > b.now ? trip.end : b.now
const checkKeys = b.approvalRequired && trip?.car && ['cancel', 'swap'].includes(type)
const reviewFeedback = checkKeys && trip?.feedback
const customEnd = ref(false)
function addMinutes(minutes: number) {
  customEnd.value = false
  form.end = bump(base, minutes)
}
if (extending) addMinutes(30)
const title: Record<DialogType, string> = {
  loan: '登记线下借车',
  reloan: '修改线下借车',
  release: releaseLabel,
  vehicle: '车辆状态记录',
  policy: '用车规则',
  retire: '删除车辆',
  restore: '恢复车辆',
  maintenance: '安排保养',
  archive: trip?.filingReview ? '核实留档' : '审批留档',
  void: '作废留档',
  remind: '提醒还车',
  feedback: '确认还车',
  advance: '推进演示时间',
  add: '新增车辆',
  issue: '上报异常',
  resolve: '处理异常',
  hold: '确认停用',
  assign: retro ? '核实补申请' : trip?.direct ? '审批并派车' : '分配车辆',
  swap: '改派车辆',
  cancel: trip?.car ? '取消用车' : '撤回申请',
  extend: '申请延期',
  adjust: '调整归还时间',
  grant: '同意延期',
  deny: '拒绝延期',
  decline: trip?.filingReview
    ? '退回留档'
    : trip?.retro
      ? '退回补申请'
      : b.approvalRequired && !trip?.direct
        ? '无法派车'
        : '驳回申请',
  move: '调整用车时间',
  return: '提交还车',
  receive: trip?.identityBlocked ? '异常收车' : '确认收车',
  accept: '验收并入库',
  reject: '退回更正',
  pickup: '确认取车',
  history: '办理记录',
  alerts: '还车提醒',
}
const actions: Partial<Record<DialogType, string>> = {
  loan: '确认占用',
  reloan: '保存修改',
  release: '确认' + releaseLabel,
  policy: '保存规则',
  retire: '确认删除',
  restore: '恢复车辆',
  maintenance: '保存保养计划',
  archive: trip?.filingReview ? '已核实，保留行程' : '同意并留档',
  void: '确认作废',
  remind: '发送提醒',
  feedback: '确认已交还',
  advance: '确认推进',
  add: '保存车辆',
  assign: trip?.direct ? '同意并派车' : '确认派车',
  cancel: '确认取消',
  grant: '同意延期',
  deny: '拒绝延期',
  extend: '提交延期',
  adjust: '确认调整',
  swap: '确认改派',
  receive: '确认收车',
  resolve: '确认处理',
  issue: b.user.hr || !b.approvalRequired ? '上报并停用' : '提交上报',
}
const confirm = computed(() => {
  if (type === 'grant' && (trip?.extensionConflict || (trip?.requested && trip.requested <= b.now)))
    return ''
  if (
    type === 'vehicle' ||
    type === 'history' ||
    type === 'alerts' ||
    (assigning && !choices.value.some((c) => !c.reason))
  )
    return ''
  if (retro) {
    if (elapsed && form.handover !== 'overdue') return '确认并归档'
    return selectedCar.value?.held ? '登记占用并保留停用' : '确认补派'
  }
  return actions[type] || '确认'
})
if (trip) Object.assign(form, { id: trip.id, rev: trip.rev })
// Only a dialog opened with the current handover feedback can confirm it was mistaken.
if (reviewFeedback) form.ackFeedback = 1
if (type === 'move' && trip) Object.assign(form, { start: trip.start, end: trip.end })
if (['resolve', 'hold'].includes(type) && id) form.id = id
const vehicle = [...b.cars, ...(b.retired || [])].find((c) => c.id === id)
if (id && ['maintenance', 'retire', 'restore'].includes(type)) form.car = id
if (type === 'maintenance') form.start = 'now'
if (type === 'feedback') form.charge = ''
if (type === 'policy' && b.approvalRequired) form.maxAdvance = b.policy.maxAdvance ?? 3
if (type === 'policy')
  Object.assign(form, { horizon: b.policy.horizon, lead: b.policy.lead, rev: b.policy.rev })
if (type === 'advance') form.minutes = 60
if (type === 'issue') {
  const mine = b.mine.find((t) => ['out', 'late'].includes(t.state))
  Object.assign(form, {
    kind: b.approvalRequired ? '车辆故障' : b.kinds[0],
    car: trip?.car ?? mine?.car ?? '',
  })
}
const more = ref(false),
  fetching = ref(false)
async function vehicleHistory() {
  const before = events.value.at(-1)?.seq
  fetching.value = true
  try {
    const data = await api<{ events: Entry[]; more: boolean }>(
      'hr/vehicle?id=' + id + (before ? '&before=' + before : '')
    )
    events.value.push(...data.events)
    more.value = data.more
    error.value = ''
  } catch (e) {
    error.value = message(e)
  } finally {
    fetching.value = false
  }
}
let token = requestId()
watch([form, reason], () => (token = requestId()))
const loadingChoices = ref(false)
let choiceRequest = 0
async function loadChoices() {
  if (!trip) return
  const request = ++choiceRequest
  const overdue = delayed && form.handover === 'overdue'
  choices.value = []
  loadingChoices.value = true
  error.value = ''
  try {
    const data = await api<{ trip: Trip; cars: Choice[] }>(
      'hr/choices?id=' + trip.id + (overdue ? '&handover=overdue' : '')
    )
    if (request !== choiceRequest) return
    if (data.trip.rev !== trip.rev) throw new Error('其他人已更新该单，请关闭并刷新。')
    choices.value = data.cars
    const available = data.cars.filter((c) => !c.reason)
    if (!available.some((c) => c.id === form.car)) delete form.car
    if (!delayed && available.length === 1) form.car = available[0].id
  } catch (e) {
    if (request === choiceRequest) error.value = message(e)
  } finally {
    if (request === choiceRequest) loadingChoices.value = false
  }
}
if (delayed) watch(() => form.handover === 'overdue', loadChoices, { flush: 'sync' })
onMounted(async () => {
  try {
    if (type === 'grant' && (trip?.extensionConflict || (trip?.requested && trip.requested <= b.now)))
      return ''
    if (type === 'vehicle') await vehicleHistory()
    if (type === 'history') {
      const detail = await api<{ trip: Trip; events: Entry[] }>('hr/history?id=' + (trip?.id ?? id))
      row.value = detail.trip
      events.value = detail.events
    }
    if (assigning) await loadChoices()
  } catch (e) {
    error.value = message(e)
  }
})
async function save() {
  if (!confirm.value) return
  if (assigning && (!selectedCar.value || selectedCar.value.reason)) return
  error.value = ''
  try {
    await submit(
      type,
      { ...form, ...(reason.value && reason.value !== '其他' ? { note: reason.value } : {}) },
      token
    )
  } catch (e) {
    error.value = message(e)
  }
}
async function toggleNotify() {
  error.value = ''
  try {
    await toggle()
  } catch (e) {
    error.value = message(e)
  }
}
async function saveCalendar() {
  if (!trip) return
  try {
    await download('return.ics?id=' + trip.id, '还车提醒-' + num(trip.id) + '.ics')
  } catch (e) {
    error.value = message(e)
  }
}
</script>
<template>
  <Modal
    :title="type === 'history' && row ? num(row.id) + ' · ' + row.label : title[type]"
    :confirm="confirm"
    :error="error"
    @close="popup = undefined"
    @submit="save"
  >
    <div v-if="row" class="recap">
      <b>
        {{ row.person }}　{{
          row.plate || (row.method && row.method !== 'company' ? '无需派车' : '待分配')
        }}
      </b>
      <p>{{ range(row) }}</p>
      {{ row.purpose }}
    </div>
    <template v-if="type === 'policy'">
      <label>
        申请周期
        <select v-model="form.horizon" name="horizon">
          <option v-for="k in b.windows" :key="k" :value="k">{{ labelWindow(k) }}</option>
        </select>
      </label>
      <small>含今天滚动开放。1 个月从今天算至下月同日前一天，下月无同日则至月底。</small>
      <label>
        还车提醒
        <select v-model="form.lead" name="lead">
          <option v-for="lead in b.leads" :key="lead" :value="lead">提前 {{ lead }} 分钟</option>
        </select>
      </label>
      <small>申请人和 HR 均有站内提醒，收车后停止。</small>
      <template v-if="b.approvalRequired">
        <label>
          每人可提前占用的公司车时段数
          <input
            name="maxAdvance"
            type="number"
            min="0"
            max="99"
            required
            v-model.number="form.maxAdvance"
          />
        </label>
        <small>0 表示不限。申请后占位，出发或取消、驳回后释放。立即用车和补申请不占位。</small>
      </template>
      <div class="rule-note">调整周期不取消已有申请。新申请和改期按新规则办理。</div>
    </template>
    <template v-else-if="type === 'vehicle'">
      <b>{{ vehicle?.plate }}</b>
      <div v-for="e in events" :key="e.seq" class="line">
        <small>{{ e.happened.replace('T', ' ') }}　{{ e.actor }}</small>
        <p>{{ verbs[e.action] }} · {{ e.detail }}</p>
      </div>
      <p v-if="!events.length && !fetching && !error">暂无车辆状态变更</p>
      <button type="button" v-if="more" class="text" @click="vehicleHistory" :disabled="fetching">
        查看更早记录
      </button>
    </template>
    <template v-else-if="type === 'loan' || type === 'reloan'">
      <b>{{ b.cars.find((c) => c.id === form.car)?.plate }}</b>
      <label>
        借出时间
        <input type="datetime-local" name="start" v-model="form.start" required />
      </label>
      <small>已经借出的车，可以填实际借出时间。</small>
      <label>
        预计归还时间
        <input type="datetime-local" name="end" v-model="form.end" :min="b.now" required />
      </label>
      <label>
        借车人或备注（选填，仅管理人员可见）
        <textarea
          name="note"
          v-model.trim="form.note"
          rows="2"
          maxlength="200"
          placeholder="例如 张师傅，外出取件"
        />
      </label>
      <div class="rule-note">只占用车辆，不发起审批。到点自动释放，未还车请提前修改归还时间。</div>
    </template>
    <template v-else-if="type === 'release' && loan">
      <b>{{ b.cars.find((c) => c.id === form.car)?.plate }}</b>
      <p>{{ full(loan.start) }} 至 {{ full(loan.end) }}</p>
      <p>{{ loan.note }}</p>
      <p>
        {{
          loan.start > b.now
            ? '确认取消这段线下借车安排？'
            : '请确认车辆和钥匙均已收回。确认后立即结束本次占用。'
        }}
      </p>
    </template>
    <template v-else-if="['retire', 'restore', 'maintenance'].includes(type)">
      <b>{{ vehicle?.plate }}</b>
      <template v-if="type === 'maintenance'">
        <label class="keys-confirm">
          <input type="checkbox" v-model="form.start" true-value="now" false-value="" />
          立即开始
        </label>
        <label v-if="form.start !== 'now'">
          保养开始
          <input type="datetime-local" v-model="form.start" :min="b.now" required />
        </label>
        <label>
          预计结束
          <input type="datetime-local" v-model="form.end" :min="b.now" required />
        </label>
        <small>期间暂停派车。结束后由 HR 核实并恢复使用。</small>
      </template>
      <p v-else>
        {{
          type === 'retire'
            ? '将从可派车辆中移除。已有派车或未处理的车辆记录时不能删除。历史记录保留，可恢复。'
            : '该车将重新进入排期。'
        }}
      </p>
      <label>
        {{ type === 'maintenance' ? '保养内容' : '办理原因' }}
        <textarea v-model.trim="form.note" name="note" required maxlength="500" rows="3" />
      </label>
    </template>
    <template v-else-if="type === 'void'">
      <p class="warn">作废后释放申请人的时段，保留原审批记录。请先确认本次行程已取消或变更。</p>
      <label>
        作废原因
        <textarea v-model.trim="form.note" name="note" required maxlength="300" rows="3" />
      </label>
    </template>
    <template v-else-if="type === 'archive' && trip?.filingReview">
      <p class="warn">
        请先核实公司车实际交还时间。确认两次行程均真实且未同时用车后，方可保留本单。误报请退回。
      </p>
      <label>
        核实说明
        <textarea v-model.trim="form.note" name="note" required maxlength="300" rows="3" />
      </label>
    </template>
    <p v-else-if="type === 'archive'">通过后直接留档，无需派车、收车。</p>
    <p v-else-if="type === 'remind'">
      通过钉钉工作通知提醒 {{ trip?.person }} 按时交还车辆和钥匙。{{
        trip?.reminded ? '上次提醒 ' + full(trip.reminded) : ''
      }}
    </p>
    <template v-else-if="type === 'feedback'">
      <p>交还车辆和钥匙后可填写。HR 核实收车后结束用车。</p>
      <label>
        停放位置
        <input
          name="parking"
          v-model.trim="form.parking"
          maxlength="100"
          placeholder="例如 地库 B2 18 号位"
        />
      </label>
      <label>
        充电情况
        <select name="charge" v-model="form.charge">
          <option value="">未填写</option>
          <option v-for="x in ['已充满', '充电中', '未充电', '无需充电']" :key="x">{{ x }}</option>
        </select>
      </label>
      <label>
        补充说明
        <textarea name="note" v-model.trim="form.note" rows="2" maxlength="300" />
      </label>
    </template>
    <template v-else-if="type === 'advance'">
      <p>当前为 {{ b.now.replace('T', ' ') }}，本机所有演示身份同步。</p>
      <label>
        向后推进
        <select name="minutes" v-model="form.minutes">
          <option v-for="m in [1, 5, 10, 15, 30, 60, 120, 240, 1440]" :key="m" :value="m">
            {{ m === 1440 ? '1 天' : m >= 60 ? m / 60 + ' 小时' : m + ' 分钟' }}
          </option>
        </select>
      </label>
    </template>
    <template v-else-if="type === 'alerts'">
      <p>提前 {{ b.policy.lead }} 分钟提醒。到时仍未收车，系统会持续显示超时时长。</p>
      <section class="notice-settings">
        <b>站内提醒 · 已开启</b>
        <p v-if="b.workNotices">钉钉会通知派车、改派、取消、延期和还车提醒，超时 15 分钟再次提醒。</p>
        <p>仅浏览器提醒需要保持页面打开并联网。</p>
        <button type="button" class="text" @click="toggleNotify">
          <Icon name="Clock3" />
          {{ enabled ? '关闭浏览器通知' : '开启浏览器通知' }}
        </button>
      </section>
      <div v-if="row?.state === 'out'" class="ical">
        <button type="button" class="soft" @click="saveCalendar">
          <Icon name="CalendarDays" />
          下载日历提醒
        </button>
        <small>将文件导入日历即可由日历提醒。提前还车后请自行删除日历副本。</small>
      </div>
    </template>
    <template v-else-if="assigning">
      <template v-if="delayed">
        <p>
          预计归还时间已过，请核实交接情况和实际车辆。{{ trip?.direct ? '确认即同意本次补申请。' : '' }}
        </p>
        <label class="keys-confirm">
          <input type="radio" name="handover" required v-model="form.handover" value="returned" />
          已核实用车时段，车辆和钥匙均已按所填时间收回
        </label>
        <label class="keys-confirm">
          <input type="radio" name="handover" required v-model="form.handover" value="overdue" />
          已核实仍在用车，补派后继续提醒收车
        </label>
      </template>
      <p v-else-if="retro">请选择实际使用的车辆。{{ trip?.direct ? '确认即同意本次补申请。' : '' }}</p>
      <p class="warn" v-else-if="trip && trip.start <= b.now && trip.end <= bump(b.now, 15)">
        15 分钟内就要还车，请先确认是否仍需派车。
      </p>
      <label v-for="c in choices" :key="c.id" class="pick">
        <input
          type="radio"
          name="car"
          required
          v-model="form.car"
          :value="c.id"
          :disabled="!!c.reason"
        />
        <span>
          <b>{{ c.plate }}</b>
        </span>
        <span
          class="badge"
          :class="{
            green: !c.reason && !c.held && !c.holdSince,
            amber: !c.reason && (c.held || c.holdSince),
          }"
        >
          {{
            c.reason ||
            (c.held
              ? '仍停用'
              : c.holdSince
                ? '途中曾停用'
                : delayed && !form.handover
                  ? '按时归还可选'
                  : retro
                    ? '可选'
                    : '可派')
          }}
        </span>
      </label>
      <template v-if="retro && confirm">
        <p class="warn" v-if="selectedCar?.holdSince || selectedCar?.held">
          <template v-if="selectedCar.holdSince">
            该车在出发后于 {{ selectedCar.holdSince.replace('T', ' ') }} 停用，请核实实际车辆和用车时段。
          </template>
          <template v-if="selectedCar.held">车辆仍停用，本次登记不会解除停用，请勿继续使用。</template>
        </p>
        <label v-if="!delayed" class="keys-confirm">
          <input
            type="checkbox"
            name="handover"
            required
            v-model="form.handover"
            :true-value="elapsed ? 'returned' : 'using'"
            false-value=""
          />
          {{
            elapsed
              ? '已核实用车时段，车辆和钥匙均已按所填时间收回'
              : '已核实实际出发时间，车辆仍在使用中'
          }}
        </label>
      </template>
      <p v-if="loadingChoices">正在核对车辆排期…</p>
      <p v-else-if="choices.length && !confirm">
        {{
          delayed && form.handover === 'overdue'
            ? '暂不能补派。请根据上方原因核对后续用车、钥匙交接和车辆状态。'
            : retro
              ? '该时段没有符合条件的车辆，请核对历史记录。'
              : '暂无可派车辆，请核对收车情况和车队排期。'
        }}
      </p>
      <p v-else-if="!choices.length && !error">当前没有可选择的车辆。</p>
    </template>
    <template v-else-if="type === 'history' && row">
      <p v-if="!row.picked && row.slotStart && row.slotStart > row.start">
        最早可交接　{{ row.slotStart.replace('T', ' ') }}
      </p>
      <p v-if="row.picked">
        {{ row.retro ? '实际出发' : '历史取车' }}　{{ full(row.picked) }}
        <template v-if="row.finished">　交还　{{ full(row.finished) }}</template>
      </p>
      <p v-if="row.originalEnd && row.originalEnd !== row.end">原定归还　{{ full(row.originalEnd) }}</p>
      <p v-if="row.requested">待审批延期至 {{ full(row.requested) }}</p>
      <p v-if="row.checked">收车人　{{ row.validator || '—' }}　{{ full(row.checked) }}</p>
      <p v-if="row.delay">超时 {{ row.delay }} 分钟</p>
      <h3>办理记录</h3>
      <div class="event" v-for="entry in events" :key="entry.seq">
        <small>
          {{ row.retro ? entry.happened.replace('T', ' ') : full(entry.happened) }}　{{ entry.actor }}
        </small>
        <p>
          {{
            row.method && row.method !== 'company' && entry.action === 'decline'
              ? '退回用车申请'
              : row.retro && entry.action === 'assign'
                ? '核实补申请'
                : verbs[entry.action]
          }}　{{ entry.detail }}
        </p>
      </div>
      <small v-if="!events.length">演示初始行程，暂无办理记录</small>
    </template>
    <template v-else-if="extending">
      <p>当前应还 {{ full(trip?.end) }}。{{ base === b.now ? '已到期，按当前时间计算延期。' : '' }}</p>
      <div class="extend-options">
        <button
          type="button"
          v-for="m in [30, 60]"
          :key="m"
          :aria-pressed="!customEnd && form.end === bump(base, m)"
          @click="addMinutes(m)"
        >
          {{ m === 30 ? '延长 30 分钟' : '延长 1 小时' }}
        </button>
        <button type="button" :aria-pressed="customEnd" @click="customEnd = true">自定义</button>
      </div>
      <label v-if="customEnd">
        新归还时间
        <input
          name="end"
          type="datetime-local"
          v-model="form.end"
          :min="bump(base, 1)"
          :max="b.policy.last + 'T23:59'"
          required
        />
      </label>
      <p v-else>
        新归还时间　
        <b>{{ full(String(form.end)) }}</b>
      </p>
      <small v-if="type === 'extend'">
        同日、未超时、无冲突且累计不超过 1 小时可自动通过。等待 HR 处理期间仍按原时间还车。
      </small>
      <small v-else>如与其他预约冲突，请先协调改派。原审批记录会保留。</small>
    </template>
    <template v-else-if="type === 'grant'">
      <p>
        预计归还时间调整至
        <b>{{ full(trip?.requested) }}</b>
      </p>
      <p v-if="!confirm" class="warn">
        {{ trip?.extensionConflict || '申请的时间已过，请拒绝并联系申请人核实。' }}
      </p>
    </template>
    <template v-else-if="type === 'move'">
      <small>出发和返回须在 {{ b.policy.last }} 之前或当天。</small>
      <label>
        出发
        <input
          type="datetime-local"
          name="start"
          required
          v-model="form.start"
          :min="b.now"
          :max="b.policy.last + 'T23:59'"
        />
      </label>
      <label>
        预计返回
        <input
          type="datetime-local"
          name="end"
          required
          v-model="form.end"
          :min="form.start ? bump(String(form.start).slice(0, 16), 1) : b.now"
          :max="b.policy.last + 'T23:59'"
        />
      </label>
    </template>
    <label v-else-if="type === 'add'">
      车牌
      <input name="plate" required maxlength="24" v-model.trim="form.plate" />
    </label>
    <template v-else-if="type === 'issue'">
      <label>
        车辆
        <select v-model="form.car" :disabled="!!trip" required name="car">
          <option value="">选择车辆</option>
          <option v-for="c in b.cars" :key="c.id" :value="c.id">{{ c.plate }}</option>
        </select>
      </label>
      <label>
        类型
        <select name="kind" v-model="form.kind">
          <option
            v-for="kind in b.kinds.filter((k) => !b.approvalRequired || b.user.hr || k !== '维修保养')"
            :key="kind"
          >
            {{ kind }}
          </option>
        </select>
      </label>
      <label>
        情况说明
        <textarea name="detail" v-model="form.detail" required maxlength="500" rows="3" />
      </label>
      <p v-if="!b.approvalRequired || b.user.hr">上报后暂停派车和取车，已出车的车辆仍可归还。</p>
      <p v-else>本人在用车发生事故或故障将立即停用，其他上报由 HR 核实。</p>
    </template>
    <p v-else-if="type === 'hold'">确认此车需要停用？已分配的申请需核对并安排改派。</p>
    <template v-else-if="type === 'cancel' && checkKeys">
      <label>
        取消原因
        <select v-model="reason" name="reason" required>
          <option value="" disabled>请选择</option>
          <option v-for="v in ['员工主动取消', '员工未领车', '行程变更', '车辆原因', '其他']" :key="v">
            {{ v }}
          </option>
        </select>
      </label>
      <label v-if="reason === '其他'">
        其他原因
        <textarea v-model.trim="form.note" required maxlength="300" rows="2" />
      </label>
    </template>
    <label v-else-if="reasons.includes(type)">
      <small v-if="type === 'decline' && trip?.filingReview">
        退回后保留原审批记录，不计入实际用车。
      </small>
      <small v-else-if="type === 'decline' && b.approvalRequired && !trip?.direct">
        将结束本次申请并保留钉钉审批结果。如需继续等车，请直接关闭窗口。
      </small>
      {{ type === 'resolve' ? '处理结果' : '办理原因' }}
      <textarea name="note" v-model="form.note" maxlength="300" required rows="3" />
    </label>
    <p v-else-if="type === 'pickup'">
      请确认已领到钥匙。预计 {{ full(row?.end) }} 还车，提前 {{ b.policy.lead }} 分钟站内提醒。
    </p>
    <template v-else-if="type === 'receive'">
      <p>确认后本单结束，车辆异常或停用状态将保留。</p>
      <p v-if="trip?.requested" class="warn">本单尚有延期待处理，收车后申请自动结束。</p>
      <p v-if="trip?.identityBlocked" class="warn">申请人账号已停用或绑定已变更，请现场核实。</p>
      <p v-if="trip?.feedback">员工还车确认 · {{ trip.feedback }}</p>
      <label>
        {{ trip?.identityBlocked ? '收车原因（必填）' : '收车备注（选填）' }}
        <textarea
          name="note"
          maxlength="300"
          :required="!!trip?.identityBlocked"
          rows="3"
          v-model.trim="form.note"
          placeholder="例如 已充满电，车辆停在 B2"
        />
      </label>
    </template>
    <p v-else-if="type === 'return'">请在停车并交回钥匙后提交。HR 验收前，车辆仍保留给你。</p>
    <p v-else-if="type === 'accept'">
      <strong v-if="row?.note">
        {{ row.note }}
        <br />
      </strong>
      交还时间　{{ full(row?.finished) }}。请确认已收到车钥匙。未处理的异常会继续停用车辆。
    </p>
    <template v-if="checkKeys && trip?.verifyKeys">
      <p class="warn">
        {{ trip.plate }} {{ trip.held ? '已停用' : '有延期记录' }}，请先与用车人核实车辆和钥匙去向。
      </p>
      <label v-if="type === 'swap'">
        改派原因
        <textarea name="note" v-model.trim="form.note" required maxlength="300" rows="2" />
      </label>
    </template>
    <template v-if="release">
      <p v-if="release.verifyKeys" class="warn">
        还有在用补申请待核实。若
        {{ release.plate }} 仍在外，请先在「今日调度」登记原车。审批未通过前请保留停用。
      </p>
      <label class="keys-confirm">
        <input
          type="checkbox"
          name="keys"
          required
          v-model="form.keys"
          :true-value="1"
          :false-value="0"
        />
        已核实 {{ release.plate }} 和钥匙均已收回
      </label>
    </template>
    <p v-if="reviewFeedback" class="warn">员工已确认还车 · {{ reviewFeedback }}</p>
    <label v-if="checkKeys || type === 'receive'" class="keys-confirm">
      <input type="checkbox" name="keys" required v-model="form.keys" :true-value="1" :false-value="0" />
      {{
        type === 'receive'
          ? '我已收回车辆和钥匙'
          : reviewFeedback
            ? '已与用车人核实，反馈为误填，车辆和钥匙均未交出'
            : '已核实车辆和钥匙均未交出'
      }}
    </label>
    <p v-if="checkKeys" class="warn">已交车请办理收车，不能取消或改派。</p>
  </Modal>
</template>
<style scoped>
.extend-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 14px 0;
}
.extend-options button {
  flex: 1 0 auto;
  font-size: 13px;
  padding: 8px;
}
.extend-options button[aria-pressed='true'] {
  color: var(--blue);
  border-color: var(--blue);
  background: var(--subtle);
}

.keys-confirm {
  display: flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
}
.keys-confirm input {
  width: 18px;
  height: 18px;
  min-height: 0;
  padding: 0;
  accent-color: var(--blue);
}
</style>
