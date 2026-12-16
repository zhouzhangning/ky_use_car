<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue'
import { api, reconnect } from './api'
import { b } from './store'
import { message } from './format'
import type { Trip } from './types'
import TripCard from './TripCard.vue'

const props = defineProps<{ active: Trip[] }>()
const owner = b.user.id
const opened = ref(false)
const changed = ref(false)
const loading = ref(false)
const error = ref('')
const trips = ref<Trip[]>([])
let generation = 0

async function read() {
  const id = ++generation
  loading.value = true
  error.value = ''
  try {
    const data = await api<{ owner: string; trips: Trip[] }>('mine/history')
    if (id !== generation) return
    if (data.owner !== owner || b.user.id !== owner) {
      reconnect.value = true
      return
    }
    trips.value = data.trips
    changed.value = false
  } catch (e) {
    if (id === generation) error.value = message(e)
  } finally {
    if (id === generation) loading.value = false
  }
}
function toggle(event: Event) {
  opened.value = (event.currentTarget as HTMLDetailsElement).open
  if (opened.value) return read()
  generation++
  trips.value = []
  error.value = ''
  loading.value = false
}
watch(
  () => props.active.map((t) => t.id),
  (next, previous) => {
    // Ordinary polls do not reload history. An order can finish or return to review.
    const ended = previous.some((id) => !next.includes(id))
    if (ended) changed.value = true
    if (opened.value && (ended || next.some((id) => !previous.includes(id)))) read()
  }
)
onBeforeUnmount(() => {
  generation++
})
</script>
<template>
  <details class="trip-history" @toggle="toggle">
    <summary>
      已结束
      <span v-if="changed && !opened" class="badge">有新结果，点击查看</span>
      <small v-else>最近 50 笔</small>
    </summary>
    <template v-if="opened">
      <div class="section">
        <span role="status">
          {{
            loading
              ? '正在读取记录…'
              : error || (trips.length ? '共显示 ' + trips.length + ' 笔' : '暂无已结束的记录')
          }}
        </span>
        <button type="button" class="text" :disabled="loading" @click="read">
          {{ error ? '重试' : '刷新记录' }}
        </button>
      </div>
      <div class="mine-grid" v-if="!loading && !error && trips.length">
        <TripCard v-for="trip in trips" :key="trip.id" :trip="trip" />
      </div>
    </template>
  </details>
</template>
<style scoped>
.trip-history {
  border-top: 1px solid var(--line);
}
summary {
  padding: 16px 18px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
}
summary small,
summary span {
  margin-left: 8px;
}
.section {
  font-size: 13px;
  color: var(--muted);
}
</style>
