<script setup>
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { b, load } from './store'
import { dayShift, dayName, indexOfDay } from './format'
import images from './cars.json'
import { hour, clockText, rangeLabel, limits, status, pct, scheduleLast } from './avail'
import History from './History.vue'
const emit = defineEmits(['close'])
const hidden = defineModel('hidden', { type: Boolean, default: false })
const wall = ref(),
  history = ref(false),
  mode = ref('period'),
  time = ref('light')
const today = b.policy.first,
  maxDay = 1 + indexOfDay(scheduleLast.value, today),
  limited = b.policy.last < dayShift(today, 30)
const dates = Array.from({ length: Math.max(31, maxDay) }, (_, i) => dayShift(today, i))
const pos = ref(0),
  zoom = ref(-1),
  angle = ref(42),
  breadth = ref(innerWidth < 930 ? 7 : Math.min(31, 1 + indexOfDay(b.policy.last, today)))
const stale = ref(false)
let poll
onMounted(() => {
  poll = setInterval(async () => {
    if (history.value || document.hidden) return
    try {
      await load()
      stale.value = false
    } catch {
      stale.value = true
    }
  }, 60000)
})
onBeforeUnmount(() => clearInterval(poll))
function goHistory(v) {
  sheet.value = null
  at.value = null
  history.value = v
}
const size = ref(innerWidth),
  height = ref(innerHeight)
const palette = [
  ['#2e61e8', '#598bff', '#1a429f', '#e9f0ff', '#2152d9'],
  ['#008c79', '#19b9a3', '#00675a', '#e0f7f1', '#017867'],
  ['#7951d2', '#a27aed', '#50349e', '#f1ebff', '#6840bf'],
  ['#c36021', '#eb8c44', '#954512', '#fff2df', '#b35815'],
]
const color = (i) => {
  const p = palette[i % 4]
  return { '--hue': p[0], '--shine': p[1], '--deep': p[2], '--soft': p[3], '--textcar': p[4] }
}
const scope = computed(() => (time.value === 'light' ? [8, 18] : limits(time.value, [0, 24])))
const periods = [
  ['light', '日间 08–18'],
  ['all', '全天'],
  ['am', '上午'],
  ['pm', '下午'],
]
const overlap = (a, b) => a < scope.value[1] && b > scope.value[0]
const sheet = ref(null)
const dateShort = (d) =>
  dayName(d)
    .replace(/^\d+ 月 /, '')
    .replace(' 日', '')
const units = computed(() => scope.value[1] - scope.value[0])
const hourTicks = computed(() =>
  Array.from({ length: units.value + 1 }, (_, i) => i + scope.value[0]).filter(
    (v, i) =>
      i === 0 || v === scope.value[1] || i % (units.value === 24 ? 4 : units.value === 10 ? 2 : 1) === 0
  )
)
const y = (t) => ((t - scope.value[0]) / units.value) * 100 + '%'
const slotStyle = (t) => ({
  top: y(Math.max(scope.value[0], t[0])),
  height: ((Math.min(t[1], scope.value[1]) - Math.max(t[0], scope.value[0])) / units.value) * 100 + '%',
})
const events = computed(() =>
  dates.map((d, j) => {
    const s = status(d, ...scope.value)
    const rows = s.rows.map((c) => {
      const ts = c.times.filter((t) => overlap(t[0], t[1]))
      const outside = c.times.filter((t) => !ts.includes(t))
      const duration = c.visibleGaps.reduce((max, [a, b]) => Math.max(max, b - a), 0)
      return {
        ...c,
        d,
        j,
        ts,
        outside,
        duration,
        labels: !s.valid
          ? '未开放新申请'
          : c.visibleGaps.map((g) => rangeLabel(...g)).join('、') || '无空档',
      }
    })
    const wait = s.wait.filter((t) => overlap(t[1], t[2]))
    const own = s.noncar.filter((t) => overlap(t[1], t[2]) && t[4] === '自用车')
    const other = s.noncar.filter((t) => overlap(t[1], t[2]) && t[4] === '其它')
    const label = s.readOnly
      ? '有安排'
      : !rows.length
        ? '暂无车辆'
        : !s.valid
          ? '未开放'
          : s.elapsed
            ? '已过'
            : s.full
              ? d === today
                ? '余时满'
                : '全天满'
              : !s.any
                ? time.value === 'am'
                  ? '上午满'
                  : time.value === 'pm'
                    ? '下午满'
                    : '日间满'
                : rows.every((t) => !t.ts.length)
                  ? '全空'
                  : '有空'
    return {
      ...s,
      j,
      rows,
      wait,
      own,
      other,
      label,
      assigned: rows.reduce((sum, c) => sum + c.ts.filter((t) => !t[3]).length, 0),
    }
  })
)
const current = computed(() => events.value[pos.value])
const mobile = computed(() => size.value < 930)
const pane = computed(() => (mobile.value ? 'day' : mode.value))
const overview = computed(() => mobile.value || pane.value === 'period')
const span = computed(() =>
  overview.value
    ? breadth.value
    : pane.value === 'space'
      ? Math.max(
          1,
          Math.min(
            size.value >= 1320 ? 3 : 2,
            Math.floor((size.value * 0.9) / (60 + Math.max(1, b.cars.length) * 82))
          )
        )
      : pane.value === 'day'
        ? 1
        : size.value < 1080
          ? 4
          : 5
)
const lastIdx = computed(() => Math.max(maxDay, span.value))
const start = ref(0)
function align() {
  start.value = Math.max(0, Math.min(pos.value - Math.floor(span.value / 2), lastIdx.value - span.value))
}
align()
const list = computed(() => events.value.slice(start.value, start.value + span.value))
const shown = computed(() => current.value.rows.filter((t) => zoom.value === -1 || zoom.value === t.id))
const details = computed(() =>
  sheet.value ? events.value[sheet.value.j].rows.find((t) => t.id === sheet.value.id) : null
)
watch(
  () => b.cars,
  (cars) => {
    if (sheet.value && !cars.some((c) => c.id === sheet.value.id)) sheet.value = null
    if (zoom.value !== -1 && !cars.some((c) => c.id === zoom.value)) zoom.value = -1
  }
)
const at = ref(null)
function scan(e, j) {
  if (e.pointerType === 'touch' || sheet.value) return
  const r = e.currentTarget.getBoundingClientRect()
  const m = Math.max(
    0,
    Math.min(units.value * 4 - 1, Math.floor(((e.clientY - r.top) * units.value * 4) / r.height))
  )
  const h = scope.value[0] + m / 4
  if (at.value?.j !== j || at.value?.h !== h) at.value = { j, h }
}
const shownDay = computed(() => events.value[at.value?.j ?? pos.value])
const reading = computed(() => {
  if (!at.value) return null
  const h = at.value.h
  const rows = shownDay.value.rows.map((c) => {
    const now = c.ts.find((t) => t[0] <= h && t[1] > h)
    const free = c.allGaps.find(([a, b]) => a <= h && b > h)
    return {
      i: c.i,
      plate: c.plate,
      open: !!free,
      txt: now
        ? fullName(now) + ' 至 ' + clockText(now[1])
        : !shownDay.value.valid
          ? '未开放新申请'
          : free
            ? '空闲至 ' + clockText(free[1])
            : '已过时段',
    }
  })
  return {
    rows,
    clock: clockText(h),
    free: rows.filter((x) => x.open),
    past: shownDay.value.d === today && h < hour(b.now.slice(11)),
  }
})
watch([pos, time, pane, sheet, start, zoom], () => (at.value = null))
function fullName(t) {
  if (t[3]) return t[2] + (t[4] ? ' · 已结束' : '')
  if (hidden.value) return t[4] ? '已收车' : '已派车'
  return t[2] + (t[4] ? ' · 已收车' : '')
}
const safe = (v) => (hidden.value ? '已隐藏' : v)
const times = (t) => (t[0] === 0 && t[1] === 24 ? '全天' : rangeLabel(t[0], t[1]))
const tiny = (t) =>
  [t[0], t[1]].map((n) => (n % 1 === 0 ? String(n).padStart(2, '0') : clockText(n))).join('–')
