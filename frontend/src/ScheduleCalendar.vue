<script setup>
import { computed, ref, watch } from 'vue'
import { b, state, draft, focus } from './store'
import { dayShift, bump, dayName, time } from './format'
import { status, rangeLabel, hour, pct, clockText, cars, limits, verdict, scheduleLast } from './avail'
import Modal from './Modal.vue'
import { api } from './api'
const { first: today, last } = b.policy
const props = defineProps({ personal: Boolean })
const emit = defineEmits(['pick'])
const viewLast = props.personal ? last : scheduleLast.value
const day = ref(props.personal ? draft.value.start.slice(0, 10) : b.day > viewLast ? today : b.day)
const vehicle = ref(-1)
const key = ref(day.value.slice(0, 7))
const past = ref([]),
  loadError = ref('')
watch(
  key,
  async (k) => {
    past.value = []
    loadError.value = ''
    if (props.personal || k > today.slice(0, 7)) return
    try {
      const m = await api('hr/month?month=' + k)
      if (k === key.value) past.value = m.days
    } catch (e) {
      if (k === key.value) loadError.value = e.message
    }
  },
  { immediate: true }
)
const earlier = computed(() => dayShift(key.value + '-01', -1).slice(0, 7))
const later = computed(() => dayShift(key.value + '-01', 31).slice(0, 7))
const offset = computed(() => (new Date(key.value + '-01T00:00Z').getUTCDay() + 6) % 7)
const from = props.personal ? hour(time(draft.value.start)) : 9
const len = props.personal
  ? (Date.parse(draft.value.end + 'Z') - Date.parse(draft.value.start + 'Z')) / 36e5
  : 3
const left = ref('09:00'),
  right = ref('12:00')
