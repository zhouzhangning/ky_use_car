<script setup lang="ts">
import { computed, ref } from 'vue'
import { b, show, state, focus, refresh, navigate } from './store'
import { range, num, dayShift, dayName, time, tone, full } from './format'
import SyncPanel from './SyncPanel.vue'
import Calendar from './Calendar.vue'
import ScheduleCalendar from './ScheduleCalendar.vue'
import VehicleStrip from './VehicleStrip.vue'
import Timeline from './Timeline.vue'
import type { Trip } from './types'
const filter = ref(''),
  page = ref(1)
const category = (t: Trip) =>
  t.requested ? 'extension' : ['out', 'late', 'blocked'].includes(t.state) ? 'returning' : t.state
const urgent = (t: Trip) =>
  t.state === 'late' || t.state === 'blocked' || (t.state === 'out' && t.end <= b.now)
const queue = computed(() =>
  b.active
    .filter(
      (t) =>
        ['pending', 'returning'].includes(t.state) || (b.approvalRequired && (t.requested || urgent(t)))
    )
    .sort(
      (a, b) =>
        Number(urgent(b)) - Number(urgent(a)) ||
        (a.finished || a.start).localeCompare(b.finished || b.start) ||
        a.id - b.id
    )
)
const subset = computed(() => queue.value.filter((t) => !filter.value || filter.value === category(t)))
const pages = computed(() => Math.max(1, Math.ceil(subset.value.length / 4)))
const current = computed(() => Math.min(page.value, pages.value))
const visible = computed(() => subset.value.slice((current.value - 1) * 4, current.value * 4))
const trips = computed(() =>
  b.active
    .filter((t) => ['booked', 'out', 'late', 'blocked'].includes(t.state))
    .sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id)
)
const issues = computed(() => b.issues.filter((i) => !i.closed && (!i.plannedEnd || i.opened <= b.now)))
const filters = computed(() => [
  ['', '全部'],
  [
    'pending',
    b.active.some((t) => t.filingReview) ? '派车/核实' : b.directApproval ? '待审批' : '待派车',
  ],
  ...(b.approvalRequired
    ? [
        ['returning', '交接'],
        ['extension', '延期'],
      ]
    : [['returning', '待验收']]),
])
function setFilter(key: string) {
  filter.value = key
  page.value = 1
}
</script>
<template>
  <div class="title">
    <div>
      <h1>今日调度</h1>
      <p>
        可用 {{ b.cars.filter((c) => c.status === '在库').length }} 辆　·　占用
        {{ b.cars.filter((c) => !c.alerts.length && c.status !== '在库').length }} 辆　·　停用
        {{ b.cars.filter((c) => c.alerts.length).length }} 辆
      </p>
    </div>
    <div class="actions">
      <small class="updated">{{ dayName(b.now.slice(0, 10)) }}　{{ time(b.now) }} 更新</small>
      <button :disabled="state.loading || state.refreshing || state.busy" @click="refresh">
        <Icon name="RefreshCw" />
        刷新
      </button>
    </div>
  </div>
  <div id="dispatch-sync-alert"></div>
  <VehicleStrip />
  <p
    v-if="
      b.active.some(
        (t) =>
          t.identityBlocked &&
          !['pending', 'booked', 'out', 'late', 'blocked', 'returning'].includes(t.state)
      )
    "
    class="warn"
  >
    审批中有账号停用或绑定变更的申请，请在钉钉核实原审批。
  </p>
  <div class="work">
    <div class="side plan-side">
      <section class="panel roster">
        <div class="section">
          <h2>车辆排期</h2>
          <div class="date-tools">
            <button @click="state.month = true">
              <Icon name="CalendarRange" />
              月历
            </button>
            <div class="switch">
              <button class="icon" aria-label="前一天" @click="focus(dayShift(b.day, -1))">
                <Icon name="ChevronLeft" />
              </button>
              <input
                type="date"
                aria-label="排期日期"
                :value="state.focus || b.day"
                @change="focus(($event.target as HTMLInputElement).value)"
              />
              <button class="icon" aria-label="后一天" @click="focus(dayShift(b.day, 1))">
                <Icon name="ChevronRight" />
              </button>
            </div>
          </div>
        </div>
        <p v-if="state.loading && (state.focus || b.policy.first) !== b.day" class="empty" role="status">
          正在加载排期…
        </p>
        <Timeline v-else><button class="text" @click="focus('')">回到今天</button></Timeline>
      </section>
      <section class="panel transit">
        <div class="section">
          <h2>
            {{ b.approvalRequired ? '已派用车' : '待取与在途' }}
            <span class="badge">{{ trips.length }}</span>
          </h2>
          <small>{{ b.approvalRequired ? '全部日期 · 未领车可在「更多」取消' : '全部日期' }}</small>
        </div>
        <div v-for="t in trips" :key="t.id" class="tripline">
          <div>
            <div class="who">
              <b class="plate">{{ t.plate }}</b>
              {{ t.person }}
              <span class="badge" :class="tone(t.state)">{{ t.label }}</span>
            </div>
            <p>
              {{ range(t, b.now)
              }}{{ b.cars.find((c) => c.id === t.car)?.alerts.length ? '　车辆停用，请跟进' : '' }}
            </p>
            <p v-if="t.feedback">已确认还车 · {{ t.feedback }}</p>
            <p v-if="t.identityBlocked" class="warn">账号停用或绑定变更，请核实交接。</p>
          </div>
          <div v-if="b.approvalRequired" class="actions dispatch-actions">
            <button
              v-if="!t.identityBlocked && ['booked', 'out', 'late'].includes(t.state)"
              :disabled="!b.workNotices || t.reminded === b.now"
              :title="b.workNotices ? '发给 ' + t.person : '工作通知未启用'"
              @click="show('remind', t)"
            >
              {{ t.reminded === b.now ? '已提醒' : '提醒还车' }}
            </button>
            <button v-if="['out', 'late'].includes(t.state)" class="primary" @click="show('receive', t)">
              {{ t.identityBlocked ? '异常收车' : '确认收车' }}
            </button>
            <details>
              <summary>更多</summary>
              <div class="actions">
                <button v-if="!t.picked" @click="show('cancel', t)">取消用车</button>
                <button v-if="!t.picked && !t.identityBlocked && t.end > b.now" @click="show('swap', t)">
                  改派车辆
                </button>
                <template v-if="['out', 'late'].includes(t.state)">
                  <button
                    v-if="!t.identityBlocked && !t.requested && !t.held"
                    @click="show('adjust', t)"
                  >
                    调整归还时间
                  </button>
                  <button @click="show('issue', t)">登记异常</button>
                </template>
                <button @click="show('history', t)">办理记录</button>
              </div>
            </details>
          </div>
          <div v-else-if="t.state === 'booked'" class="actions">
            <button v-if="!t.oa" @click="show('move', t)">改期</button>
            <button @click="show('cancel', t)">取消</button>
            <button v-if="!t.identityBlocked" class="primary" @click="show('swap', t)">改派</button>
          </div>
          <div v-else class="actions">
            <button @click="show('history', t)">查看详情</button>
          </div>
        </div>
        <div v-if="!trips.length" class="empty">暂无行程</div>
      </section>
    </div>
    <div class="side inbox">
      <section class="panel queue">
        <div class="section">
          <h2>全部待办</h2>
          <div id="queueFilter" role="group" aria-label="待办类型">
            <button
              v-for="[k, label] in filters"
              :key="k"
              :data-id="k"
              :aria-pressed="filter === k"
              @click="setFilter(k)"
            >
              {{ label }}
              <b>{{ queue.filter((t) => !k || category(t) === k).length }}</b>
            </button>
          </div>
        </div>
        <article v-for="t in visible" :key="t.id" class="task">
          <div class="who">
            <b>{{ t.person }}</b>
            <span class="badge amber">{{ t.label }}</span>
            <button class="ref" @click="show('history', t)">
              {{ num(t.id) }}
              <Icon name="ArrowUpRight" />
            </button>
          </div>
          <strong>{{ range(t, b.now) }}</strong>
          <span
            class="badge red"
            v-if="t.state === 'pending' && !t.filingReview && !t.retro && t.start <= b.now"
          >
            已到出发时间
          </span>
          <p v-if="t.requested">
            <b>申请延期至 {{ full(t.requested) }}</b>
          </p>
          <p v-if="t.extensionConflict" class="warn">{{ t.extensionConflict }}</p>
          <p v-if="t.state === 'blocked'" class="warn">
            {{
              t.end <= b.now
                ? '预约时段已结束。请核实未交车和钥匙后取消。'
                : t.held
                  ? '车辆已停用，请核实未交车后改派或取消。'
                  : '前一单尚未办结，请暂缓交钥匙。'
            }}
          </p>
          <p v-else>{{ t.purpose }}</p>
          <p v-if="t.filingReview" class="warn">
            {{ t.note || '审批已通过，时段与公司车交接重叠。请核对实际行程。' }}
          </p>
          <p class="warn" v-if="t.identityBlocked">
            {{
              t.car
                ? '申请人身份异常，请核实实物后验收。'
                : '账号停用或绑定已变更，禁止派车。请联系管理员或结束本单。'
            }}
          </p>
          <p v-if="t.state === 'returning' && t.note">{{ t.note }}</p>
          <div class="row task-end">
            <small>
              <b v-if="t.plate" class="plate">{{ t.plate }}</b>
              <span v-else-if="t.oa === 'approved'">钉钉已通过</span>
            </small>
            <div v-if="t.requested" class="actions">
              <button @click="show('deny', t)">拒绝延期</button>
              <button
                v-if="!t.identityBlocked && !t.extensionConflict && t.requested > b.now"
                class="primary"
                @click="show('grant', t)"
              >
                同意延期
              </button>
            </div>
            <div v-else-if="b.approvalRequired && t.state === 'blocked'" class="actions">
              <button @click="show('cancel', t)">未领车取消</button>
              <button
                v-if="!t.identityBlocked && t.end > b.now"
                class="primary"
                @click="show('swap', t)"
              >
                改派车辆
              </button>
            </div>
            <div v-else-if="b.approvalRequired && t.state !== 'pending'" class="actions">
              <button v-if="!t.picked && t.state !== 'returning'" @click="show('cancel', t)">
                未领车取消
              </button>
              <button class="primary" @click="show('receive', t)">确认收车</button>
            </div>
            <div v-else-if="t.state === 'returning'" class="actions">
              <button v-if="!t.identityBlocked" class="plain" @click="show('reject', t)">退回</button>
              <button class="primary" @click="show('accept', t)">验收还车</button>
            </div>
            <div v-else class="actions">
              <button class="plain" @click="show('decline', t)">
                {{
                  t.filingReview
                    ? '退回留档'
                    : t.retro
                      ? '退回补申请'
                      : b.approvalRequired && !t.direct
                        ? '无法派车'
                        : '驳回'
                }}
              </button>
              <button
                v-if="!t.identityBlocked && t.method && t.method !== 'company'"
                class="primary"
                @click="show('archive', t)"
              >
                {{ t.filingReview ? '核实留档' : '同意并留档' }}
              </button>
              <button v-else-if="!t.identityBlocked" class="primary" @click="show('assign', t)">
                {{ t.retro ? '核实补申请' : t.direct ? '审批并派车' : '分配车辆' }}
              </button>
            </div>
          </div>
        </article>
        <div v-if="!visible.length" class="empty">暂无匹配的待办</div>
        <div v-if="pages > 1" class="section foot">
          <button class="plain" :disabled="current === 1" @click="page = current - 1">上页</button>
          <small>{{ current }} / {{ pages }} · {{ subset.length }} 单</small>
          <button class="plain" :disabled="current === pages" @click="page = current + 1">下页</button>
        </div>
      </section>
      <SyncPanel v-if="b.approvalRequired" />
      <section v-if="issues.length" class="panel">
        <div class="section">
          <h2>
            未结异常
            <span class="badge red">{{ issues.length }}</span>
          </h2>
          <button class="text" @click="navigate('cars')">
            <Icon name="ArrowUpRight" />
            处理
          </button>
        </div>
        <p class="line" v-for="i in issues" :key="i.id">
          {{ i.plate }} · {{ i.kind }}{{ i.needsReview ? ' · 待核实' : ' · 已停用' }}
        </p>
      </section>
    </div>
  </div>
  <ScheduleCalendar v-if="state.month && b.approvalRequired" />
  <Calendar v-else-if="state.month" />
</template>
<style scoped>
.dispatch-actions,
.dispatch-actions .actions {
  flex-wrap: wrap;
}
.dispatch-actions details[open] {
  flex-basis: 100%;
}
.dispatch-actions summary {
  color: var(--blue);
  cursor: pointer;
  font-weight: 600;
  font-size: 13px;
  padding: 8px;
}
.dispatch-actions details .actions {
  justify-content: flex-end;
  gap: 6px;
}
#queueFilter {
  flex-wrap: wrap;
}
@media (max-width: 900px) {
  .dispatch-actions details[open] .actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .dispatch-actions button {
    padding-inline: 5px;
    min-height: 40px;
  }
}
</style>
