<script setup lang="ts">
import { computed } from 'vue'
import { b, show, state } from './store'
import { tone, time, full } from './format'
const short = (t: string) => (t.slice(0, 10) === b.now.slice(0, 10) ? time(t) : full(t))
const list = computed(() =>
  b.cars.map((c) => {
    const trips = b.active.filter((t) => t.car === c.id)
    const ride = trips.find((t) => ['returning', 'late', 'out'].includes(t.state))
    const next = trips
      .filter((t) => t.state === 'booked' || t.state === 'blocked')
      .sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)[0]
    let note = next ? '下一单 ' + short(next.start) + ' · ' + next.person : '暂无后续安排'
    const loan = b.loans?.find((x) => x.car === c.id)
    if (loan && (!next || loan.start < next.start))
      note = loan.start <= b.now ? '预计 ' + short(loan.end) + ' 归还' : short(loan.start) + ' 线下借车'
    if (next?.state === 'blocked') note = next.person + ' · ' + next.label
    if (ride)
      note =
        ride.person +
        ' · ' +
        (ride.finished
          ? short(ride.finished) + ' 已交还'
          : (ride.state === 'late' ? '原定 ' : '预计 ') + short(ride.end) + ' 还车')
    if (c.alerts.length)
      note =
        c.alerts.join('、') +
        (ride
          ? ' · ' + ride.label
          : next?.state === 'blocked'
            ? ' · ' + next.label
            : next
              ? ' · 已有预约'
              : '')
    return { ...c, note, status: c.alerts.length ? '停用' : c.status }
  })
)
</script>
<template>
  <div
    v-if="list.length"
    class="panel fleet-line"
    :data-count="list.length"
    :style="{ '--cars': Math.min(5, list.length) }"
  >
    <div v-for="car in list" :key="car.id" class="fleet-item">
      <svg class="vehicle" viewBox="0 0 46 86" aria-hidden="true" fill="none">
        <g stroke-linejoin="round" stroke-linecap="round">
          <path d="M8 19v13m30-13v13M8 58v13m30-13v13" stroke="#354256" stroke-width="4" />
          <path
            d="M8 26 3 29v3l6-1m29-5 5 3v3l-6-1"
            fill="#e3e8f1"
            stroke="#919db0"
            stroke-width="1.3"
          />
          <path
            d="M8 15Q8 6 15 5Q23 3 31 5Q38 6 38 15V72Q38 80 32 81Q23 83 14 81Q8 80 8 72Z"
            fill="#f6f8fc"
            stroke="#8794aa"
            stroke-width="1.3"
          />
          <path
            d="M10 20 12 12Q23 8 34 12L36 20Q23 16 10 20ZM11 71Q23 76 35 71L34 77Q23 81 12 77Z"
            fill="#e4e9f1"
          />
          <path
            d="M10.5 25Q23 19 35.5 25L31 36Q23 33 15 36ZM15 58Q23 60 31 58L35 67Q23 71 11 67Z"
            fill="#35445a"
            stroke="#192a41"
          />
          <path d="M11 27 14 37v18l-3 9Zm24 0-3 10v18l3 9Z" fill="#485971" />
          <path
            d="M15 37v19m16-19v19M10 45h4m18 0h4M11 22l2-9m22 9-2-9"
            stroke="#c5cedc"
            stroke-width="1"
          />
          <path d="m11 12 1-3 5-1m18 4-1-3-5-1" stroke="#8ba2cb" stroke-width="1.7" />
          <path d="M11 75v2l5 1m19-3v2l-5 1" stroke="#ca6262" stroke-width="1.8" />
          <path d="M18 24 13 29m9-6-7 8m7 30-5 5" stroke="#fff" opacity=".22" stroke-width="2" />
        </g>
      </svg>
      <div class="details">
        <div class="row">
          <b>{{ car.plate }}</b>
          <span class="state" :class="tone(car.status)">
            <i class="dot" />
            {{ car.status }}
          </span>
        </div>
        <p :title="car.note">{{ car.note }}</p>
        <button
          v-if="b.user.hr && b.loans && state.tab === 'cars'"
          class="soft loan-entry"
          @click="show('loan', undefined, car.id)"
        >
          线下借车
        </button>
        <div v-if="b.approvalRequired && state.tab === 'cars'" class="actions">
          <button class="text" @click="show('vehicle', undefined, car.id)">记录</button>
          <button class="text" @click="show('maintenance', undefined, car.id)">保养</button>
          <button class="text" @click="show('retire', undefined, car.id)">删除</button>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="panel empty">请到车队管理新增车辆</div>
</template>
