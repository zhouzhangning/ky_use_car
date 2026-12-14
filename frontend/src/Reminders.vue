<script setup lang="ts">
import { watch } from 'vue'
import { b, show, load } from './store'
import { notify, dueText } from './notifications'
import { full } from './format'
import type { Alert } from './types'
watch(() => b.reminders, notify, { immediate: true })
async function review(r: Alert) {
  if (b.approvalRequired) {
    await load()
    const t = (b.user.hr ? b.active : b.mine).find(
      (x) => x.id === r.id && ['out', 'late'].includes(x.state)
    )
    if (t && (b.user.hr || !t.held)) show(b.user.hr ? 'receive' : t.requested ? 'alerts' : 'extend', t)
    return
  }
  if (!r.mine) {
    show('history', undefined, r.id)
    return
  }
  await load()
  const t = b.mine.find((t) => r.id === t.id && ['out', 'late'].includes(t.state))
  if (t) show('return', t)
}
</script>
<template>
  <div id="returnTips" role="status" aria-live="polite">
    <div
      v-for="r in b.reminders"
      :key="r.id"
      class="return-tip"
      :class="r.phase === 'soon' ? 'soon' : 'late'"
      :data-phase="r.phase"
    >
      <div>
        <Icon :name="r.phase === 'soon' ? 'Clock3' : 'CircleAlert'" />
        <strong>{{ dueText(r) }}</strong>
      </div>
      <span>
        {{ r.mine ? '我的用车' : r.person }}　{{ r.plate }}　应还 {{ full(r.end) }}
        <br v-if="r.held && !b.user.hr" />
        <strong v-if="r.held && !b.user.hr">车辆停用中，请勿驾驶，请联系 HR 安排收车。</strong>
      </span>
      <button v-if="!r.held || b.user.hr" @click="review(r)">
        {{
          b.approvalRequired
            ? b.user.hr
              ? '确认收车'
              : b.mine.some((t) => t.id === r.id && t.requested)
                ? '查看提醒'
                : '申请延期'
            : r.mine
              ? '办理还车'
              : '查看详情'
        }}
      </button>
    </div>
  </div>
</template>