const span = computed(() =>
  props.personal
    ? [from, from + len]
    : left.value && right.value
      ? [hour(left.value), hour(right.value)]
      : [0, 0]
)
const cross = from + len > 24 || len <= 0
const mode = ref('all')
const view = computed(() => limits(mode.value, span.value))
const grid = (d) => status(d, view.value[0], view.value[1], vehicle.value)
const days = computed(() =>
  Array.from({ length: Number(dayShift(later.value + '-01', -1).slice(-2)) }, (_, i) => {
    const d = dayShift(key.value + '-01', i)
    const res = grid(d)
    if (!props.personal && d < today) {
      const n = past.value[i]
      return {
        d,
        label: n ? (n.trips ? n.trips + ' 单' : n.loans ? '线下借车' : n.paused ? '停用' : '—') : '',
        level: 'elapsed',
      }
    }
    const label = vehicle.value !== -1 && res.full && d !== today ? '本车满' : verdict(mode.value, res)
    return {
      d,
      label: res.readOnly ? '有安排' : label,
      wait: res.wait.length,
      inactive: d > last && !res.readOnly,
      level: /满/.test(label) ? 'lack' : ['有空档', '余1'].includes(label) ? 'few' : '',
    }
  })
)
const info = computed(() => grid(day.value))
const exact = computed(() => status(day.value, span.value[0], span.value[1], vehicle.value))
const retro = computed(
  () =>
    props.personal &&
    (day.value < today || (day.value === today && from < hour(time(b.now)) && mode.value === 'exact'))
)
const choices = [
  ['all', '全天'],
  ['am', '上午'],
  ['pm', '下午'],
  ['exact', '申请时段'],
]
const gapLabel = (r) => r.visibleGaps.map((x) => rangeLabel(...x)).join('、') || '无空档'
const compact = computed(() =>
  mode.value === 'am' ? [8, 12] : mode.value === 'pm' ? [13, 18] : [0, 24]
)
const ticks = computed(() =>
  mode.value === 'am'
    ? [8, 9, 10, 11, 12]
    : mode.value === 'pm'
      ? [13, 14, 15, 16, 17, 18]
      : [0, 6, 12, 18, 24]
)
const headline = computed(() => {
  const x = info.value
  if (!x.rows.length) return '暂无车辆'
  if (x.elapsed) return '所选时段已过'
  if (x.full)
    return day.value === today
      ? '今天剩余时间已满'
      : vehicle.value !== -1
        ? '本车全天无空档'
        : '全天无可约时段'
  if (mode.value === 'all')
    return vehicle.value === -1
      ? '有空档 · ' + x.rows.filter((r) => r.allGaps.length).length + ' 辆'
      : '本车有空档'
  if (!x.any) return '所选时段已满'
  return x.n ? '可连续使用 ' + x.n + ' 辆' : '有空档，无法覆盖整段'
})
const suggest = computed(() => {
  if (cross || retro.value || (mode.value === 'all' && exact.value.n)) return null
  const [l, r] = view.value
  const list = info.value.rows.flatMap((x) =>
    x.visibleGaps
      .filter(([p, q]) => q - p >= len - 0.00001)
      .map(([p, q]) => [Math.max(p, Math.min(from, q - len)), x.i])
  )
  if (mode.value === 'exact' || mode.value === 'all') {
    if (exact.value.n) return null
    if (exact.value.next != null) return exact.value.next
  }
  list.sort((x, y) => Math.abs(x[0] - from) - Math.abs(y[0] - from))
  return list[0]?.[0] ?? null
})
const filterLabel = computed(() =>
  mode.value === 'all'
    ? vehicle.value === -1
      ? '有任意空档即显示“有空”'
      : '仅显示所选车辆的空档'
    : rangeLabel(...view.value) + ' · 余量按整段计算'
)
function close() {
  state.calendar = false
  state.month = false
}
function commit(a = from) {
  close()
  if (props.personal) {
    const t = draft.value
    const minutes = Math.max(1, Math.round(len * 60))
    t.immediate = false
    t.minutes = minutes > 1440 ? null : minutes
    t.start = day.value + 'T' + clockText(a)
    t.end = bump(t.start, minutes)
    emit('pick', day.value)
  } else focus(day.value)
}
</script>
<template>
  <Modal :title="personal ? '选择出发日期' : '排期月历'" @close="close">
    <div class="row rangeHead">
      <select v-model.number="vehicle" aria-label="按车看排期">
        <option :value="-1">全部车辆</option>
        <option v-for="c in cars()" :value="c.i">{{ c.plate }}</option>
      </select>
      <div class="quick durations tabs">
        <button
          v-for="[v, t] in choices"
          type="button"
          :disabled="v === 'exact' && cross"
          :class="{ chosen: mode === v }"
          @click="mode = v"
          :data-mode="v"
        >
          {{ v === 'exact' && !personal ? '指定时段' : t }}
        </button>
      </div>
    </div>
    <div class="row">
      <button type="button" class="plain" :disabled="key === '0001-01'" @click="key = earlier">
        <Icon name="ChevronLeft" />
        上月
      </button>
      <b>{{ key.slice(0, 4) }} 年 {{ Number(key.slice(-2)) }} 月</b>
      <button type="button" class="plain" :disabled="later > viewLast.slice(0, 7)" @click="key = later">
        下月
        <Icon name="ChevronRight" />
      </button>
    </div>
    <div class="date-grid adjust">
      <small v-for="x of '一二三四五六日'">{{ x }}</small>
      <span v-for="n in offset" />
      <button
        type="button"
        v-for="(x, i) in days"
        :class="[x.level, { chosen: day === x.d }]"
        :disabled="x.inactive"
        :data-date="x.d"
        :aria-pressed="day === x.d"
        :aria-label="x.d + ' ' + x.label"
        @click="day = x.d"
      >
        <b>{{ i + 1 }}</b>
        <i v-if="x.label">{{ x.label }}</i>
        <span v-if="!personal && x.wait" class="pending-mark" />
      </button>
    </div>
    <div class="row" v-if="!personal && mode === 'exact'">
      <small>指定时段</small>
      <input aria-label="开始时间" type="time" style="width: 116px" v-model="left" />
      至
      <input aria-label="结束时间" type="time" style="width: 116px" v-model="right" />
    </div>
    <small v-else class="cap">
      {{ filterLabel }}。{{ personal ? '过去可补申请。' : '橙点为待派。' }}
    </small>
    <p class="warn" v-if="mode === 'exact' && !(span[0] < span[1])">结束时间应晚于开始。</p>
    <template v-else-if="day.startsWith(key)">
      <div v-if="!personal && day < today" class="picker-head">
        {{ dayName(day) }} · {{ loadError || '历史日期显示全车队单量，可查看当日调度。' }}
      </div>
      <div v-else-if="retro" class="picker-head">{{ dayName(day) }} · 补申请，按实际用车时间填写。</div>
      <div v-else-if="info.readOnly" class="picker-head">
        {{ dayName(day) }} · 已有安排，仅供查看，未开放新申请。
      </div>
      <template v-else-if="info.valid">
        <div class="miniWrap">
          <div class="row hdr">
            <b>{{ dayName(day) }}</b>
            <span :class="info.any ? 'yes' : 'no'">{{ headline }}</span>
          </div>
          <div class="each linehead">
            <small>车辆</small>
            <div class="gauge">
              <small v-for="n in ticks" :style="{ left: pct(n, n, compact).left }">
                {{ String(n).padStart(2, '0') }}
              </small>
            </div>
          </div>
          <div class="each" v-for="r in info.rows" :key="r.plate">
            <button
              type="button"
              class="carName"
              :aria-label="'查看 ' + r.plate + ' 排期'"
              @click="vehicle = vehicle === r.i ? -1 : r.i"
            >
              {{ r.plate }}
            </button>
            <div class="gauge" :title="gapLabel(r)">
              <span
                v-for="x in r.times"
                :class="{ paused: x[3] }"
                :style="pct(x[0], x[1], compact)"
              ></span>
              <em
                v-if="!cross && span[1] > compact[0] && span[0] < compact[1]"
                :style="pct(...span, compact)"
              ></em>
            </div>
            <small v-if="vehicle !== -1 || !personal" class="times">
              空档　{{ gapLabel(r) }}
              <br />
              {{
                r.times
                  .map((x) => rangeLabel(x[0], x[1]) + ' ' + (x[3] ? x[2] : personal ? '已派' : x[2]))
                  .join('　')
              }}
            </small>
          </div>
          <div class="row key">
            <small>
              <i></i>
              已派
            </small>
            <small>
              <em></em>
              申请时段
            </small>
            <small>
              <i class="paused"></i>
              暂停
            </small>
            <small class="pending" v-if="info.wait.length">当日 {{ info.wait.length }} 待派</small>
          </div>
          <div class="result" v-if="!personal && info.wait.length">
            {{ info.wait.map((x) => x[3] + '　' + rangeLabel(x[1], x[2])).join(' · ') }}
          </div>
          <div v-if="personal" class="result row">
            <b>{{ rangeLabel(...span) }}</b>
            <small :class="!exact.n && !cross ? 'no' : ''">
              {{
                cross
                  ? exact.n
                    ? '跨日全程可用 ' + exact.n + ' 辆'
                    : '跨日无同车连续空档'
                  : exact.past
                    ? '已过出发时间，按补申请办理'
                    : exact.n
                      ? '全程可用 ' + exact.n + ' 辆'
                      : '原时段未找到连续空档'
              }}
            </small>
          </div>
        </div>
      </template>
      <div class="calendar-commit">
        <div class="row choose" v-if="personal && suggest != null && suggest !== from">
          <button type="button" @click="commit()">保留原时间</button>
          <button type="button" class="primary" @click="commit(suggest)">
            改约 {{ rangeLabel(suggest, suggest + len) }}
          </button>
        </div>
        <button v-else type="button" class="primary" @click="commit()">
          {{
            !personal
              ? '查看当日调度'
              : retro
                ? '填写补申请'
                : cross
                  ? '带回日期核对'
                  : exact.n
                    ? '使用原申请时段'
                    : '带回日期，调整时间'
          }}
        </button>
      </div>
    </template>
    <small v-else>请选择日期</small>
  </Modal>