const keyFor = (c, t) => [c.d, c.i, t[0]].join('/')
const chipText = (c, t) => [dateShort(c.d), c.plate, fullName(t), rangeLabel(t[0], t[1])].join(' ')
function tight(t, large = false) {
  const hours = Math.min(t[1], scope.value[1]) - Math.max(t[0], scope.value[0])
  const rows = large || zoom.value !== -1 ? 1 : 2
  const actual =
    (((Math.max(690, height.value) - 208) / rows - (large ? 145 : 92)) * hours) / units.value
  return actual < 33 || (time.value === 'all' && hours <= 4 && rows === 2) ? 2 : actual < 42 ? 1 : 0
}
function show(j, i, t = null) {
  const id = events.value[j]?.rows[i]?.id
  if (id == null) return
  pos.value = j
  sheet.value = { j, id, focus: t?.[0] }
}
function move(delta) {
  if (span.value === 1) {
    pos.value = Math.max(0, Math.min(pos.value + delta, maxDay - 1))
    align()
    return
  }
  const n = Math.max(
    0,
    Math.min(
      start.value + delta * (pane.value === 'period' ? 7 : span.value),
      lastIdx.value - span.value
    )
  )
  pos.value = Math.min(maxDay - 1, n + Math.max(0, Math.min(span.value - 1, pos.value - start.value)))
  start.value = n
}
function showDay(j) {
  select(j)
  switchTo('day')
}
function switchTo(v) {
  mode.value = v
  zoom.value = -1
  sheet.value = null
  align()
}
function toggle(i) {
  const id = current.value.rows[i]?.id
  if (id == null) return
  mode.value = 'tiles'
  zoom.value = zoom.value === id ? -1 : id
  sheet.value = null
  align()
}
function select(j) {
  pos.value = j
  if (span.value === 1) align()
}
function onSize() {
  size.value = innerWidth
  height.value = innerHeight
}
function esc(e) {
  if (e.key !== 'Escape') return
  if (sheet.value) sheet.value = null
  else if (zoom.value !== -1) zoom.value = -1
  else if (!document.fullscreenElement) emit('close')
}
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await wall.value.requestFullscreen()
  } catch {}
}
watch(span, align)
onMounted(() => {
  window.addEventListener('resize', onSize)
  window.addEventListener('keydown', esc)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onSize)
  window.removeEventListener('keydown', esc)
})
const title = computed(() => {
  const x = list.value[0].d,
    y = list.value.at(-1).d
  return span.value === 1
    ? dayName(current.value.d)
    : Number(x.slice(5, 7)) +
        ' 月 ' +
        Number(x.slice(-2)) +
        ' 日 – ' +
        (x.slice(0, 7) === y.slice(0, 7) ? '' : Number(y.slice(5, 7)) + ' 月 ') +
        Number(y.slice(-2)) +
        ' 日'
})
const weekday = (d) => '日一二三四五六'[new Date(d + 'T00:00:00Z').getUTCDay()]
const groupMonths = computed(() => {
  const m = []
  list.value.forEach((v) => {
    const label = v.d.slice(0, 4) + ' 年 ' + Number(v.d.slice(5, 7)) + ' 月'
    if (!m.length || m.at(-1).label !== label) m.push({ label, n: 0 })
    m.at(-1).n++
  })
  return m
})
function jump(j) {
  if (j < maxDay) {
    pos.value = j
    if (!mobile.value || j < start.value) align()
  }
}
const plateShort = (p) => p.split('·').at(-1)
const extras = computed(() => [
  ['待派车', shownDay.value.wait, 'wait'],
  ['自用车', shownDay.value.own, 'own'],
  ['其它', shownDay.value.other, 'other'],
])
const step = computed(() =>
  Math.round((angle.value / 100) * Math.min(33, height.value * 0.041, 132 / Math.max(1, b.cars.length)))
)
const host = ref(),
  layer = ref(),
  rendered = ref(false)
