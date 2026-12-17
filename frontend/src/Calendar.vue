<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { b, focus, state, draft } from './store'
import { dayShift, shortDate, message } from './format'
import { api } from './api'
import type { Month } from './types'
import Modal from './Modal.vue'
const props = defineProps<{ personal?: boolean }>()
const emit = defineEmits<{ pick: [date: string] }>()
const date = () => (props.personal ? draft.value.start.slice(0, 10) : b.day)
const allowPast = !!b.approvalRequired
const key = ref(
  (props.personal && ((!allowPast && date() < b.policy.first) || date() > b.policy.last)
    ? b.policy.first
    : date()
  ).slice(0, 7)
)
const prev = computed(() => dayShift(key.value + '-01', -1).slice(0, 7))
const next = computed(() => dayShift(key.value + '-01', 31).slice(0, 7))
const offset = computed(() => (new Date(key.value + '-01T00:00Z').getUTCDay() + 6) % 7)
const days = computed(() =>
  Array.from({ length: Number(dayShift(next.value + '-01', -1).slice(8)) }, (_, i) =>
    dayShift(key.value + '-01', i)
  )
)
const month = ref<Month>(),
  error = ref('')
function close() {
  state.calendar = false
  state.month = false
}
function select(d: string) {
  close()
  if (props.personal) emit('pick', d)
  else return focus(d)
}
watch(
  key,
  async (k) => {
    if (props.personal) return
    month.value = undefined
    error.value = ''
    try {
      const data = await api<Month>('hr/month?month=' + k)
      if (key.value === k) month.value = data
    } catch (e) {
      error.value = message(e)
    }
  },
  { immediate: true }
)
</script>
<template>
  <Modal :title="personal ? '选择出发日期' : '排期月历'" @close="close" :error="error">
    <div v-if="personal" class="picker-head">
      <template v-if="allowPast">
        选择过去日期可补申请，预约可选至 {{ shortDate(b.policy.last) }}。
      </template>
      <template v-else>
        申请周期 {{ b.policy.label }}　·　{{ shortDate(b.policy.first) }} 至
        {{ shortDate(b.policy.last) }}
      </template>
    </div>
    <div class="row">
      <button
        type="button"
        class="plain"
        :disabled="key === '0001-01' || (personal && !allowPast && prev < b.policy.first.slice(0, 7))"
        @click="key = prev"
      >
        <Icon name="ChevronLeft" />
        上月
      </button>
      <b>{{ key.slice(0, 4) }} 年 {{ Number(key.slice(5)) }} 月</b>
      <button
        type="button"
        class="plain"
        :disabled="personal && next > b.policy.last.slice(0, 7)"
        @click="key = next"
      >
        下月
        <Icon name="ChevronRight" />
      </button>
    </div>
    <div :class="personal ? 'date-grid' : 'calendar'">
      <small v-for="s in '一二三四五六日'" :key="s">{{ s }}</small>
      <span v-for="n in offset" :key="n" />
      <button
        v-for="(d, i) in days"
        :key="d"
        type="button"
        :data-act="personal ? 'pickDate' : 'calendarDay'"
        :data-id="d"
        :aria-label="d"
        :class="{ chosen: date() === d }"
        :disabled="personal && ((!allowPast && d < b.policy.first) || d > b.policy.last)"
        @click="select(d)"
      >
        <b>{{ i + 1 }}</b>
        <template v-if="personal">
          <i v-if="d === b.policy.first">今天</i>
          <i v-if="d === b.policy.last">截止</i>
        </template>
        <template v-else-if="month">
          <span>
            {{
              [month.days[i].trips && month.days[i].trips + ' 单', month.days[i].loans && '线下借车']
                .filter(Boolean)
                .join(' · ')
            }}
          </span>
          <small>{{ month.days[i].pending ? month.days[i].pending + ' 待派' : '' }}</small>
          <i v-if="month.days[i].paused" />
        </template>
      </button>
    </div>
    <small>
      {{
        personal
          ? allowPast
            ? '按北京时间判断，出发时间早于提交时间会自动转为补申请。'
            : '按北京时间每天滚动开放，出发和返回须在开放期内。'
          : '蓝色为已派行程，橙色为待派申请，红点表示有停用车辆。点日期查看排期。'
      }}
    </small>
  </Modal>
</template>