</template>
<style scoped>
.elapsed:not(.chosen) {
  color: var(--muted);
}
.rangeHead {
  gap: 6px;
  flex-wrap: nowrap;
}
.rangeHead select {
  padding: 7px 3px;
  font-size: 12px;
  width: 111px;
  min-width: 0;
  flex: 1;
}
.rangeHead .tabs {
  gap: 3px;
  margin: 0;
  display: flex;
  width: auto;
}
.rangeHead .tabs button {
  margin: 0;
  padding: 5px 8px;
  min-height: 34px;
  font-size: 12px;
  flex: none;
  width: auto;
}
.gauge .paused,
.key i.paused {
  background: repeating-linear-gradient(-45deg, #ffece7 0 4px, #efa49c 4px 6px);
}
.gauge span.paused {
  height: 100%;
  border-radius: 2px;
}
@media (max-width: 410px) {
  .rangeHead .tabs button {
    padding-inline: 5px;
  }
  .rangeHead select {
    font-size: 11px;
  }
}
@media (max-width: 360px) {
  .rangeHead .tabs button {
    padding-inline: 3px;
    font-size: 11px;
  }
  .rangeHead .tabs {
    gap: 2px;
  }
  .rangeHead select {
    width: 78px;
  }
  .result.row {
    font-size: 11px;
  }
  .hdr span {
    font-size: 11px;
  }
}

.lookup select {
  flex: 1;
  max-width: 50%;
  font-size: 13px;
  padding: 7px 6px;
  min-width: 0;
}
.adjust button {
  position: relative;
}
.adjust button i {
  font-size: 11px;
}
.adjust .few:not(.chosen) i {
  color: var(--gold);
}
.adjust .lack:not(.chosen) i {
  color: var(--red);
  font-weight: 600;
}
.adjust .filled:not(.chosen) i {
  color: var(--muted);
}
.pending-mark {
  position: absolute;
  right: 4px;
  top: 4px;
  width: 5px;
  height: 5px;
  border-radius: 100%;
  background: #e79323;
}
.cap {
  font-size: 12px;
  line-height: 1.4;
}
.miniWrap {
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
.hdr {
  font-size: 14px;
  margin-bottom: 6px;
}
.hdr span {
  font-size: 13px;
}
.no {
  color: var(--red);
}
.yes {
  color: var(--blue);
}
.each {
  display: grid;
  grid-template-columns: 88px 1fr;
  gap: 4px;
  align-items: center;
  padding: 4px 8px 4px 0;
}
.each .carName {
  font: 600 12px/1.45 var(--num);
  padding: 0;
  min-height: 18px;
  box-shadow: none;
  justify-content: flex-start;
  border: 0;
  text-decoration: underline dotted #bdc5d2;
  text-underline-offset: 3px;
}
.gauge {
  position: relative;
  border-radius: 3px;
  background: #edf0f4;
  height: 12px;
}
.gauge span {
  position: absolute;
  top: 0;
  height: 100%;
  background: #6588ee;
  border-radius: 2px;
}
.gauge em,
.key em {
  position: absolute;
  top: -2px;
  height: 16px;
  border: 1px dashed #21375e;
  border-radius: 2px;
}
.linehead {
  padding-block: 2px 3px;
}
.linehead .gauge {
  background: transparent;
  height: 16px;
}
.linehead .gauge small {
  position: absolute;
  transform: translateX(-50%);
  font: 500 11px var(--num);
  overflow-wrap: normal;
  white-space: nowrap;
}
.linehead .gauge small:first-child {
  transform: none;
}
.linehead .gauge small:last-child {
  transform: translateX(-100%);
}
.key {
  justify-content: flex-start;
  gap: 12px;
  margin-top: 7px;
  flex-wrap: wrap;
}
.key small {
  display: flex;
  gap: 4px;
  align-items: center;
  font-size: 12px;
}
.key em,
.key i {
  display: inline-block;
  position: static;
  width: 12px;
  height: 10px;
  border-radius: 2px;
}
.key i {
  background: #6588ee;
}
.gauge.paused,
.key .paused {
  background: repeating-linear-gradient(-45deg, #fff5f4 0 5px, #f3bbb7 5px 6px);
  border: 1px solid #facdc8;
}
.pending {
  color: var(--gold);
  margin-left: auto;
}
.result {
  font-size: 13px;
  color: var(--text);
  padding-top: 9px;
}
.times {
  grid-column: 1/-1;
  font-size: 12px;
}
.choose button {
  padding-inline: 8px;
}
.choose .primary {
  flex: 1;
}
.calendar-commit {
  display: contents;
}
@media (max-width: 800px) {
  .calendar-commit {
    display: grid;
    position: sticky;
    bottom: 0;
    z-index: 3;
    background: white;
    padding-block: 8px max(8px, env(safe-area-inset-bottom));
    box-shadow: 0 -5px 8px -8px #10254c66;
  }
  .calendar-commit button {
    min-height: 41px;
  }
  :global(dialog:has(.adjust)) {
    scroll-padding-bottom: 70px;
  }
}
@media (max-width: 375px) {
  .each {
    grid-template-columns: 79px 1fr;
  }
  .key {
    gap: 7px;
  }
  .choose button {
    font-size: 12px;
    padding-inline: 6px;
  }
  .lookup select {
    font-size: 12px;
  }
}
@media (max-height: 785px) {
  .each {
    padding-block: 3px;
  }
  .miniWrap {
    padding-top: 7px;
  }
  .key {
    margin-top: 4px;
  }
  .adjust button {
    min-height: 41px;
  }
  .adjust {
    gap: 3px;
  }
  .cap {
    font-size: 11px;
  }
}
@media (max-height: 785px) {
  :global(dialog:has(.adjust) form) {
    gap: 8px;
    padding-block: 14px;
  }
}
@media (max-height: 700px) {
  :global(dialog:has(.adjust) form) {
    gap: 6px;
    padding-block: 10px;
  }
  .adjust button {
    min-height: 37px;
  }
  .adjust small {
    line-height: 18px;
  }
  .key {
    gap: 6px;
  }
  .cap {
    display: none;
  }
}
</style>
