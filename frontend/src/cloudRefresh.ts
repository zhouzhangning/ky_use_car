import { onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { reconnect } from './api'
import { b, refresh, state } from './store'

const idleAfter = 5 * 60 * 1000
function normalDelay() {
  // A driver may leave the page open while waiting for a decision or using the car.
  const waiting = b.mine.some(
    (t) =>
      ['approving', 'confirming', 'pending', 'blocked', 'returning'].includes(t.state) ||
      (t.requested && ['out', 'late', 'booked'].includes(t.state))
  )
  if (waiting) return 30000
  const driving = b.mine.some((t) => ['booked', 'out', 'late'].includes(t.state))
  if (!driving && state.idle) return 300000
  if (state.tab === 'desk') return 30000
  return driving ? 60000 : 120000
}
function nextDelay() {
  let delay = normalDelay()
  // A visible board should not keep showing a borrowed car after its return time.
  // Use the server's Beijing minute. Fall back to the normal interval on errors.
  if (!state.warning && !state.month && !state.calendar) {
    const base = Date.parse(b.now + 'Z') + (Date.now() % 60000)
    for (const x of b.plan || []) {
      if (x.kind !== 'loan' || x.end <= b.now) continue
      const boundary = x.start > b.now ? x.start : x.end
      const ms = Date.parse(boundary + 'Z') - base
      if (ms > 0) delay = Math.min(delay, ms + 1000)
    }
  }
  return delay
}

export function useCloudRefresh() {
  const visible = ref(!document.hidden)
  let idleTimer = 0
  function resetIdle() {
    state.idle = false
    window.clearTimeout(idleTimer)
    idleTimer = window.setTimeout(() => {
      state.idle = true
    }, idleAfter)
  }
  function activity() {
    if (document.hidden) return
    const wake = state.idle
    resetIdle()
    if (wake) void refresh()
  }
  function resume() {
    visible.value = !document.hidden
    if (!visible.value) {
      window.clearTimeout(idleTimer)
      return
    }
    resetIdle()
    void refresh()
  }
  // Starting a load cancels the old timeout. Schedule anew after success or failure,
  // including navigation and the immediate reload after a command.
  watchEffect((cleanup) => {
    if (
      !visible.value ||
      !state.ready ||
      state.busy ||
      state.loading ||
      state.refreshing ||
      reconnect.value
    )
      return
    const timer = window.setTimeout(refresh, nextDelay())
    cleanup(() => window.clearTimeout(timer))
  })
  const events = ['pointerdown', 'keydown', 'input', 'scroll']
  onMounted(() => {
    activity()
    for (const event of events)
      document.addEventListener(event, activity, { capture: true, passive: true })
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
  })
  onBeforeUnmount(() => {
    window.clearTimeout(idleTimer)
    for (const event of events) document.removeEventListener(event, activity, true)
    document.removeEventListener('visibilitychange', resume)
    window.removeEventListener('online', resume)
  })
}
