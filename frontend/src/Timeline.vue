<script setup lang="ts">
import { computed } from 'vue'
import { b, show, draft } from './store'
import { time, tone } from './format'
const props = defineProps<{ personal?: boolean }>()
const rows = computed(() =>
  props.personal || !b.user.hr ? b.cars : [...b.cars, ...(b.historicalCars || [])]
)
const marker = computed(() => !props.personal && b.now.startsWith(b.day))
const selected = computed(
  () => props.personal && draft.value.start.startsWith(b.day) && draft.value.end > draft.value.start
)
const hour = (s: string) =>
  s.startsWith(b.day) ? Number(s.slice(11, 13)) + Number(s.slice(14, 16)) / 60 : 24
const stops = (car: number) =>
  (b.plan || [])
    .filter(
      (t) =>
        (t.kind === 'service' || t.kind === 'loan') &&
        t.car === car &&
        t.start.slice(0, 10) <= b.day &&
        t.end > b.day + 'T00:00'
    )
    .map((t) => ({ ...t, start: t.start.slice(0, 10) < b.day ? b.day + 'T00:00' : t.start }))
const hours = computed(() => {
  const times = rows.value.flatMap((c) =>
    [...c.slots, ...stops(c.id)].flatMap((x) => [hour(x.start), hour(x.end)])
  )
  if (marker.value) times.push(hour(b.now))
  if (selected.value) times.push(hour(draft.value.start), hour(draft.value.end))
  const start = Math.floor(Math.min(7, ...times)),
    n = Math.ceil(Math.max(21, ...times)) - start
  return { start, n, ticks: Array.from({ length: Math.floor(n / 2) + 1 }, (_, i) => start + 2 * i) }
})
const pct = (v: number) => (100 * (v - hours.value.start)) / hours.value.n
const left = (d: string) => pct(hour(d))
const distance = (v: number) => (marker.value ? Math.abs(pct(v) - left(b.now)) : 100)
const area = (a: string, end: string) => ({
  left: left(a) + '%',
  width: Math.max(0, left(end) - left(a)) + '%',
})
const dateTime = (s: string) => (s.startsWith(b.day) ? time(s) : '24:00')
</script>
<template>
  <div v-if="!rows.length" class="empty">尚未录入车辆</div>
  <div v-else class="chart-scroll">
    <div
      class="chart"
      :class="{ 'read-only': personal, 'long-day': hours.n > 17 }"
      :style="{ '--step': 100 / hours.n + '%' }"
    >
      <div class="lane axis">
        <small>{{ personal ? '车辆' : '车辆状态' }}</small>
        <div class="track">
          <small
            v-for="(t, i) in hours.ticks"
            :key="t"
            :class="{ odd: i % 2, near: distance(t) < 10, close: distance(t) < 20 }"
            :style="{ left: pct(t) + '%' }"
          >
            {{ String(t).padStart(2, '0') }}:00
          </small>
        </div>
      </div>
      <div v-for="c in rows" :key="c.id" class="lane">
        <div class="label">
          <b>{{ c.plate }}</b>
          <small v-if="personal" class="period">
            {{
              c.alerts.length
                ? '停用'
                : ['待验收', '逾期未还', '超时待收车', '等待交接', '待收车'].includes(c.status)
                  ? c.status + ' · 暂不可派'
                  : [...c.slots, ...stops(c.id)]
                      .map((x) => dateTime(x.start) + '–' + dateTime(x.end))
                      .join('、') || '暂无安排'
            }}
          </small>
          <small v-else-if="c.retired">已移出 · 历史记录</small>
          <small v-else-if="b.approvalRequired && b.day < b.policy.first">历史排期</small>
          <small v-else>
            <i class="dot" :class="tone(c.alerts.length ? '停用' : c.status)" />
            {{ c.alerts.length ? '停用' : c.status }}
          </small>
        </div>
        <div class="track">
          <div
            v-for="s in stops(c.id)"
            class="block busy"
            :style="[
              area(s.start, s.end),
              s.kind === 'loan'
                ? { background: '#dce9fb', color: '#1d4e87' }
                : { background: '#f5e4cd', color: '#83521d' },
            ]"
            :title="s.name + ' ' + dateTime(s.start) + '–' + dateTime(s.end)"
          >
            {{ s.name }}
          </div>
          <div v-if="c.alerts.length && !b.plan" class="stop">
            <template v-if="!c.slots.length">
              <Icon name="Wrench" />
              {{ personal ? '停用' : c.alerts.join('、') + ' · 暂停派车' }}
            </template>
          </div>
          <template v-for="(x, i) in c.slots" :key="i">
            <span
              v-if="personal"
              class="block"
              :class="x.id && b.mine.some((t) => t.id === x.id) ? 'owned' : 'busy'"
              :style="area(x.start, x.end)"
              :title="dateTime(x.start) + '–' + dateTime(x.end)"
            >
              <span>{{ dateTime(x.start) }}–{{ dateTime(x.end) }}</span>
            </span>
            <button
              v-else
              class="block"
              :class="[tone(x.state), { compact: left(x.end) - left(x.start) < 13 }]"
              :style="area(x.start, x.end)"
              :title="x.person + ' · ' + dateTime(x.start) + '–' + dateTime(x.end)"
              @click="show('history', undefined, x.id!)"
            >
              <b>{{ x.person }}</b>
              <span>{{ dateTime(x.start) }}–{{ dateTime(x.end) }}</span>
            </button>
          </template>
        </div>
      </div>
      <div v-if="marker" class="marker">
        <div :style="{ left: left(b.now) + '%' }">
          <small>{{ time(b.now) }}</small>
        </div>
      </div>
      <div v-if="selected" class="marker window"><div :style="area(draft.start, draft.end)" /></div>
    </div>
  </div>
  <div class="section foot">
    <div v-if="personal" class="legend">
      <span class="selection">申请时段</span>
      <span class="busy">已占用</span>
      <span class="owned">我的</span>
      <span class="disabled">停用</span>
    </div>
    <div v-else class="legend">
      <span class="ink">用车中</span>
      <span class="blue">{{ b.approvalRequired ? '已派车' : '待取车' }}</span>
      <span class="amber">{{ b.approvalRequired ? '待交接' : '待验收' }}</span>
      <span class="busy">已归还</span>
      <span class="disabled">停用</span>
    </div>
    <small v-if="personal">排期仅供参考</small>
    <slot />
  </div>
</template>
