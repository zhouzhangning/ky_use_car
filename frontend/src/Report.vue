<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref, reactive, computed, watch } from 'vue'
import { b, show } from './store'
import { scheduleLast } from './avail'
import { num, range, tone } from './format'
import { api, download } from './api'
import type { Report } from './types'
const Screen = defineAsyncComponent(() => import('./Screen.vue'))
const screen = ref(false)
const hideNames = ref(false)
const queryError = ref('')
const current = b.now.slice(0, 7)
const monthEnd = new Date(Date.UTC(Number(current.slice(0, 4)), Number(current.slice(-2)), 0))
  .toISOString()
  .slice(0, 10)
const defaults = {
  from: b.approvalRequired ? current + '-01' : '',
  to: b.approvalRequired ? monthEnd : '',
  car: '',
  state: '',
  search: '',
}
const form = reactive({ ...defaults })
const saved = ref(''),
  data = ref<Report>()
let seq = 0
const query = computed(() => new URLSearchParams(form).toString())
async function filter(page = 1) {
  const request = ++seq,
    search = query.value
  queryError.value = ''
  try {
    const result = await api<Report>('hr/report?' + search + '&page=' + page)
    if (request !== seq) return
    data.value = result
    saved.value = search
  } catch (e) {
    if (request !== seq) return
    data.value = undefined
    queryError.value = e instanceof Error ? e.message : '筛选失败，请重试。'
  }
}
async function save(format: string) {
  if (saved.value !== query.value) {
    queryError.value = '请先应用筛选条件。'
    return
  }
  queryError.value = ''
  try {
    await download(
      'hr/export?' + saved.value + '&format=' + format + '&signature=' + data.value!.signature,
      '用车明细_' + b.now.slice(0, 10) + '.' + format
    )
  } catch (e) {
    queryError.value = e instanceof Error ? e.message : '导出失败，请重新筛选。'
  }
}
onMounted(() => filter())
watch(
  () => b.revision,
  () => {
    if (data.value && saved.value === query.value) filter(data.value.page)
  }
)
function reset() {
  Object.assign(form, defaults)
  return filter()
}
</script>
<template>
  <Screen
    v-if="screen"
    :key="b.policy.first + b.policy.last + scheduleLast"
    v-model:hidden="hideNames"
    @close="screen = false"
  />
  <div class="title">
    <div>
      <h1>统计与导出</h1>
      <p>
        按计划出发日筛选
        <span v-if="data?.asOf">· 统计至 {{ data.asOf.replace('T', ' ') }}</span>
      </p>
    </div>
    <div class="actions">
      <button v-if="b.approvalRequired" @click="screen = true">
        <Icon name="CalendarRange" />
        信息大屏
      </button>
      <button :disabled="!data" @click="save('csv')">
        <Icon name="Download" />
        CSV
      </button>
      <button :disabled="!data" class="primary" @click="save('xlsx')">
        <Icon name="FileSpreadsheet" />
        导出 Excel
      </button>
    </div>
  </div>
  <form id="filters" class="panel filters" @submit.prevent="filter()">
    <label>
      开始日期
      <input v-model="form.from" type="date" name="from" />
    </label>
    <label>
      截止日期
      <input v-model="form.to" type="date" name="to" />
    </label>
    <label>
      车辆
      <select v-model="form.car" name="car">
        <option value="">全部车辆</option>
        <option v-for="c in [...b.cars, ...(b.retired || [])]" :key="c.id" :value="String(c.id)">
          {{ c.plate }}
        </option>
      </select>
    </label>
    <label>
      状态
      <select v-model="form.state" name="state">
        <option value="">全部状态</option>
        <option v-for="(label, k) in b.labels" :key="k" :value="k">
          {{
            b.approvalRequired && k === 'pending'
              ? '待派车 / 审批 / 核实'
              : b.approvalRequired && k === 'done'
                ? '已归还 / 已留档'
                : b.approvalRequired && k === 'cancelled'
                  ? '已取消 / 已作废'
                  : label
          }}
        </option>
      </select>
    </label>
    <label>
      查询
      <input v-model="form.search" name="search" placeholder="申请人、备注、单号" />
    </label>
    <button class="primary">筛选</button>
    <button type="button" class="plain" @click="reset">重置</button>
  </form>
  <p v-if="queryError" class="warn" role="alert">{{ queryError }}</p>
  <template v-if="data">
    <div class="stats">
      <div
        v-for="(value, k) in {
          申请单: data.total,
          已归还: (data.counts.done || 0) - (data.archived || 0),
          [b.approvalRequired ? '收车超时' : '超时记录']: data.late,
          待派车: (data.counts.pending || 0) - (data.approvalOnly || 0),
        }"
        :key="k"
      >
        <span>{{ k }}</span>
        <strong>{{ value }}</strong>
      </div>
    </div>
    <section class="panel">
      <div class="section">
        <h2>车辆分布</h2>
        <small v-if="data.reservations != null">
          有效派车 {{ data.reservations }} 单 · 未领车取消 {{ data.unused }} 单
        </small>
        <small v-else>按申请单数</small>
      </div>
      <p v-if="b.approvalRequired">
        <small>
          另有 {{ data.archived || 0 }} 单无需派车，已审批留档。按 HR
          收车记录统计完成用车。超时按当前有效归还时间计算，补批延期后会重算。补报时间见办理记录，超时不代表员工违规。
        </small>
      </p>
      <div class="dist">
        <div v-for="c in data.summary" :key="c.vehicle">
          <div class="row">
            <b>{{ c.vehicle }}</b>
            <small>
              申请 {{ c.count }} 单 ·
              <template v-if="c.reservations != null">未领车取消 {{ c.unused }} 单 ·</template>
              已还 {{ c.completed }} 单
            </small>
          </div>
          <meter min="0" :max="data.total" :value="c.reservations ?? c.count" />
        </div>
        <p v-if="!data.total" class="empty">无匹配记录</p>
      </div>
    </section>
    <section class="panel ledger">
      <div class="section">
        <h2>申请明细</h2>
        <small>共 {{ data.total }} 单 · 导出包含所有匹配页</small>
      </div>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th
                v-for="h in [
                  '申请单',
                  '申请人',
                  '车牌',
                  '计划出发 → 返回',
                  b.approvalRequired ? '用车方式及备注' : '事由',
                  '状态',
                  '经办人',
                ]"
                :key="h"
              >
                {{ h }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in data.rows" :key="r.id">
              <td>
                <button class="text" @click="show('history', r)">{{ num(r.id) }}</button>
                <button
                  v-if="
                    b.approvalRequired &&
                    r.state === 'done' &&
                    (r.method === 'private' || r.method === 'other') &&
                    r.start > (data.asOf || b.now)
                  "
                  class="text"
                  @click="show('void', r)"
                >
                  作废
                </button>
              </td>
              <td>{{ r.person }}</td>
              <td>
                {{
                  r.plate ||
                  (r.method && r.method !== 'company'
                    ? '无需派车'
                    : r.state === 'pending'
                      ? '待分配'
                      : '—')
                }}
              </td>
              <td>{{ range(r) }}</td>
              <td class="reason">{{ r.purpose }}</td>
              <td>
                <span class="badge" :class="tone(r.state)">{{ r.label }}</span>
              </td>
              <td>{{ r.manager || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="section foot">
        <button class="plain" :disabled="data.page === 1" @click="filter(data.page - 1)">上页</button>
        <small>{{ data.page }} / {{ data.pages }}</small>
        <button class="plain" :disabled="data.page === data.pages" @click="filter(data.page + 1)">
          下页
        </button>
      </div>
    </section>
  </template>
</template>