let scene, observer, timer
function redraw() {
  cancelAnimationFrame(timer)
  timer = requestAnimationFrame(async () => {
    if (!host.value || !layer.value || pane.value !== 'space') return
    try {
      if (!scene) {
        const { createVolume } = await import('./volume')
        if (!layer.value || !host.value) return
        scene ??= createVolume(layer.value)
      }
      scene.draw(host.value, angle.value)
      rendered.value = true
    } catch (e) {
      rendered.value = false
    }
  })
}
watch(
  [host, layer],
  () => {
    observer?.disconnect()
    scene?.dispose()
    scene = null
    rendered.value = false
    if (host.value) {
      observer = new ResizeObserver(redraw)
      observer.observe(host.value)
      redraw()
    }
  },
  { flush: 'post' }
)
watch([list, angle, hidden, time, pos, history], () => nextTick(redraw))
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(timer)
  scene?.dispose()
})
</script>
<template>
  <Teleport to="body">
    <div class="wall" ref="wall" role="dialog" aria-label="车辆排期大屏">
      <div class="barTop">
        <div class="headbar">
          <div class="brand">
            <span class="mark"><Icon name="CarFront" /></span>
            用车申请Plus
          </div>
          <div class="sections">
            <button :aria-pressed="!history" @click="goHistory(false)">预约排期</button>
            <button :aria-pressed="history" @click="goHistory(true)">历史用车</button>
          </div>
          <div class="account">
            <small>
              {{ history ? '截至昨日' : stale ? '刷新失败，请重试' : '更新于 ' + b.now.slice(11) }}
            </small>
            <button @click="hidden = !hidden" id="privacy">
              {{ hidden ? '显示姓名' : '隐藏姓名' }}
            </button>
            <button @click="fullscreen" class="max">
              <Icon name="ArrowUpRight" />
              全屏
            </button>
            <button @click="emit('close')" id="close">
              <Icon name="X" />
              退出大屏
            </button>
          </div>
        </div>
      </div>
      <History v-if="history" :anon="hidden" />
      <main
        v-show="!history"
        class="inside"
        :class="[pane, { expand: zoom !== -1 }]"
        :style="{ '--days': span, '--vehicles': current.rows.length, '--rise': step + 'px' }"
      >
        <div class="tools">
          <div class="paging">
            <button
              v-if="span < dates.length"
              aria-label="上一组"
              :disabled="start === 0"
              @click="move(-1)"
            >
              <Icon name="ChevronLeft" />
            </button>
            <h1>{{ title }}</h1>
            <button
              v-if="span < dates.length"
              aria-label="下一组"
              :disabled="start + span >= maxDay"
              @click="move(1)"
            >
              <Icon name="ChevronRight" />
            </button>
            <div class="choose spans" v-if="overview">
              <button
                v-for="n in [7, 15, 31]"
                :data-span="n"
                :aria-pressed="n === breadth"
                @click="breadth = n"
              >
                {{ n + ' 天' }}
              </button>
              <button v-if="mobile" @click="jump(0)">今天</button>
            </div>
            <button v-if="zoom !== -1 && !mobile" class="back" @click="zoom = -1">全部车辆</button>
            <span
              v-else-if="pane !== 'day' && pane !== 'period' && size >= 1400"
              class="sum"
              :class="{ warn: !shownDay.any && !at, reading: !!at }"
            >
              {{ Number(shownDay.d.slice(-2)) }} 日
              <b v-if="reading">
                {{ reading.clock }}　{{
                  !shownDay.valid
                    ? '未开放新申请'
                    : reading.past
                      ? '已过时段'
                      : '空闲 ' + reading.free.length + ' 辆'
                }}
              </b>
              <b v-else>{{ shownDay.label }}　已派 {{ shownDay.assigned }} 单</b>
            </span>
          </div>
          <div class="controls4">
            <div class="choose">
              <button
                v-for="[key, label] in periods"
                :data-time="key"
                :aria-pressed="time === key"
                @click="time = key"
              >
                {{ label }}
              </button>
            </div>
            <div v-if="size >= 930" class="choose view">
              <button
                v-for="[key, label] in [
                  ['period', '周期总览'],
                  ['tiles', '按车分屏'],
                  ['space', '三轴合看'],
                  ['day', '单日明细'],
                ]"
                :data-mode="key"
                :aria-pressed="pane === key"
                @click="switchTo(key)"
              >
                {{ label }}
              </button>
            </div>
          </div>
        </div>
        <template v-if="pane === 'period'">
          <section class="dategrid panel" :class="{ wide: span > 15 }">
            <div class="datesline moLine">
              <b>公司车 {{ current.rows.length }} 辆</b>
              <span v-for="x in groupMonths" :style="{ gridColumn: 'span ' + x.n }">
                {{ x.n > 2 ? x.label : x.label.slice(7) }}
              </span>
            </div>
            <div class="datesline dateLine">
              <small>{{ rangeLabel(...scope) }}</small>
              <button
                v-for="v in list"
                :data-day="v.d"
                :disabled="!v.valid && !v.readOnly"
                :class="{
                  weekend: '六日'.includes(weekday(v.d)),
                  picked: v.j === pos,
                  booked: v.valid && !v.elapsed && !v.any,
                  boundary: v.d.endsWith('-01'),
                }"
                @click="select(v.j)"
                :title="dayName(v.d) + ' · ' + v.label"
              >
                <b>{{ Number(v.d.slice(-2)) }}</b>
                <em>
                  {{
                    v.readOnly ? '排' : !v.valid ? '—' : v.elapsed ? '过' : !v.any ? '满' : weekday(v.d)
                  }}
                </em>
              </button>
            </div>
            <div class="datesline scheduleLine" v-for="(c, k) in current.rows" :style="color(c.i)">
              <button class="longCar" @click="toggle(c.i)" :aria-label="'查看' + c.plate + '的多日分屏'">
                <img :src="images[c.i % images.length]" alt="" />
                <b>{{ c.plate }}</b>
              </button>
              <button
                v-for="v in list"
                class="mini"
                :class="{
                  weekend: '六日'.includes(weekday(v.d)),
                  picked: v.j === pos,
                  boundary: v.d.endsWith('-01'),
                }"
                :data-mini="v.d + '/' + c.i"
                :disabled="!v.valid && !v.readOnly"
                @click="select(v.j)"
                :title="
                  dayName(v.d) +
                  ' ' +
                  c.plate +
                  ' · ' +
                  (v.valid || v.readOnly
                    ? v.rows[k].ts.map((t) => fullName(t) + ' ' + rangeLabel(t[0], t[1])).join('，') ||
                      (v.valid ? '空闲' : '未开放新申请')
                    : '未开放')
                "
              >
                <span v-if="v.valid || v.readOnly" class="channel">
                  <i v-for="t in v.rows[k].ts" :style="slotStyle(t)" :class="{ down: t[3] }">
                    <span
                      v-if="
                        span === 15 &&
                        Math.min(t[1], scope[1]) - Math.max(t[0], scope[0]) >= units * 0.26
                      "
                    >
                      {{ fullName(t) }}
                    </span>
                  </i>
                </span>
              </button>
            </div>
            <div class="moFoot">
              <span>每格从上至下为 {{ rangeLabel(...scope) }}</span>
              <span>
                <i />
                已派车
              </span>
              <span>
                <i class="down" />
                暂停
              </span>
              <span>
                <b>满</b>
                所选范围已满
              </span>
              <span v-if="limited">
                <i class="off" />
                未开放
              </span>
              <span>点日期查看下方明细</span>
            </div>
          </section>
          <section class="panel digest">
            <div class="digestTitle">
              <h2>{{ dayName(current.d) }}</h2>
              <b :class="{ red: current.valid && !current.any }">{{ current.label }}</b>
              <small>已派 {{ current.assigned }} 单</small>
              <button @click="switchTo('day')">
                单日明细
                <Icon name="ChevronRight" />
              </button>
            </div>
            <div class="digRows">
              <button
                v-for="c in current.rows"
                :data-on="c.plate"
                :style="color(c.i)"
                @click="show(pos, c.i)"
              >
                <strong>{{ c.plate }}</strong>
                <span v-for="t in c.ts">{{ fullName(t) }}　{{ rangeLabel(t[0], t[1]) }}</span>
                <span v-if="!c.ts.length">{{ current.valid ? '所选时段空闲' : '所选时段无安排' }}</span>
                <small>{{ c.duration ? '空档　' + c.labels : c.labels }}</small>
              </button>
            </div>
          </section>
        </template>
        <div class="stripJump panel" v-else>
          <span>日期</span>
          <button
            v-for="v in mobile ? list : events"
            :disabled="!v.valid && !v.readOnly"
            :class="{
              visible: !mobile && v.j >= start && v.j < start + span,
              active: v.j === pos,
              red: v.valid && !v.elapsed && !v.any,
            }"
            :aria-label="'定位 ' + v.d"
            :data-jump="v.d"
            @click="jump(v.j)"
          >
            {{ v.j === 0 || v.d.endsWith('-01') || size < 930 ? Number(v.d.slice(5, 7)) + '/' : ''
            }}{{ Number(v.d.slice(-2)) }}
            <small v-if="size < 930">{{ v.valid || v.readOnly ? v.label : '未开放' }}</small>
          </button>
        </div>
        <div
          class="carGrid"
          :style="shown.length > 4 ? { overflow: 'auto', gridAutoRows: '330px' } : {}"
          v-if="pane === 'tiles'"
        >
          <article v-for="car in shown" :style="color(car.i)" class="panel carBoard" :data-car="car.i">
            <div class="carHead">
              <button
                class="carId"
                @click="toggle(car.i)"
                :aria-label="(zoom === -1 ? '放大' : '还原') + car.plate"
              >
                <img :src="images[car.i % images.length]" alt="" />
                <b>{{ car.plate }}</b>
                <Icon :name="zoom === -1 ? 'ArrowUpRight' : 'X'" />
              </button>
              <button v-if="reading" class="gaps" @click="show(pos, car.i)">
                <span>{{ Number(shownDay.d.slice(-2)) }} 日 {{ reading.clock }}</span>
                <strong :class="{ free: reading.rows.find((t) => t.i === car.i).open }">
                  {{ reading.rows.find((t) => t.i === car.i).txt }}
                </strong>
              </button>
              <button v-else class="gaps" @click="show(pos, car.i)">
                <span>
                  {{ Number(current.d.slice(-2)) }} 日{{
                    !current.valid || car.labels === '无空档' ? '' : '空档'
                  }}
                </span>
                <strong :class="{ gold: car.down }">
                  {{ !car.duration && car.down ? '保养中' : car.labels }}
                </strong>
              </button>
            </div>
            <div class="colsHead">
              <small>时刻</small>
              <button
                v-for="v in list"
                :data-day="v.d"
                :class="{ on: v.j === shownDay.j }"
                @click="select(v.j)"
              >
                {{ dateShort(v.d) }}
                <i v-if="v.rows.find((c) => c.i === car.i).outside.length" title="另有时段外安排"></i>
              </button>
            </div>
            <div class="plot">
              <div class="axis">
                <span v-for="t in hourTicks" :style="{ top: y(t) }">{{ clockText(t) }}</span>
              </div>
              <div
                v-for="v in list"
                class="col"
                :class="{ active: shownDay.j === v.j }"
                @pointermove="scan($event, v.j)"
                @pointerleave="at = null"
                :data-slot="v.d"
              >
                <i v-for="n in hourTicks" :style="{ top: y(n) }" />
                <div
                  v-if="at?.j === v.j"
                  class="cursorLine"
                  :style="{ top: y(at.h) }"
                  :class="{ open: reading.rows.find((t) => t.i === car.i).open }"
                ></div>
                <template v-for="x in [v.rows.find((c) => c.i === car.i)]">
                  <button
                    class="emptyCell"
                    @click="show(v.j, x.i)"
                    :aria-label="dateShort(v.d) + ' ' + car.plate + ' 空档 ' + x.labels"
                  >
                    <span v-if="!x.ts.length">
                      {{ !v.valid ? '未开放' : x.outside.length ? '段内空闲' : '空闲' }}
                    </span>
                  </button>
                  <button
                    v-for="t in x.ts"
                    :data-object="keyFor(x, t)"
                    class="block3"
                    :class="{ service: t[3], brief: tight(t) === 1, tiny: tight(t) === 2 }"
                    :style="slotStyle(t)"
                    @click="show(v.j, x.i, t)"
                    :title="chipText(x, t)"
                    :aria-label="chipText(x, t)"
                  >
                    <span class="surface">
                      <b>
                        <Icon v-if="t[3]" name="Wrench" />
                        {{ fullName(t) }}
                      </b>
                      <small>{{ times(t) }}</small>
                      <small class="shortTime">{{ tiny(t) }}</small>
                    </span>
                  </button>
                </template>
              </div>
            </div>
          </article>
        </div>
        <div v-else-if="pane === 'space'" class="multi" :class="{ rendered }" ref="host">
          <canvas class="volume" ref="layer" aria-hidden="true"></canvas>
          <section class="panel cube" v-for="v in list" :class="{ today: v.j === shownDay.j }">
            <button class="dateHead" @click="select(v.j)" :data-day="v.d">
              <b>{{ dayName(v.d) }}</b>
              <span :class="{ no: !v.any }">{{ v.label }}</span>
              <small>已派 {{ v.assigned }} 单</small>
            </button>
            <div class="iso">
              <div class="zAxis">
                <small v-for="n in hourTicks" :style="{ top: y(n) }">{{ clockText(n) }}</small>
                <strong v-if="at?.j === v.j" class="clockMark" :style="{ top: y(at.h) }">
                  {{ reading.clock }}
                </strong>
              </div>
              <div v-for="(x, k) in v.rows" class="depthLane" :style="{ ...color(x.i), '--k': k }">
                <div
                  class="cubePlot"
                  :data-slot="v.d"
                  @pointermove="scan($event, v.j)"
                  @pointerleave="at = null"
                >
                  <i v-for="n in hourTicks" :style="{ top: y(n) }" />
                  <div
                    v-if="at?.j === v.j"
                    class="cursorLine"
                    :style="{ top: y(at.h) }"
                    :class="{ open: reading.rows.find((t) => t.i === x.i).open }"
                  ></div>
                  <button
                    class="emptyCell"
                    @click="show(v.j, x.i)"
                    :aria-label="dateShort(v.d) + ' ' + x.plate + ' 空档 ' + x.labels"
                  >
                    <span v-if="!x.ts.length">{{ v.valid ? '空闲' : '未开放' }}</span>
                  </button>
                  <button
                    v-for="t in x.ts"
                    class="block3 solid"
                    :class="{ service: t[3], brief: tight(t, true) === 1, tiny: tight(t, true) === 2 }"
                    :data-object="keyFor(x, t)"
                    :style="slotStyle(t)"
                    @click="show(v.j, x.i, t)"
                    :aria-label="chipText(x, t)"
                    :title="chipText(x, t)"
                  >
                    <span class="surface">
                      <b>
                        <Icon v-if="t[3]" name="Wrench" />
                        {{ fullName(t) }}
                      </b>
                      <small>{{ times(t) }}</small>
                      <small class="shortTime">{{ tiny(t) }}</small>
                    </span>
                  </button>
                </div>
                <button class="parking" :title="x.plate + ' · 查看该车多日排期'" @click="toggle(x.i)">
                  <span class="slab"></span>
                  <img :src="images[x.i % images.length]" alt="" />
                  <b>{{ x.plate }}</b>
                </button>
              </div>
            </div>
            <div class="minor">
              <strong v-if="at?.j === v.j" class="readout">
                {{ reading.clock }}　{{
                  !v.valid
                    ? '未开放新申请'
                    : reading.past
                      ? '已过时段'
                      : reading.free.length === 1
                        ? reading.free[0].plate + ' 空闲'
                        : '空闲 ' + reading.free.length + ' 辆'
                }}
              </strong>
              <template v-else>
                <span>{{ v.wait.length }} 待派</span>
                <span>{{ v.own.length }} 自用车</span>
              </template>
              <button @click="showDay(v.j)">
                单日明细
                <Icon name="ChevronRight" />
              </button>
            </div>
          </section>
        </div>
        <section v-else-if="pane === 'day'" class="panel detail">
          <div class="measure">
            <h2>{{ mobile ? dayName(current.d) : '公司车 ' + current.rows.length + ' 辆' }}</h2>
            <span>{{ rangeLabel(...scope) }}　{{ current.label }}</span>
          </div>
          <div class="barRow ruler">
            <b>车辆</b>
            <div>
              <small v-for="n in hourTicks" :style="{ left: y(n) }">
                {{ size < 640 ? String(n).padStart(2, '0') : clockText(n) }}
              </small>
            </div>
          </div>
          <div v-for="c in current.rows" class="barRow tripRow" :style="color(c.i)">
            <button class="dayCar" @click="show(pos, c.i)">
              <img :src="images[c.i % images.length]" alt="" />
              <b>{{ c.plate }}</b>
            </button>
            <div class="right">
              <div class="road">
                <i v-for="n in hourTicks" :style="{ left: y(n) }" />
                <button
                  class="segment"
                  v-for="t in c.ts"
                  :data-object="keyFor(c, t)"
                  :class="{ service: t[3] }"
                  :style="pct(t[0], t[1], scope)"
                  :aria-label="chipText(c, t)"
                  @click="show(pos, c.i, t)"
                >
                  <span>{{ fullName(t) }}</span>
                </button>
              </div>
              <p v-if="c.ts.length">
                {{ c.ts.map((t) => fullName(t) + ' ' + rangeLabel(t[0], t[1])).join('　') }}
              </p>
              <small>{{ current.valid ? '空档　' : '' }}{{ c.labels }}</small>
            </div>
          </div>
        </section>
        <div class="panel base">
          <button @click="switchTo('day')" class="baseDay">
            {{ dayName(shownDay.d) }}
            <Icon name="ChevronRight" />
          </button>
          <template v-for="[label, items, key] in extras">
            <div class="outside" v-if="key !== 'other' || items.length" :class="key">
              <b>{{ label }}</b>
              <span v-if="!items.length" class="none">暂无</span>
              <span v-for="t in items">
                {{ safe(t[3]) }}
                <small>{{ rangeLabel(t[1], t[2]) }}</small>
              </span>
            </div>
          </template>
          <label v-if="pane === 'space'" class="angle">
            视角
            <input v-model.number="angle" type="range" min="0" max="100" step="1" aria-label="视角" />
          </label>
        </div>
      </main>
      <div class="shade" v-if="details" @click.self="sheet = null">
        <section class="panel sheet" :style="color(details.i)" role="dialog" aria-label="当日车辆详情">
          <div class="sheetHead">
            <img :src="images[details.i % images.length]" alt="" />
            <h2>{{ details.plate }}</h2>
            <button aria-label="关闭详情" @click="sheet = null"><Icon name="X" /></button>
          </div>
          <h3>{{ dayName(details.d) }} · 全天排期</h3>
          <div
            class="slotRow"
            v-for="t in details.times"
            :class="{ chosen: sheet.focus === t[0], svc: t[3] }"
          >
            <i></i>
            <b>{{ fullName(t) }}</b>
            <span>{{ rangeLabel(t[0], t[1]) }}</span>
          </div>
          <small v-if="!details.times.length">当日暂无派车或保养记录</small>
          <p v-if="details.d > b.policy.last">仅查看已有安排，未开放新申请。</p>
          <template v-else>
            <h3>{{ details.d === today ? '当天剩余空档' : '当天可用空档' }}</h3>
            <p>{{ details.allGaps.map((g) => rangeLabel(...g)).join('　') || '全天无空档' }}</p>
          </template>
          <button v-if="size >= 930" class="primary" @click="switchTo('day')">查看当日全部车辆</button>
        </section>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.wall {
  position: fixed;
  inset: 0;
  z-index: 1000;
  overflow: auto;
  background: var(--bg);
  --space: clamp(10px, 1.55vh, 22px);
  font-variant-numeric: tabular-nums;
  display: flex;
  flex-direction: column;
  --hair: #dfe6f1;
  --sub: #64748e;
  --hint: #edf3ff;
  --rail: 59px;
  --carWidth: clamp(78px, 9.2vh, 118px);
}
.barTop {
  background: #fff;
  border-bottom: 1px solid var(--line);
}
.sections {
  display: flex;
  align-self: stretch;
  height: 100%;
  align-items: stretch;
  gap: 17px;
  margin-left: 8px;
}
.wall .sections button {
  border-radius: 0;
  border-bottom: 3px solid transparent;
  padding: 3px 5px 0;
  min-height: 100%;
  color: #51637c;
  font-size: 15px;
}
.wall .sections button[aria-pressed='true'] {
  border-color: #3058ea;
  color: #14223b;
  font-weight: 660;
}
@media (max-width: 810px) {
  .sections {
    gap: 9px;
    margin-left: 0;
  }
  .wall .sections button {
    font-size: 13px;
    padding-inline: 0;
  }
  .wall .brand {
    font-size: 0;
    gap: 0;
  }
  .wall .headbar {
    gap: 8px;
  }
  .wall .mark {
    width: 28px;
    height: 28px;
  }
  .wall .account #close .ic {
    display: none;
  }
}
@media (max-width: 375px) {
  .wall .mark {
    display: none;
  }
  .wall .headbar {
    gap: 2px;
  }
  .wall .account button {
    font-size: 11px;
    padding-inline: 2px;
  }
}
.wall .block3 {
  container: slot / size;
}
.surface .shortTime {
  display: none;
}
@container slot (height < 48px) {
  .wall .block3 .surface.surface {
    gap: 1px;
    flex-direction: column;
  }
  .wall .block3 .surface.surface b {
    font-size: 13px;
    line-height: 1.08;
  }
  .wall .block3 .surface.surface small {
    font-size: 11px;
    line-height: 1.08;
  }
}
@container slot (height < 30px) {
  .wall .block3 .surface.surface {
    gap: 4px;
    flex-direction: row;
  }
  .wall .block3 .surface.surface b {
    font-size: 11px;
    letter-spacing: 0;
  }
  .wall .block3 .surface.surface small {
    display: none;
  }
  .wall .block3 .surface.surface .shortTime {
    display: inline;
    font-size: 11px;
  }
}
@container slot (height < 30px) and (width < 86px) {
  .wall .block3 .surface.surface {
    gap: 2px;
  }
  .wall .block3 .surface.surface b,
  .wall .block3 .surface.surface small.shortTime {
    font-size: 10px;
  }
}
.sum {
  color: #52647e;
  font-size: clamp(13px, 0.92vw, 17px);
  display: flex;
  align-items: center;
  gap: 7px;
  border-left: 1px solid #ccd6e4;
  margin-left: 7px;
  padding-left: 18px;
  font-variant-numeric: tabular-nums;
}
.sum b {
  font-weight: 520;
}
.sum.warn {
  color: #bb3b26;
}
.sum.reading {
  color: #234fd6;
}
.wall .free,
.wall .readout {
  color: #007b65;
}
.cursorLine {
  pointer-events: none;
  position: absolute;
  inset-inline: 0;
  height: 1.5px;
  transform: translateY(-50%);
  z-index: 5;
  background: #17314c;
  box-shadow: 0 0 0 1px #ffffffc4;
}
.cursorLine:after {
  content: '';
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  height: 6px;
  width: 6px;
  border: 1px solid white;
  background: #17314c;
  border-radius: 50%;
}
.cursorLine.open,
.cursorLine.open:after {
  background: #00a574;
}
.cursorLine:not(.open) {
  background: linear-gradient(to right, #17314c 0 9%, transparent 9% 89%, #17314c 89% 100%);
  box-shadow: none;
  filter: drop-shadow(0 0 1px white);
  height: 2px;
}
.cubePlot .cursorLine:before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: var(--rise);
  background: #17314c;
}
.clockMark {
  position: absolute;
  z-index: 6;
  right: 2px;
  transform: translateY(-50%);
  color: #fff;
  background: #17314c;
  padding: 3px 5px;
  border-radius: 4px;
  pointer-events: none;
}
@media (max-width: 1120px) {
  .sum {
    display: none;
  }
}
.wall .carHead .gaps strong {
  font-family: var(--num);
  font-variant-numeric: tabular-nums;
}
.wall .surface small {
  font-size: clamp(12px, 0.88vw, 16px);
}
.wall .brief .surface small,
.wall .tiny .surface small {
  font-size: 11px;
}
@media (max-width: 1420px) {
  .wall .solid .surface small {
    font-size: 11px;
  }
}
@media (max-width: 1200px) {
  .wall .plot .surface small {
    font-size: 11px;
  }
  .wall .plot .tiny .surface small {
    font-size: 10px;
  }
}
.controls4 {
  display: flex;
  align-items: center;
  gap: 13px;
}
.multi {
  position: relative;
  isolation: isolate;
}
.volume {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1;
}
.multi .cube .depthLane {
  transform: none;
  top: calc(-1 * var(--k) * var(--rise));
}
.multi .depthLane .parking,
.multi .depthLane .solid {
  z-index: 2;
}
.multi .depthLane .solid {
  width: calc(90% - 10px);
  left: 5%;
}
.multi.rendered .solid:before,
.multi.rendered .solid:after {
  display: none;
}
.multi.rendered .solid .surface {
  background: linear-gradient(to bottom, #ffffff10, transparent 60%, #001a4512);
  border: 0;
  box-shadow: none;
}
.multi.rendered .solid.service .surface {
  background: repeating-linear-gradient(-48deg, #fff6e4de 0px 7px, #fff3de88 7px 10px);
  border: 1px solid #e5bf73;
}
.multi.rendered .parking .slab {
  background: linear-gradient(165deg, #ffffffbd, color-mix(in srgb, var(--soft) 89%, transparent));
  border: 0;
  box-shadow: none;
  inset: 4px 6% 37% 4%;
}
.multi .parking b {
  position: absolute;
  top: 72%;
  left: 0;
  right: 0;
  text-align: center;
}
.multi .parking img {
  max-width: calc(var(--deck) * 0.94);
  width: 78%;
  position: relative;
  top: 2px;
}
.multi .parking:hover b {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.multi .depthLane:hover .cubePlot {
  background: var(--soft);
}
.multi .parking .slab {
  filter: drop-shadow(0 4px 3px #223f6617);
}
.multi .cube .depthLane .solid:hover .surface {
  background-color: #ffffff1f;
}
.wall .plot .block3:before {
  transform: none;
  clip-path: polygon(0 100%, var(--depth) 0, 100% 0, calc(100% - var(--depth)) 100%);
  top: calc(0px - var(--lift));
  left: 1px;
  height: calc(1px + var(--lift));
  right: calc(0px - var(--depth));
  border-radius: 0;
}
.wall .plot .block3:after {
  transform: none;
  clip-path: polygon(0 var(--lift), 100% 0, 100% calc(100% - var(--lift)), 0 100%);
  right: calc(0px - var(--depth));
  width: calc(var(--depth) + 1.5px);
  top: calc(0px - var(--lift));
  bottom: 1px;
  border-radius: 0;
}
.wall .plot .block3.tiny {
  --depth: 3px;
  --lift: 2.5px;
}
@media (max-width: 929px) {
  .controls4 {
    width: 100%;
  }
}
.wall .headbar,
.inside {
  width: 95%;
  max-width: 2200px;
  margin: 0 auto;
}
.wall .headbar {
  height: clamp(50px, 6.7vh, 72px);
  gap: 22px;
}
.area {
  padding-left: 22px;
  border-left: 1px solid var(--line);
}
.inside {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: var(--space) 0;
  gap: var(--space);
}
.wall button {
  background: transparent;
  box-shadow: none;
  min-height: 0;
  border: none;
  border-radius: 6px;
  padding: 0;
  cursor: pointer;
  font-weight: 500;
  color: inherit;
  font-size: inherit;
}
.wall button:hover {
  color: var(--blue);
}
.wall .account button {
  font-size: 13px;
  padding: 5px;
}
.wall button:disabled {
  opacity: 0.35;
  cursor: default;
}
.wall button:focus-visible {
  outline: 2px solid #2d57e5;
  outline-offset: 1px;
}
.tools,
.paging,
.filters,
.choose,
.carId,
.gap,
.carHead,
.base,
.dateHead,
.minor,
.measure,
.sheetHead,
.slotRow {
  display: flex;
  align-items: center;
}
.tools,
.carHead,
.measure {
  justify-content: space-between;
}
.tools {
  gap: 14px;
  flex-wrap: wrap;
  margin: 2px 0;
}
.paging,
.filters {
  gap: 13px;
}
.paging h1 {
  font-size: clamp(19px, 1.45vw, 29px);
  line-height: 1.35;
  font-weight: 700;
  letter-spacing: -0.25px;
  white-space: nowrap;
}
.paging button,
.choose {
  background: #fff;
  border: 1px solid #d6deed;
}
.paging button {
  padding: 6px;
  width: 34px;
  height: 34px;
}
.paging .back {
  width: auto;
  color: var(--blue);
  padding: 0 10px;
}
.choose {
  padding: 3px;
  gap: 1px;
  border-radius: 8px;
}
.choose button {
  padding: 6px 14px;
  color: #42516b;
  font-size: clamp(13px, 0.92vw, 17px);
  line-height: 1.45;
}
.choose button:hover,
.choose button[aria-pressed='true'] {
  background: #eaf0ff;
  color: #2853dd;
}
.choose button[aria-pressed='true'] {
  font-weight: 600;
}
.view button[aria-pressed='true'] {
  background: var(--blue);
  color: #fff;
}
.carGrid,
.multi {
  flex: 1;
  display: grid;
  gap: var(--space);
  min-height: 0;
}
.carGrid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(2, minmax(253px, 1fr));
}
.expand .carGrid {
  grid-template-columns: 1fr;
  grid-template-rows: minmax(465px, 1fr);
}
.panel {
  border-color: #dce4ee;
  box-shadow: 0 1px 2px #12376b06;
}
.carBoard,
.cube,
.detail {
  display: flex;
  flex-direction: column;
  position: relative;
}
.carBoard {
  padding: 0 clamp(13px, 1.25vw, 26px) clamp(14px, 1.9vh, 26px) 8px;
}
.carHead {
  gap: 5px;
  height: clamp(54px, 6.9vh, 84px);
  padding-left: 6px;
}
.carHead .carId {
  gap: 8px;
  white-space: nowrap;
}
.carId img,
.parking img,
.dayCar img,
.sheetHead img {
  width: var(--carWidth);
  filter: drop-shadow(0 3px 1.5px #3544692b);
  pointer-events: none;
}
.carId b,
.sheetHead h2,
.dayCar b {
  font-size: clamp(16px, 1.15vw, 23px);
  font-weight: 670;
  color: var(--textcar);
  letter-spacing: 0.15px;
}
.carId .ic {
  color: #8796aa;
  width: 14px;
  height: 14px;
}
.carId:hover .ic {
  color: var(--hue);
}
.carHead .gaps {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: clamp(12px, 0.89vw, 17px);
  white-space: nowrap;
  min-width: 0;
  justify-content: flex-end;
}
.gaps span {
  color: var(--sub);
}
.gaps strong {
  font-family: var(--num);
  font-weight: 560;
  color: #273951;
}
.gaps .gold {
  color: #9c5e15;
}
.colsHead,
.plot {
  display: grid;
  grid-template-columns: var(--rail) repeat(var(--days), minmax(0, 1fr));
}
.colsHead {
  align-items: center;
  margin-bottom: 7px;
}
.colsHead small,
.axis,
.zAxis {
  font-size: clamp(11px, 0.78vw, 16px);
  font-family: var(--num);
  font-weight: 500;
  color: #70809b;
}
.colsHead small {
  text-align: right;
  margin-right: 13px;
}
.colsHead button {
  position: relative;
  background: #f4f7fb;
  color: #455875;
  font-size: clamp(12px, 0.9vw, 18px);
  font-weight: 560;
  margin: 0 2px;
  border-radius: 5px;
  padding: 4px;
  line-height: 1.45;
}
.colsHead button.on {
  color: var(--textcar);
  background: var(--soft);
  font-weight: 690;
}
.colsHead button:hover {
  box-shadow: 0 0 0 1px var(--shine) inset;
}
.colsHead button i {
  position: absolute;
  right: 6px;
  top: 5px;
  height: 5px;
  width: 5px;
  background: #ec9238;
  border-radius: 50%;
}
.plot {
  flex: 1;
  min-height: 140px;
  position: relative;
  padding-top: 3px;
}
.col,
.axis,
.zAxis,
.cubePlot {
  position: relative;
}
.axis span,
.zAxis small {
  position: absolute;
  right: 12px;
  transform: translateY(-50%);
  line-height: 1.2;
  font: inherit;
}
.col {
  border-left: 1px solid #ebeff5;
}
.col:last-child {
  border-right: 1px solid #ebeff5;
}
.col.active {
  background: color-mix(in srgb, var(--soft) 40%, white);
}
.col > i,
.cubePlot > i {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: #e5ebf3;
  pointer-events: none;
}
.col > i:first-child,
.col > i:last-of-type {
  background: #d6dfea;
}
.wall .emptyCell {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  font-size: 13px;
  color: #8493ac;
  z-index: 0;
}
.wall .emptyCell:hover {
  background: #3e71ee0b;
  color: var(--blue);
}
.wall .emptyCell span {
  padding: 0 7px;
  background: #ffffffd9;
  border-radius: 4px;
}
.wall .block3 {
  --depth: 5px;
  --lift: 4px;
  position: absolute;
  left: 7%;
  width: calc(86% - var(--depth));
  display: block;
  box-shadow: 1px 3px 5px #233f7626;
  line-height: 1.14;
  border-radius: 4px;
  color: white;
  isolation: isolate;
}
.block3:before,
.block3:after {
  content: '';
  position: absolute;
  display: block;
  z-index: -1;
  pointer-events: none;
}
.block3:before {
  left: 1.5px;
  right: 0;
  top: calc(0px - var(--lift) + 1px);
  height: calc(var(--lift) + 2px);
  background: linear-gradient(125deg, color-mix(in srgb, var(--shine) 76%, white), var(--shine));
  transform: skewX(-51deg);
  transform-origin: left bottom;
  border-radius: 3px 4px 0 0;
}
.block3:after {
  right: calc(1px - var(--depth));
  width: calc(var(--depth) + 3px);
  top: 0;
  bottom: 2px;
  transform: skewY(-39deg);
  transform-origin: left bottom;
  background: var(--deep);
  border-radius: 0 3px 3px 0;
}
.block3 .surface {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  border-radius: 4px;
  gap: 2px;
  box-shadow:
    inset 0 1px 0 #ffffff5c,
    inset 0 -1px 0 #172e6426;
  border: 1px solid #14296012;
  background: linear-gradient(
    150deg,
    color-mix(in srgb, var(--hue) 76%, var(--shine)),
    var(--hue) 67%,
    color-mix(in srgb, var(--hue) 93%, var(--deep))
  );
  color: #fff;
  overflow: hidden;
  white-space: nowrap;
}
.surface b {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: clamp(13px, 0.95vw, 18px);
  font-weight: 620;
  line-height: 1.2;
  letter-spacing: 0.3px;
}
.surface small {
  font-size: clamp(11px, 0.81vw, 16px);
  font-family: var(--num);
  line-height: 1.2;
  color: #fff;
}
.surface .ic {
  width: 15px;
  height: 15px;
}
.block3.brief .surface {
  gap: 0;
}
.brief .surface b {
  font-size: 12px;
}
.brief .surface small {
  font-size: 11px;
}
.block3.tiny .surface {
  flex-direction: row;
  gap: 5px;
}
.tiny .surface b,
.tiny .surface small {
  font-size: 11px;
  letter-spacing: 0;
}
.wall .service {
  --shine: #e8c486;
  --hue: #ebc782;
  --deep: #cb9750;
}
.wall .service .surface,
.wall .segment.service {
  background: repeating-linear-gradient(-48deg, #fff4dc 0px 7px, #f9e8c2 7px 10px);
  border: 1px solid #ebc987;
  box-shadow: inset 0 1px 1px white;
  color: #915415;
}
.service .surface small {
  color: #8e5414;
}
.wall .block3:hover,
.wall .block3:focus-visible {
  outline: 2px solid #162f58;
  outline-offset: 1px;
  z-index: 3;
  filter: brightness(1.06);
}
.expand .carHead {
  height: 72px;
}
.expand .surface b {
  font-size: 18px;
}
.expand .surface small {
  font-size: 15px;
}
.expand .carBoard {
  --rail: 82px;
  padding-right: 28px;
  padding-bottom: 26px;
}
.expand .carHead .gaps {
  font-size: 16px;
}
.base {
  gap: clamp(12px, 1.7vw, 38px);
  min-height: clamp(51px, 6.9vh, 85px);
  padding: 9px 1.4%;
  font-size: clamp(13px, 0.96vw, 18px);
  flex-wrap: wrap;
}
.base .baseDay {
  font-weight: 650;
  gap: 6px;
  display: flex;
  align-items: center;
}
.baseDay .ic {
  width: 14px;
}
.outside {
  display: flex;
  align-items: center;
  gap: clamp(9px, 1.1vw, 22px);
  padding-left: clamp(12px, 1.6vw, 36px);
  border-left: 1px solid var(--hair);
  flex-wrap: wrap;
}
.outside b {
  font-size: 0.94em;
  color: #4c5c75;
  padding: 2px 8px;
  border-radius: 5px;
  background: #eef2f7;
  font-weight: 580;
}
.outside.wait b {
  background: #fff3df;
  color: #995110;
}
.outside.own b {
  background: #e6f7f3;
  color: #007567;
}
.outside small,
.none {
  font-family: var(--num);
  font-size: 0.94em;
  margin-left: 4px;
  color: #53657e;
}
.angle {
  margin-left: auto;
  display: flex;
  gap: 8px;
  align-items: center;
  flex-direction: row;
  color: var(--sub);
  font-size: 13px;
}
.angle input {
  min-height: 0;
  width: 85px;
  padding: 0;
  accent-color: var(--blue);
}
.multi {
  grid-template-columns: repeat(var(--days), minmax(0, 1fr));
  min-height: 496px;
}
.cube {
  padding: 0;
  overflow: hidden;
}
.cube.today {
  border-color: #adc2fb;
}
.cube .dateHead {
  padding: 0 5%;
  gap: 13px;
  justify-content: flex-start;
  min-height: clamp(50px, 6.7vh, 74px);
  border-bottom: 1px solid var(--hair);
  border-radius: 0;
}
.dateHead b {
  font-size: clamp(15px, 1.11vw, 22px);
}
.cube.today .dateHead {
  background: #f2f6ff;
}
.cube.today .dateHead b {
  color: var(--blue);
}
.dateHead span {
  color: #117860;
  font-size: 13px;
  font-weight: 560;
}
.dateHead .no {
  color: #cf4035;
}
.dateHead small {
  margin-left: auto;
  font-size: clamp(13px, 0.87vw, 17px);
}
.iso {
  display: grid;
  grid-template-columns: 51px repeat(var(--vehicles), minmax(0, 1fr));
  flex: 1;
  margin: calc(23px + (var(--vehicles) - 1) * var(--rise)) 15px 3px 0;
  --deck: clamp(79px, 10.8vh, 132px);
}
.zAxis {
  margin-bottom: var(--deck);
}
.depthLane {
  display: flex;
  flex-direction: column;
  transform: translateY(calc(-1 * var(--k) * var(--rise)));
  position: relative;
}
.cubePlot {
  flex: 1;
  position: relative;
  background: linear-gradient(to right, #f6f8fc88, #f8faff40 60%, #f2f6fb);
  border: solid #dbe4f0;
  border-width: 0 1px 0 0;
}
.cubePlot > i {
  background: #cfdcec;
}
.cubePlot > i:before {
  content: '';
  position: absolute;
  width: 1px;
  height: var(--rise);
  top: 0;
  left: 0;
  background: #e0e6ef;
}
.cubePlot .block3 {
  --depth: 8px;
  --lift: 6.4px;
  width: calc(89% - var(--depth));
  left: 5%;
}
.solid .surface {
  gap: 6px;
}
.solid .surface b {
  font-size: clamp(14px, 1.03vw, 19px);
}
.solid .surface small {
  font-size: clamp(11px, 0.79vw, 16px);
}
.wall .parking {
  height: var(--deck);
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: center;
  border-radius: 0;
  padding-top: 4px;
  gap: 5px;
}
.parking img {
  width: 80%;
  max-width: calc(var(--deck) * 1.02);
  z-index: 1;
}
.parking b {
  z-index: 1;
  color: var(--textcar);
  font-size: clamp(12px, 0.89vw, 18px);
  font-family: var(--num);
  white-space: nowrap;
  letter-spacing: -0.12px;
}
.plate,
.slab {
  position: absolute;
}
.slab {
  inset: 3px 7% 37% 3%;
  background: linear-gradient(160deg, white, var(--soft));
  border: 1px solid color-mix(in srgb, var(--hue) 22%, white);
  transform: skewX(-14deg);
  box-shadow:
    0 4px var(--hue),
    1px 8px 5px #213d651b;
  border-radius: 5px;
}
.parking:hover .slab {
  filter: brightness(0.95);
}
.minor {
  padding: 10px 5%;
  color: var(--sub);
  font-size: clamp(13px, 0.89vw, 16px);
  gap: 18px;
  border-top: 1px solid var(--hair);
}
.minor button {
  margin-left: auto;
  color: var(--blue);
  gap: 4px;
}
.minor .ic {
  height: 14px;
  width: 14px;
}
.detail {
  flex: 1;
  padding: 0 2% 7px;
}
.measure {
  height: 58px;
}
.measure h2 {
  font-size: 18px;
}
.measure span {
  color: var(--sub);
  font-size: 14px;
}
.barRow {
  display: grid;
  grid-template-columns: clamp(148px, 14vw, 250px) 1fr;
  align-items: center;
  border-top: 1px solid var(--hair);
  flex: 1;
  padding: 12px 14px 12px 0;
  gap: 14px;
}
.ruler {
  flex: none;
  color: var(--sub);
  font-size: 14px;
}
.ruler div {
  position: relative;
}
.ruler small {
  position: absolute;
  transform: translate(-50%, -50%);
  font: 13px var(--num);
}
.wall .dayCar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  justify-content: flex-start;
}
.dayCar b {
  font-size: 15px;
}
.dayCar img {
  width: 36%;
}
.road {
  height: clamp(28px, 4.2vh, 48px);
  background: #f0f3f8;
  position: relative;
  border-radius: 5px;
}
.road i {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid var(--hair);
}
.road .segment {
  background: var(--hue);
  color: #fff;
  position: absolute;
  height: 100%;
  white-space: nowrap;
  overflow: hidden;
  font-size: 14px;
}
.right p {
  margin: 6px 0 2px;
  font-size: 14px;
}
.right small {
  font-size: 13px;
}
.shade {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: #13234146;
  z-index: 10;
  backdrop-filter: blur(2px);
}
.sheet {
  padding: 18px 21px;
  width: min(440px, calc(100vw - 30px));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sheetHead {
  gap: 12px;
  border-bottom: 1px solid var(--hair);
  padding-bottom: 10px;
}
.sheetHead button {
  margin-left: auto;
  padding: 8px;
}
.sheet h3 {
  font-size: 15px;
  margin: 4px 0 0;
}
.slotRow {
  gap: 12px;
  font-size: 14px;
  padding: 9px 12px;
  border-radius: 6px;
  background: #f4f6fa;
}
.slotRow i {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--hue);
}
.slotRow.svc i {
  background: #e5b459;
}
.slotRow span {
  margin-left: auto;
  font-family: var(--num);
}
.slotRow.chosen {
  background: var(--soft);
  color: var(--textcar);
}
.sheet p {
  color: #42516b;
  font-size: 14px;
}
.sheet .primary {
  margin-top: 10px;
  padding: 10px;
  background: var(--blue);
  color: #fff;
}
@media (max-width: 1260px) {
  .wall {
    --rail: 48px;
    --carWidth: 62px;
  }
  .wall .inside {
    width: 97%;
  }
  .carHead .gaps {
    gap: 4px;
    font-size: 11px;
  }
  .carId b {
    font-size: 14px;
  }
  .carId .ic {
    display: none;
  }
  .colsHead small,
  .axis span {
    margin: 0;
  }
  .axis span,
  .zAxis small {
    right: 8px;
  }
  .colsHead small {
    text-align: center;
  }
  .colsHead button {
    font-size: 12px;
  }
  .carHead {
    padding-left: 1px;
  }
  .plot .block3 {
    left: 4%;
    width: calc(92% - var(--depth));
  }
  .surface small {
    font-size: 11px;
  }
  .tiny .surface small {
    font-size: 10px;
  }
  .filters {
    gap: 8px;
  }
  .base {
    gap: 12px;
  }
  .choose button {
    padding: 5px 10px;
  }
  .outside {
    padding-left: 12px;
    gap: 9px;
  }
}
@media (max-height: 766px) and (min-width: 930px) {
  .wall .headbar {
    height: 46px;
  }
  .wall {
    --space: 9px;
  }
  .base {
    min-height: 46px;
  }
  .tools {
    margin: 0;
  }
  .carHead {
    height: 49px;
  }
  .colsHead button {
    padding-block: 2px;
  }
  .carGrid {
    grid-template-rows: repeat(2, minmax(238px, 1fr));
  }
  .carBoard {
    padding-bottom: 13px;
  }
  .inside.expand .carGrid {
    grid-template-rows: 1fr;
  }
  .outside {
    gap: 9px;
  }
}
@media (max-width: 929px) {
  .wall .headbar {
    display: flex;
    height: 49px;
    gap: 10px;
  }
  .wall .area,
  .account small,
  .account .max {
    display: none;
  }
  .wall .account {
    gap: 8px;
  }
  .wall .account button {
    font-size: 12px;
    padding: 3px;
  }
  .inside,
  .wall .inside {
    width: 94%;
  }
  .tools {
    gap: 8px;
  }
  .paging {
    justify-content: space-between;
    width: 100%;
  }
  .filters,
  .choose {
    width: 100%;
  }
  .choose button {
    flex: auto;
  }
  .base {
    align-items: flex-start;
    flex-direction: column;
    padding: 14px;
    gap: 10px;
  }
  .outside {
    border: 0;
    padding: 0;
    font-size: 12px;
  }
  .outside small {
    font-size: 12px;
    margin: 0;
  }
  .barRow {
    grid-template-columns: 87px 1fr;
    gap: 8px;
    padding: 11px 10px;
  }
  .barRow .right p,
  .barRow .right small {
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .ruler small {
    font-size: 10px;
  }
  .dayCar img {
    width: 65px;
  }
  .dayCar b {
    font-size: 12px;
  }
  .measure h2 {
    font-size: 16px;
  }
  .measure {
    height: 46px;
    padding: 0 10px;
  }
  .measure span {
    font-size: 12px;
  }
  .wall .dayCar {
    gap: 1px;
  }
  .road .segment {
    font-size: 11px;
  }
  .road {
    height: 23px;
  }
  .barRow .right {
    min-width: 0;
  }
}
@media (max-width: 380px) {
  .barRow {
    grid-template-columns: 76px 1fr;
  }
  .dayCar b {
    font-size: 11px;
  }
  .choose button {
    padding: 5px 8px;
  }
}
.wall .paging .spans button {
  width: auto;
  height: auto;
  border: 0;
  padding: 6px 12px;
}
.wall .paging .spans button[aria-pressed='true'] {
  background: var(--hint);
}
.inside.period {
  --namecol: clamp(148px, 13.6vw, 270px);
}
.dategrid {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: auto;
  min-height: 350px;
}
.datesline {
  display: grid;
  grid-template-columns: var(--namecol) repeat(var(--days), minmax(0, 1fr));
  border-bottom: 1px solid #e6ebf3;
}
.moLine {
  background: #fbfcff;
}
.moLine span,
.moLine b {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #18335b;
  font-weight: 620;
  font-size: clamp(13px, 0.95vw, 18px);
  height: clamp(32px, 4vh, 53px);
  border-left: 1px solid var(--hair);
}
.moLine b {
  border: none;
}
.dateLine small {
  display: grid;
  place-items: center;
  color: #52637a;
  font-size: clamp(12px, 0.9vw, 16px);
}
.dategrid .dateLine button,
.dategrid .mini {
  position: relative;
  border-radius: 0;
  border-left: 1px solid #edf1f6;
  display: flex;
  flex-direction: column;
  gap: 1px;
  align-items: center;
  justify-content: center;
  padding: 4px 0;
}
.dateLine b {
  font-size: clamp(14px, 1.04vw, 20px);
  line-height: 1.3;
}
.dateLine em {
  font-style: normal;
  font-size: clamp(11px, 0.78vw, 15px);
  color: #72819a;
}
.wall .datesline button.weekend {
  background: #f6f8fc;
}
.wall .datesline button.weekend em {
  color: #627dbb;
}
.wall .datesline button.boundary {
  border-left: 2px solid #c6d2e8;
}
.wall .datesline button.booked,
.wall .datesline button.booked em {
  background: #fff2f0;
  color: #c53b2d;
  font-weight: 640;
}
.wall .datesline button.picked {
  background: #eef3ff;
  box-shadow:
    inset 1px 0 0 #88a8f8,
    inset -1px 0 0 #88a8f8;
}
.wall .dateLine button.picked,
.wall .dateLine button.picked em {
  color: #fff;
  background: #305bfa;
}
.wall .datesline button:disabled {
  background: #f0f2f5;
  opacity: 1;
  color: #a8b1c1;
}
.scheduleLine {
  flex: 1;
  min-height: 47px;
}
.scheduleLine .longCar {
  display: flex;
  gap: 5%;
  align-items: center;
  justify-content: center;
  font-size: clamp(13px, 0.99vw, 21px);
  color: var(--textcar);
}
.longCar img {
  width: min(32%, 7.8vh);
  filter: drop-shadow(0 2px 1px #233c611f);
}
.channel {
  position: absolute;
  inset: 9% 15%;
  background: linear-gradient(transparent 49%, #ecf0f5 49%, #ecf0f5 51%, transparent 51%);
}
.channel i {
  position: absolute;
  left: 0;
  right: 0;
  border-radius: 3px;
  background: linear-gradient(130deg, var(--shine), var(--hue));
  box-shadow: inset 0 -2px 0 #122f641c;
  color: #fff;
  font-style: normal;
  font-size: clamp(11px, 0.86vw, 16px);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  min-height: 2px;
  line-height: 1;
  overflow: hidden;
}
.wall .down {
  background: repeating-linear-gradient(-45deg, #fff4d9 0 4px, #f8dda5 4px 7px);
  border: 1px solid #e9b25c;
  color: #844906;
}
.wall .mini:hover:not(:disabled),
.wall .dateLine button:hover:not(:disabled) {
  outline: 2px solid #4878eb;
  outline-offset: -2px;
  z-index: 3;
}
.moFoot,
.moFoot span,
.digestTitle,
.stripJump {
  display: flex;
  align-items: center;
}
.moFoot {
  padding: 7px 17px;
  gap: 22px;
  color: var(--sub);
  font-size: clamp(12px, 0.85vw, 17px);
}
.moFoot span {
  gap: 6px;
}
.moFoot span:last-child,
.digestTitle button {
  margin-left: auto;
}
.moFoot i {
  height: 11px;
  width: 14px;
  border-radius: 2px;
  background: #4a75ec;
}
.moFoot b {
  font-weight: 620;
  color: #ca3524;
}
.moFoot i.off {
  background: #e9ebf1;
}
.digest {
  padding: 10px 0 13px;
}
.digestTitle {
  gap: 12px;
  margin-bottom: 8px;
  padding-inline: 1.6%;
}
.digestTitle h2 {
  font-size: clamp(16px, 1.13vw, 21px);
}
.digestTitle small {
  font-size: 14px;
}
.digestTitle b {
  font-size: 14px;
  color: #007663;
}
.digestTitle b.red {
  color: #c03c21;
}
.digestTitle button {
  color: #2159df;
  font-size: 14px;
}
.digRows {
  display: grid;
  grid-template-columns: repeat(var(--vehicles), minmax(0, 1fr));
}
.wall .digRows button {
  border-left: 1px solid var(--hair);
  display: flex;
  align-items: flex-start;
  flex-direction: column;
  padding: 0 6%;
  gap: 3px;
  justify-content: flex-start;
  font-size: clamp(13px, 0.94vw, 17px);
  line-height: 1.48;
  border-radius: 0;
}
.wall .digRows button:first-child {
  border: none;
}
.wall .digRows button:hover {
  background: var(--soft);
}
.digRows strong {
  color: var(--textcar);
  font-size: 1.07em;
}
.digRows small {
  margin-top: auto;
  color: #60718b;
  font-size: 0.93em;
}
.stripJump {
  padding: 4px 10px;
  font-size: clamp(12px, 0.9vw, 16px);
  gap: 2px;
  color: #61728b;
}
.stripJump span {
  margin-right: 14px;
}
.stripJump button {
  flex: 1;
  font: 550 1em var(--num);
  padding: 6px 0;
}
.stripJump button.visible {
  background: #e6eeff;
  color: #2d5dda;
}
.stripJump button.red {
  color: #c33524;
}
.stripJump button.active {
  color: #fff;
  background: var(--blue);
}
.wall .stripJump button:hover:not(:disabled) {
  background: #cbdcfd;
  color: #214cb4;
}
@media (max-width: 1360px) {
  .wall .tools .choose button {
    padding: 6px 9px;
    font-size: 13px;
  }
  .wall .paging .spans button {
    padding: 6px 9px;
  }
  .paging {
    gap: 7px;
  }
  .paging h1 {
    font-size: 18px;
  }
  .inside.period {
    --namecol: 157px;
  }
  .wall .digRows button {
    padding-inline: 4%;
  }
  .digest {
    padding-block: 9px;
  }
  .moFoot {
    padding-block: 6px;
  }
  .stripJump {
    padding: 3px 7px;
  }
  .stripJump button {
    padding: 5px 0;
  }
}
@media (min-width: 930px) and (max-width: 1120px) {
  .wall .tools .choose button,
  .wall .paging .spans button {
    padding: 5px 6px;
    font-size: 12px;
  }
  .wall .paging h1 {
    font-size: 16px;
  }
  .wall .tools {
    gap: 5px;
  }
  .wall .controls4 {
    gap: 6px;
  }
  .wall .paging > button {
    width: 26px;
    height: 29px;
  }
  .wall .paging button.back {
    width: auto;
  }
  .wall .spans {
    gap: 0;
  }
  .inside.period {
    --namecol: 131px;
  }
  .scheduleLine .longCar {
    gap: 3px;
    font-size: 12px;
  }
  .moFoot {
    gap: 12px;
  }
  .digRows small {
    font-size: 11px;
  }
  .stripJump span {
    display: none;
  }
  .wall .stripJump button {
    font-size: 11px;
  }
}
@media (max-height: 790px) {
  .wall .base {
    min-height: 44px;
    padding-block: 6px;
  }
  .inside {
    gap: 9px;
    padding-block: 9px;
  }
  .wall .dateLine button {
    padding-block: 2px;
  }
  .wall .carGrid {
    grid-template-rows: repeat(2, minmax(230px, 1fr));
  }
  .wall .carHead {
    height: 46px;
  }
  .wall .carBoard {
    padding-bottom: 12px;
  }
  .wall .expand .carGrid {
    grid-template-rows: 1fr;
  }
  .wall .digest {
    padding-block: 7px;
  }
  .wall .digRows button {
    line-height: 1.35;
  }
  .wall .digestTitle {
    margin-bottom: 5px;
  }
  .wall .dategrid {
    min-height: 318px;
  }
}

@media (max-width: 929px) {
  .wall .paging {
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .wall .paging h1 {
    flex: 1;
    text-align: center;
    font-size: 16px;
  }
  .wall .paging .spans {
    flex-basis: 100%;
  }
  .wall .paging .spans button {
    min-height: 34px;
    padding: 5px 0;
  }
  .wall .stripJump {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    flex: none;
    max-width: 100%;
    padding: 5px 3px;
    gap: 3px 1px;
  }
  .wall .stripJump > span {
    display: none;
  }
  .wall .stripJump button {
    min-width: 0;
    min-height: 44px;
    padding: 4px 0;
    flex-direction: column;
    line-height: 1.42;
    font-size: 13px;
    gap: 2px;
  }
  .wall .stripJump button small {
    font-size: 11px;
    color: inherit;
    white-space: nowrap;
  }
  .wall .stripJump button:disabled {
    background: #f1f4f9;
    color: #73839a;
    opacity: 1;
  }
  .wall .stripJump button:hover:not(:disabled) {
    color: var(--blue);
  }
  .wall .stripJump button.active:hover {
    color: #fff;
    background: var(--blue);
  }
  .wall .inside.day {
    min-width: 0;
  }
}
.stripJump {
  overflow: auto;
}
.stripJump button {
  min-width: 27px;
}
.digRows {
  overflow: auto;
}
.digRows button {
  min-width: 140px;
}
.scheduleLine {
  min-height: 48px;
}
.wall .dategrid button:disabled {
  opacity: 0.4;
  cursor: default;
}
@media (min-width: 930px) {
  .wall .multi {
    overflow: auto;
  }
  .multi .cube {
    min-width: 0;
  }
}
</style>
