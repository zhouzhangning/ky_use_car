<script setup>
import { api } from './api'
import { b as store } from './store'
import images from './cars.json'
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { shift, delta, byMonth, metrics as totals, periods as buckets } from './ledger'
const props = defineProps({ anon: Boolean })
const labels = ['公司车', '自用车', '其它'],
  first = '0001-01-01',
  last = shift(store.policy.first, -1)
const summaryData = ref({ rows: [], cars: [] }),
  loading = ref(true),
  error = ref(''),
  visible = ref([]),
  detailMessage = ref('')
const plates = computed(() => summaryData.value.cars.map((c) => c.plate))
const heads = computed(() => [...plates.value, '自用车', '其它'])
const metrics = (list) => totals(list, heads.value.length)
const periods = (a, b, u, list) => buckets(a, b, u, list, heads.value.length)
const directory = computed(
  () =>
    new Map(
      summaryData.value.rows
        .map((t) => [t.uid, t.uid === 'scan-owner' && t.person === '本人' ? store.user.name : t.person])
        .reverse()
    )
)
const names = computed(() => [...directory.value.values()])
const indices = computed(() => new Map([...directory.value.keys()].map((id, i) => [id, i])))
function project(t) {
  const kind = ['company', 'private', 'other'].indexOf(t.method)
  const lane = kind
    ? plates.value.length + kind - 1
    : summaryData.value.cars.findIndex((c) => c.id === t.car)
  return { ...t, kind, lane, who: indices.value.get(t.uid) }
}
const filtered = computed(() => summaryData.value.rows.map(project))
let current = 0
function reloadHistory() {
  close()
  refresh()
}
async function refresh() {
  const id = ++current
  error.value = ''
  loading.value = true
  summaryData.value = { rows: [], cars: [] }
  try {
    const r = await api('hr/statistics?' + new URLSearchParams({ from: from.value, to: to.value }))
    if (id === current) summaryData.value = r
  } catch (e) {
    if (id === current) error.value = e.message
  } finally {
    if (id === current) loading.value = false
  }
}
let drill = 0
async function fetchPage() {
  const token = ++drill
  visible.value = []
  detailMessage.value = ''
  const list = selected.value?.list
  if (!list?.length) return
  detailMessage.value = '正在读取明细…'
  const params = new URLSearchParams({
    from: list.at(-1).d,
    to: list[0].d,
    page: String(page.value + 1),
    version: String(summaryData.value.version),
  })
  for (const f of ['uid', 'car', 'method']) {
    const s = list[0][f]
    if (s != null && list.every((x) => x[f] === s)) params.set(f, s)
  }
  try {
    const result = await api('hr/records?' + params)
    if (token !== drill) return
    visible.value = result.rows.map((t) => ({
      ...project(t),
      ref: 'YC' + String(t.id).padStart(5, '0'),
      d: t.start.slice(0, 10),
      start: t.start.slice(11),
      end:
        t.start.slice(0, 10) === t.end.slice(0, 10) ? t.end.slice(11) : t.end.slice(5).replace('T', ' '),
    }))
    detailMessage.value = ''
  } catch (e) {
    if (token === drill) detailMessage.value = e.message
  }
}
const hues = ['#3869ed', '#039887', '#8153d7', '#ce7027', '#029a84', '#8d78d1']
const palette = ['#416ff0', '#11a795', '#a391d9']
const search = ref(''),
  sort = ref(-1),
  selected = ref(null),
  help = ref(false),
  custom = ref(false),
  page = ref(0),
  perspective = ref('time')
const rangeKey = ref(3)
const to = ref(last),
  from = ref(byMonth(shift(last, 1), -rangeKey.value)),
  unit = ref(rangeKey.value === 1 ? 'd' : 'w')
const a = ref(''),
  b = ref('')
const length = computed(() => delta(from.value, to.value) + 1)
const summary = computed(() => metrics(filtered.value))
const groups = computed(() => periods(from.value, to.value, unit.value, filtered.value))
const peak = computed(() => Math.max(1, ...groups.value.map((x) => x.total)))
const person = (i) => (props.anon ? '员工 ' + String(i + 1).padStart(2, '0') : names.value[i])
const mm = (d) => Number(d.slice(5, 7)) + ' 月 ' + Number(d.slice(8)) + ' 日'
const short = (d) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8))
const dateTitle = computed(() => from.value.slice(0, 4) + ' 年 ' + mm(from.value) + ' – ' + mm(to.value))
const shortRange = (g) => short(g.from) + (g.from === g.to ? '' : ' – ' + short(g.to))
const describe = (g) =>
  shortRange(g) + '　' + g.counts.map((n, i) => labels[i] + ' ' + n + ' 单').join('　')
const titleTick = (g, i) =>
  unit.value === 'm'
    ? !g.from.endsWith('-01') || !shift(g.to, 1).endsWith('-01')
      ? shortRange(g)
      : Number(g.from.slice(5, 7)) + ' 月'
    : unit.value === 'w'
      ? short(g.from)
      : i === 0 || g.from.endsWith('-01')
        ? short(g.from)
        : Number(g.from.slice(8))
const people = computed(() => {
  const rows = names.value.map(() => [])
  for (const t of filtered.value) rows[t.who].push(t)
  return rows.map((items, i) => ({ i, ...metrics(items) }))
})
const ordered = computed(() =>
  people.value
    .filter((p) => !search.value.trim() || person(p.i).includes(search.value.trim()))
    .sort((x, y) =>
      sort.value < 0 ? y.total - x.total : y.lanes[sort.value] - x.lanes[sort.value] || y.total - x.total
    )
)
const maxPeople = computed(() => Math.max(1, ...people.value.map((x) => x.total)))
const ranking = computed(() => [...people.value].sort((a, b) => b.total - a.total))
const byVehicle = computed(() =>
  plates.value
    .map((plate, i) => ({ plate, i, ...metrics(filtered.value.filter((r) => r.lane === i)) }))
    .sort((x, y) => y.total - x.total)
)
const maxTrips = computed(() => Math.max(1, ...byVehicle.value.map((v) => v.total)))
const maxCell = computed(() => Math.max(1, ...people.value.flatMap((x) => x.lanes)))
const scale = (n) => ({ opacity: n ? 0.11 + (0.78 * n) / maxCell.value : 0 })
const percent = (n) => (summary.value.total ? ((n * 100) / summary.value.total).toFixed(1) + '%' : '0%')
function close() {
  selected.value = null
  custom.value = false
  help.value = false
}
function apply(l, r, k = 0) {
  from.value = l
  to.value = r
  rangeKey.value = k
  unit.value = length.value <= 31 ? 'd' : length.value <= 105 ? 'w' : 'm'
  search.value = ''
  sort.value = -1
  close()
}
function preset(n) {
  apply(byMonth(shift(last, 1), -n), last, n)
}
function step(dir) {
  const n = length.value,
    base = dir < 0 ? shift(from.value, -n) : shift(to.value, 1)
  const f = base < first ? first : shift(base, n - 1) > last ? shift(last, 1 - n) : base
  apply(f, shift(f, n - 1))
}
function customize() {
  a.value = from.value
  b.value = to.value
  custom.value = true
}
const permitted = computed(
  () =>
    a.value >= first &&
    b.value <= last &&
    a.value <= b.value &&
    delta(a.value, b.value) < 366 &&
    b.value !== ''
)
function details(title, list) {
  selected.value = { title, list }
  page.value = 0
}
function cross(i = -1, k = -1) {
  details(
    [i < 0 ? '全体人员' : person(i), k < 0 ? '全部方式' : heads.value[k]].join(' · '),
    filtered.value.filter((t) => (i < 0 || t.who === i) && (k < 0 || t.lane === k))
  )
}
const breakdown = computed(() => {
  const rs = selected.value?.list || []
  const peopleSet = new Set(rs.map((r) => r.who))
  const grouping = peopleSet.size > 1
  const counts = Array.from(new Set(rs.map((r) => (grouping ? r.who : r.lane))))
    .map((key) => ({
      label: grouping ? person(key) : heads.value[key],
      n: metrics(rs.filter((r) => (grouping ? r.who : r.lane) === key)).total,
    }))
    .sort((a, b) => b.n - a.n)
  return { counts, m: metrics(rs) }
})
watch([from, to], refresh, { immediate: true })
watch([selected, page], fetchPage)
const groupFilter = computed(() => [
  { id: 'd', label: '按日', ok: length.value <= 31 },
  { id: 'w', label: '按周', ok: length.value <= 135 },
  { id: 'm', label: '按月', ok: true },
])
function escape(e) {
  if (e.key === 'Escape' && (selected.value || help.value || custom.value)) {
    e.stopImmediatePropagation()
    close()
  }
}
onMounted(() => window.addEventListener('keydown', escape, true))
onBeforeUnmount(() => window.removeEventListener('keydown', escape, true))
watch(
  () => props.anon,
  () => {
    close()
    search.value = ''
  }
)
</script>
<template>
  <div class="history">
    <div class="hToolbar">
      <div class="hRange">
        <button @click="step(-1)" aria-label="上一个等长区间" :disabled="from === first">
          <Icon name="ChevronLeft" />
        </button>
        <h1>{{ dateTitle }}</h1>
        <button @click="step(1)" aria-label="下一个等长区间" :disabled="to === last">
          <Icon name="ChevronRight" />
        </button>
        <small>共 {{ length }} 天</small>
      </div>
      <div class="rangeButtons">
        <button class="help" @click="help = true">统计说明</button>
        <div class="seg">
          <button
            v-for="n in [1, 3]"
            :data-range="n"
            :class="{ chosen: rangeKey === n }"
            @click="preset(n)"
          >
            近 {{ n }} 个月
          </button>
          <button :class="{ chosen: !rangeKey }" @click="customize">
            <Icon name="CalendarRange" />
            自定义
          </button>
        </div>
      </div>
    </div>
    <p role="status" v-if="loading">正在汇总历史用车…</p>
    <p v-else-if="error" class="warn">
      {{ error }}
      <button @click="refresh">重试</button>
    </p>
    <template v-else>
      <section class="panel trend">
        <div class="figures">
          <div class="summaryLine">
            <button @click="cross()">
              <span>用车合计</span>
              <b data-total>{{ summary.total }}</b>
              单
            </button>
            <span>{{ summary.people }} 人</span>
          </div>
          <div class="distribution">
            <i
              v-for="(n, k) in summary.counts"
              :style="{ width: percent(n), background: palette[k] }"
            ></i>
          </div>
          <button
            class="metricRow"
            v-for="(n, k) in summary.counts"
            @click="
              details(
                labels[k],
                filtered.filter((r) => r.kind === k)
              )
            "
          >
            <i :style="{ background: palette[k] }"></i>
            {{ labels[k] }}
            <b>{{ n }} 单</b>
            <span>{{ percent(n) }}</span>
          </button>
        </div>
        <div class="graphPart">
          <div class="graphHead">
            <div class="tabs5">
              <button
                v-for="[k, t] in [
                  ['time', '用车趋势'],
                  ['vehicle', '车辆对比'],
                  ['person', '人员对比'],
                ]"
                :data-chart="k"
                :aria-pressed="k === perspective"
                @click="perspective = k"
              >
                {{ t }}
              </button>
            </div>
            <small v-if="perspective === 'time'">
              {{
                unit === 'w' ? '周一至周日，标注周起点' : unit === 'd' ? '每日单量' : '自然月内的单量'
              }}
              · 点柱查看明细
            </small>
            <div class="seg" v-if="perspective === 'time'">
              <button
                v-for="op in groupFilter"
                :disabled="!op.ok"
                :class="{ chosen: unit === op.id }"
                :data-unit="op.id"
                @click="unit = op.id"
              >
                {{ op.label }}
              </button>
            </div>
            <small v-else-if="perspective === 'vehicle'" class="tail">
              公司车 {{ summary.counts[0] }} 单 · 人数按车去重，天数按出发日去重
            </small>
            <small v-else class="tail">
              共 {{ summary.people }} 人 · 按总单量排列，点柱查看个人记录
            </small>
          </div>
          <div class="hScroll" v-if="perspective === 'time'">
            <div
              class="graphBody"
              :class="{ daily: unit === 'd', months: unit === 'm' }"
              :style="{ '--num-cols': groups.length }"
            >
              <button
                v-for="(g, k) in groups"
                class="column"
                :title="describe(g)"
                :aria-label="describe(g)"
                :data-bucket="g.from"
                @click="details(shortRange(g) + ' · 用车明细', g.items)"
              >
                <span class="stack" :style="{ height: (g.total * 100) / peak + '%' }">
                  <b>{{ g.total }}</b>
                  <i
                    v-for="(n, z) in g.counts"
                    :style="{
                      height: g.total ? (n * 100) / g.total + '%' : '0%',
                      background: palette[z],
                    }"
                  ></i>
                </span>
                <small>{{ titleTick(g, k) }}</small>
              </button>
            </div>
          </div>
          <div v-else-if="perspective === 'vehicle'" class="carsRank">
            <button
              v-for="car in byVehicle"
              :style="{ '--rank': hues[car.i % hues.length] }"
              @click="cross(-1, car.i)"
              :data-vrank="car.i"
            >
              <img :src="images[car.i % images.length]" alt="" />
              <b>{{ car.plate }}</b>
              <span class="rail"><i :style="{ width: (car.total * 100) / maxTrips + '%' }"></i></span>
              <strong>{{ car.total }} 单</strong>
              <span>{{ car.people }} 人</span>
              <span>{{ car.days }} 天</span>
            </button>
          </div>
          <div class="hScroll" v-else>
            <div
              class="graphBody personCompare"
              v-if="ranking.length"
              :style="{ '--num-cols': ranking.length }"
            >
              <button
                class="column"
                v-for="z in ranking"
                :data-prank="z.i"
                :title="
                  person(z.i) + ' · ' + z.counts.map((n, k) => labels[k] + ' ' + n + ' 单').join('　')
                "
                @click="cross(z.i)"
              >
                <span class="stack" :style="{ height: (z.total * 100) / maxPeople + '%' }">
                  <b>{{ z.total }}</b>
                  <i
                    v-for="(n, k) in z.counts"
                    :style="{ height: (n * 100) / z.total + '%', background: palette[k] }"
                  ></i>
                </span>
                <small>{{ person(z.i) }}</small>
              </button>
            </div>
            <small v-else>该区间内暂无已归档的用车记录</small>
          </div>
        </div>
      </section>
      <section class="panel matrix">
        <div class="tableTop">
          <h2>人员与车辆</h2>
          <small>按{{ sort < 0 ? '总单量' : heads[sort] + '单量' }}排序 · 点数字查明细</small>
          <button class="reset" v-if="sort !== -1" @click="sort = -1">恢复排序</button>
          <input type="search" placeholder="查找人员" aria-label="查找人员" v-model="search" />
        </div>
        <div class="scrollTable">
          <table>
            <thead>
              <tr>
                <th>
                  用车人
                  <small>{{ ordered.length }} 人</small>
                </th>
                <th><button :class="{ hot: sort < 0 }" @click="sort = -1">合计 ↓</button></th>
                <th v-for="(name, k) in heads" :style="{ '--paint': hues[k % hues.length] }">
                  <div class="headLabel">
                    <button
                      :title="'按' + name + '排序'"
                      :aria-label="'按' + name + '排序'"
                      :data-ranking="k"
                      @click="sort = k"
                      :class="{ hot: sort === k }"
                    >
                      <img v-if="k < plates.length" :src="images[k % images.length]" alt="" />
                      {{ name }}{{ sort === k ? ' ↓' : '' }}
                    </button>
                    <button
                      class="totalLink"
                      :data-sum="k"
                      :aria-label="name + '共' + summary.lanes[k] + '单，查看明细'"
                      @click="cross(-1, k)"
                    >
                      {{ summary.lanes[k] }} 单
                    </button>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in ordered" :key="p.i" :data-person="p.i">
                <td>
                  <button @click="cross(p.i)">
                    {{ person(p.i) }}
                    <Icon name="ChevronRight" />
                  </button>
                </td>
                <td>
                  <button class="rowTotal" @click="cross(p.i)">
                    <b>{{ p.total }}</b>
                    <span>
                      <i
                        v-for="(n, k) in p.counts"
                        :style="{ width: (100 * n) / maxPeople + '%', background: palette[k] }"
                      ></i>
                    </span>
                  </button>
                </td>
                <td v-for="(n, k) in p.lanes" :style="{ '--paint': hues[k % hues.length] }">
                  <button
                    class="cell"
                    :data-value="n"
                    :data-lane="k"
                    :disabled="!n"
                    :aria-label="person(p.i) + ' ' + heads[k] + ' ' + n + ' 单'"
                    @click="cross(p.i, k)"
                  >
                    <i :style="scale(n)"></i>
                    <span>{{ n || '—' }}</span>
                  </button>
                </td>
              </tr>
              <tr v-if="!ordered.length"><td :colspan="heads.length + 2">没有匹配的人员记录</td></tr>
            </tbody>
          </table>
        </div>
        <div class="tableFoot">
          <small>公司车按已收车记录统计，自用车和其它按审批留档统计。表头显示全期单量。</small>
          <small>颜色越深，单量越多</small>
        </div>
      </section>
    </template>
    <div class="overlay" v-if="custom || help || selected" @click.self="close">
      <section class="panel pop" role="dialog" :class="{ large: !!selected }">
        <div class="popTop">
          <h2>{{ custom ? '自定义历史区间' : help ? '统计说明' : selected.title }}</h2>
          <button @click="close" aria-label="关闭"><Icon name="X" /></button>
        </div>
        <template v-if="custom">
          <label>
            开始日期
            <input type="date" :min="first" :max="last" v-model="a" />
          </label>
          <label>
            结束日期
            <input type="date" :min="first" :max="last" v-model="b" />
          </label>
          <p>
            {{ permitted ? '含起止两天，共 ' + (delta(a, b) + 1) + ' 天。' : '请选取有效日期。' }}
            截至昨日，最长 366 天。
          </p>
          <button class="confirm" :disabled="!permitted" @click="apply(a, b)">查看区间</button>
        </template>
        <template v-else-if="help">
          <p>
            快捷区间截至昨日。按日期向前推一个月或三个月，避开尚未结束的当天。自定义日期包含起止两天。
          </p>
          <p>
            按出发日期统计，每张单只计一次。公司车计已收车、已核实归档的单据。自用车、其它单列审批留档。待派、取消、驳回及保养均不计入用车单量。
          </p>
          <p>
            表头为各车或方式的总单量，点车牌可排序，点单量可查用车人。姓名搜索只定位表中人员。投屏使用代号。
          </p>
          <p>用车次数反映使用频次，无法直接推算实际驾驶时长或人员绩效。</p>
        </template>
        <template v-else>
          <p>
            {{ dateTitle }}　·　{{ breakdown.m.total }} 单　·　{{ breakdown.m.people }} 人　·　涉及
            {{ breakdown.m.days }} 个出发日
          </p>
          <div class="breakdown">
            <span v-for="z in breakdown.counts">
              {{ z.label }}
              <b>{{ z.n }}</b>
            </span>
          </div>
          <p v-if="detailMessage">
            {{ detailMessage }}
            <button v-if="!detailMessage.includes('正在')" @click="reloadHistory">刷新统计</button>
          </p>
          <p v-else-if="!visible.length">该区间内暂无此类记录</p>
          <div class="innerTable" v-else :key="page">
            <table class="drill">
              <thead>
                <tr>
                  <th>单号</th>
                  <th>日期</th>
                  <th>用车人</th>
                  <th>方式</th>
                  <th>车牌</th>
                  <th>登记时段</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in visible">
                  <td>{{ r.ref }}</td>
                  <td>{{ r.d }}</td>
                  <td>{{ person(r.who) }}</td>
                  <td>{{ labels[r.kind] }}</td>
                  <td>{{ plates[r.lane] || '—' }}</td>
                  <td>{{ r.start }}–{{ r.end }}</td>
                  <td>{{ r.kind ? '已留档' : '已收车' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="pages">
            <button :disabled="page === 0" @click="page--">上一页</button>
            <small>{{ page + 1 }} / {{ Math.max(1, Math.ceil(breakdown.m.total / 9)) }}</small>
            <button :disabled="(page + 1) * 9 >= breakdown.m.total" @click="page++">下一页</button>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>
<style scoped>
.history {
  width: 95%;
  max-width: 2200px;
  margin: 0 auto;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space);
  padding: var(--space) 0;
  color: #102039;
  --dim: #61738b;
  --row: clamp(36px, 4.3vh, 58px);
  min-width: 0;
}
.history h1,
.history h2,
.history p {
  margin: 0;
}
.history h1 {
  font-size: clamp(19px, 1.46vw, 26px);
  letter-spacing: 0;
}
.history h2 {
  font-size: clamp(16px, 1.12vw, 22px);
}
.history small {
  font-size: clamp(12px, 0.87vw, 16px);
  color: var(--dim);
}
.hToolbar,
.hRange,
.rangeButtons,
.seg,
.summaryLine,
.graphHead,
.metricRow,
.tableTop,
.tableFoot,
.pages,
.popTop,
.breakdown {
  display: flex;
  align-items: center;
  gap: 12px;
}
.hToolbar,
.summaryLine,
.tableFoot,
.popTop {
  justify-content: space-between;
}
.hRange button,
.seg,
.pages button {
  padding: 5px 9px;
  background: white;
  border: 1px solid #d8dfeb;
}
.hRange button {
  width: 33px;
  height: 33px;
  padding: 0;
}
.seg {
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
}
.seg button {
  padding: 6px 14px;
  line-height: 1.45;
  font-size: clamp(13px, 0.95vw, 17px);
  gap: 5px;
}
.seg button.chosen {
  background: #ebf1ff;
  color: #2556ed;
  font-weight: 600;
}
.rangeButtons .chosen {
  background: #305bfa !important;
  color: white !important;
}
.rangeButtons .help,
.tableTop .reset {
  color: #2759ed;
  font-size: 14px;
  padding: 6px 8px;
}
.trend {
  display: grid;
  grid-template-columns: clamp(242px, 21vw, 396px) minmax(0, 1fr);
  height: clamp(195px, 26.8vh, 365px);
  padding: clamp(12px, 1.68vh, 22px) 1.6%;
  flex: none;
}
.figures {
  border-right: 1px solid var(--line);
  padding-right: clamp(18px, 2.1vw, 40px);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
.summaryLine button,
.summaryLine span {
  font-size: clamp(13px, 1vw, 19px);
}
.summaryLine > span {
  color: var(--dim);
}
.summaryLine b {
  font: 700 clamp(25px, 2.13vw, 38px)/1.1 var(--num);
  color: #0d1f3c;
  margin-left: 8px;
}
.distribution {
  display: flex;
  gap: 2px;
  border-radius: 8px;
  height: clamp(7px, 1vh, 13px);
  overflow: hidden;
  margin: 5px 0;
}
.history .metricRow {
  width: 100%;
  justify-content: flex-start;
  gap: 8px;
  font-size: clamp(13px, 0.97vw, 20px);
  padding: 3px 0;
}
.metricRow i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.metricRow b {
  margin-left: auto;
  font-weight: 620;
}
.metricRow span {
  min-width: 54px;
  text-align: right;
  color: var(--dim);
  font-size: 0.92em;
}
.graphPart {
  display: flex;
  flex-direction: column;
  padding-left: 2vw;
  min-width: 0;
}
.graphHead .seg {
  margin-left: auto;
  padding: 2px;
}
.graphHead .seg button {
  padding: 3px 11px;
  font-size: clamp(12px, 0.89vw, 17px);
}
.hScroll {
  flex: 1;
  overflow: auto;
  display: flex;
  min-width: 0;
}
.graphBody {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(var(--num-cols), minmax(0, 1fr));
  margin: clamp(23px, 2.7vh, 38px) 0 25px;
  min-width: calc(var(--num-cols) * 25px);
  border-bottom: 1px solid #dae2ee;
  background: repeating-linear-gradient(to bottom, #edf1f6 0 1px, transparent 1px 33.333%);
}
.history .column {
  display: flex;
  position: relative;
  justify-content: center;
  align-items: flex-end;
  height: 100%;
  border-radius: 2px;
  min-width: 0;
}
.column:hover {
  background: #305bfa0d;
}
.stack {
  position: relative;
  width: 54%;
  max-width: 73px;
  display: flex;
  flex-direction: column-reverse;
}
.stack i:last-child {
  border-radius: 4px 4px 0 0;
}
.stack b {
  position: absolute;
  bottom: calc(100% + 3px);
  left: 50%;
  transform: translateX(-50%);
  font: 620 clamp(12px, 0.94vw, 17px)/1.1 var(--num);
  color: #243751;
}
.column small {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  top: calc(100% + 6px);
  font-family: var(--num);
  white-space: nowrap;
}
.daily .column small,
.daily .stack b {
  font-size: clamp(11px, 0.8vw, 15px);
}
.matrix {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 317px;
  flex: 1;
  position: relative;
}
.tableTop {
  padding: 9px 18px;
  min-height: 50px;
  flex: none;
}
.tableTop input {
  margin-left: auto;
  width: clamp(126px, 12vw, 250px);
  padding: 6px 12px;
  min-height: 32px;
  font-size: 14px;
}
.scrollTable {
  flex: 1;
  overflow: auto;
  position: relative;
  min-height: 210px;
}
.scrollTable > table {
  position: absolute;
  inset: 0 0 auto;
  min-width: 935px;
}
.history table {
  width: 100%;
  table-layout: fixed;
  border-collapse: separate;
  border-spacing: 0;
  font-size: clamp(13px, 0.96vw, 19px);
}
.history th,
.history td {
  text-align: center;
  padding: 0 6px;
  height: var(--row);
  white-space: nowrap;
  color: #223552;
  border: none;
  border-bottom: 1px solid #edf1f6;
}
.history th {
  height: clamp(55px, 7vh, 82px);
  background: #f5f8fd;
  border-top: 1px solid #e3eaf4;
  border-bottom: 1px solid #e3eaf4;
  position: sticky;
  top: 0;
  z-index: 3;
  font-size: clamp(12px, 0.92vw, 17px);
}
.scrollTable th:first-child,
.scrollTable td:first-child {
  width: 10%;
  text-align: left;
  padding-left: 20px;
  position: sticky;
  left: 0;
  z-index: 2;
  background: white;
}
.scrollTable th:first-child {
  background: #f5f8fd;
  z-index: 4;
}
.scrollTable th:nth-child(2) {
  width: 15%;
  text-align: left;
}
.scrollTable th:nth-last-child(-n + 2) {
  width: 10%;
}
.history th button {
  font-size: inherit;
  gap: 5px;
  color: #253955;
  font-weight: 600;
}
.history th .hot {
  color: #2253dd;
}
.history th small {
  font-size: 12px;
  margin-left: 4px;
}
.headLabel {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0px 10px;
  line-height: 1.25;
}
.headLabel img {
  width: clamp(34px, 3.1vw, 60px);
  filter: drop-shadow(0 2px 1px #2034581c);
}
.headLabel .totalLink {
  color: var(--paint);
  font-size: clamp(12px, 0.9vw, 17px);
  border-bottom: 1px dotted var(--paint);
  border-radius: 0;
}
.history tbody tr:hover td {
  background: #f8faff;
}
.history td .ic {
  width: 12px;
  color: #8da0bc;
}
.history .rowTotal {
  width: 100%;
  justify-content: flex-start;
  display: flex;
  align-items: center;
  gap: 12px;
  padding-right: 8px;
}
.rowTotal b {
  font: 640 1em var(--num);
  width: 2em;
  text-align: right;
}
.rowTotal span {
  flex: 1;
  display: flex;
  background: #ecf0f6;
  border-radius: 4px;
  height: 8px;
  overflow: hidden;
}
.history .cell {
  width: 100%;
  height: calc(var(--row) - 8px);
  position: relative;
  isolation: isolate;
  font-family: var(--num);
  font-weight: 580;
  font-size: clamp(13px, 0.98vw, 18px);
}
.cell i {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--paint) 50%, white);
  z-index: -1;
  border-radius: 5px;
}
.history .cell:hover:not(:disabled) {
  color: #12223a;
  outline: 1px solid var(--paint);
}
.tableFoot {
  padding: 8px 18px;
  border-top: 1px solid var(--line);
}
.tableFoot small {
  font-size: clamp(11px, 0.85vw, 15px);
}
.overlay {
  position: fixed;
  inset: 0;
  z-index: 15;
  background: #10254c4a;
  display: grid;
  place-items: center;
  backdrop-filter: blur(2px);
}
.history .pop {
  width: min(95vw, 460px);
  max-height: 94vh;
  overflow: auto;
  padding: 18px 22px;
  display: grid;
  gap: 13px;
  grid-template-columns: minmax(0, 1fr);
}
.pop h2 {
  font-size: 18px;
}
.pop p,
.pop label {
  line-height: 1.7;
  color: #405472;
  font-size: 14px;
}
.pop button.confirm {
  background: #315afa;
  color: white;
  padding: 9px;
}
.pop.large {
  width: min(95vw, 910px);
}
.innerTable {
  overflow: auto;
}
.history .drill {
  min-width: 730px;
  font-size: 14px;
}
.history .drill td,
.history .drill th {
  height: 36px;
  font-size: 13px;
}
.history .drill th:nth-child(6) {
  width: 19%;
}
.history .drill th:nth-child(5) {
  width: 16%;
}
.breakdown {
  gap: 6px;
  flex-wrap: wrap;
}
.breakdown span {
  padding: 4px 8px;
  border-radius: 5px;
  background: #eff4ff;
  color: #365178;
  font-size: 13px;
}
.breakdown b {
  color: #244ebe;
}
.pages {
  justify-content: flex-end;
}
.pages button {
  font-size: 13px;
  border: 1px solid #cedaef;
  padding: 6px 9px;
}
@media (max-width: 1170px) {
  .headLabel {
    flex-direction: column;
  }
  .history .hRange h1 {
    font-size: 17px;
  }
  .history .hRange {
    gap: 7px;
  }
  .history .scrollTable th:first-child,
  .history .scrollTable td:first-child {
    padding-left: 11px;
  }
  .headLabel img {
    width: 31px;
  }
  .history .seg button {
    padding: 4px 10px;
  }
  .tableTop small {
    font-size: 11px;
  }
}
@media (max-width: 920px) {
  .hToolbar,
  .hRange,
  .rangeButtons {
    flex-wrap: wrap;
    gap: 8px;
  }
  .history {
    width: 95%;
    gap: 10px;
  }
  .graphHead small {
    display: none;
  }
  .trend {
    height: 233px;
  }
  .tableTop small,
  .tableFoot small + small {
    display: none;
  }
  .tableTop {
    padding: 8px 10px;
    gap: 5px;
  }
  .matrix {
    min-height: 340px;
  }
  .tableFoot {
    padding: 6px 10px;
  }
  .tableTop input {
    width: 112px;
  }
  .scrollTable {
    min-height: 275px;
  }
  .history .scrollTable th:first-child,
  .history .scrollTable td:first-child {
    width: 82px;
  }
}
@media (max-width: 660px) {
  .history .hRange h1 {
    font-size: 15px;
  }
  .history .hRange,
  .history .rangeButtons {
    width: 100%;
    justify-content: space-between;
  }
  .hRange small,
  .graphHead small {
    display: none;
  }
  .trend {
    grid-template-columns: 1fr;
    height: 310px;
    padding: 12px;
    gap: 12px;
    grid-template-rows: 96px 1fr;
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    border-right: 0;
    padding: 0;
  }
  .summaryLine,
  .distribution {
    grid-column: 1/-1;
  }
  .metricRow span {
    display: none;
  }
  .history button.metricRow {
    font-size: 12px;
    gap: 4px;
    display: flex;
    justify-content: center;
    flex-wrap: wrap;
  }
  .metricRow b {
    margin: 0;
  }
  .history .metricRow i {
    height: 7px;
    width: 7px;
  }
  .graphPart {
    padding: 0;
  }
  .graphBody {
    min-width: calc(var(--num-cols) * 36px);
  }
  .history .help {
    font-size: 12px;
    padding: 2px;
  }
  .history .seg button {
    font-size: 12px;
    padding: 4px 6px;
  }
  .history .tableTop input {
    max-width: 103px;
  }
  .history .tableTop .reset {
    font-size: 12px;
  }
  .history .hRange button {
    width: 27px;
    height: 28px;
  }
  .history .hRange h1 {
    font-size: clamp(13px, 3.7vw, 17px);
  }
  .history .rangeButtons {
    gap: 3px;
  }
  .history .seg .ic {
    display: none;
  }
}

:where(.history) button {
  background: transparent;
  border: 0;
  box-shadow: none;
  outline-offset: 2px;
  padding: 0;
  min-height: 0;
  min-width: 0;
  color: inherit;
  font: inherit;
  line-height: 1.4;
  cursor: pointer;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.history button:disabled {
  cursor: default;
  opacity: 0.39;
}
.history button:hover:not(:disabled, :is(.confirm, .chosen, .cell)) {
  color: #2859dc;
}
.history table {
  display: table;
}
.history table thead {
  display: table-header-group;
}
.history table tbody {
  display: table-row-group;
}
.history table tr {
  display: table-row;
}
.history table tr td,
.history table tr th {
  display: table-cell;
}
.history table td::before,
.history table th::before {
  display: none;
}
.history .scrollTable tr td:nth-child(n + 3):nth-child(-n + 6),
.history .scrollTable tr th:nth-child(n + 3):nth-child(-n + 6) {
  --paint: #3765e5 !important;
}
.history .headLabel {
  flex-direction: column;
  gap: 1px;
}
.history .headLabel .totalLink {
  border: 0;
  line-height: 1.15;
  font-weight: 560;
}
.history .graphBody .column {
  padding: 0;
  border: none;
  box-shadow: none;
}
.history .seg .chosen:disabled {
  opacity: 1;
}
.history .headLabel img {
  max-width: 41px;
}
.history .seg .ic {
  width: 16px;
}
.history .drill td,
.history .drill th {
  background-color: #fff;
}
.history .scrollTable .rowTotal {
  font-size: 14px;
}
.history .matrix .scrollTable > table th {
  height: clamp(57px, 7vh, 80px);
}
.history .matrix .scrollTable > table td {
  min-height: 0;
}
@media (max-width: 700px) {
  .history table tbody tr {
    box-shadow: none;
  }
  .history .graphBody:not(.daily) {
    min-width: calc(var(--num-cols) * 31px);
  }
  .history .graphBody:not(.daily) small {
    font-size: 10px;
  }
  .history .scrollTable > table {
    min-width: 810px;
  }
  .history .scrollTable > table th,
  .history .scrollTable > table td {
    font-size: 12px;
  }
  .history .scrollTable .headLabel img {
    display: none;
  }
  .history .hRange button {
    padding: 0;
  }
  .history .scrollTable > table th:first-child small {
    display: none;
  }
  .history table tr td:first-child button {
    width: auto;
  }
  .history .hScroll {
    min-width: 0;
  }
  .history .tableFoot {
    display: none;
  }
}
.history table thead {
  position: static;
  width: auto;
  height: auto;
  clip-path: none;
  overflow: visible;
}
.history .tabs5 {
  display: flex;
  align-items: center;
  gap: clamp(12px, 1.48vw, 29px);
  margin-right: 10px;
}
.history .tabs5 button {
  border-bottom: 2px solid transparent;
  border-radius: 0;
  padding: 4px 0 6px;
  font-size: clamp(14px, 1.04vw, 20px);
  font-weight: 570;
  color: #536781;
  white-space: nowrap;
}
.history .tabs5 button[aria-pressed='true'] {
  border-color: #305bfa;
  color: #173255;
  font-weight: 680;
}
.graphHead .tail {
  margin-left: auto;
}
.graphHead {
  min-height: 31px;
}
.history .carsRank {
  display: grid;
  grid-template-rows: repeat(4, minmax(0, 1fr));
  flex: 1;
  margin-top: 6px;
  min-height: 0;
}
.history .carsRank button {
  display: grid;
  grid-template-columns: 48px minmax(84px, 10%) 1fr 8% 8% 8%;
  gap: 6px;
  align-items: center;
  font-size: clamp(13px, 1vw, 19px);
  text-align: right;
  color: #546781;
}
.carsRank button:hover {
  background: #f5f8fe;
}
.carsRank img {
  width: 100%;
  filter: drop-shadow(0 2px 1px #102a5221);
}
.carsRank b {
  text-align: left;
  font-family: var(--num);
  color: #203454;
  font-weight: 560;
}
.carsRank strong {
  color: #172844;
}
.rail {
  height: clamp(13px, 1.7vh, 26px);
  border-radius: 4px;
  background: #edf1f6;
  position: relative;
}
.rail i {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: 4px;
  background: linear-gradient(100deg, var(--rank), color-mix(in srgb, var(--rank) 73%, white));
}
.history .personCompare {
  min-width: calc(var(--num-cols) * 46px);
}
@media (max-width: 1150px) {
  .graphHead > small {
    display: none;
  }
  .history .carsRank button {
    grid-template-columns: 35px 85px 1fr 52px 48px 48px;
  }
}
@media (max-width: 660px) {
  .history .graphHead {
    gap: 4px;
  }
  .history .tabs5 {
    gap: 9px;
    margin-right: 0;
  }
  .history .tabs5 button {
    font-size: 12px;
  }
  .history .graphHead .seg button {
    font-size: 11px;
    padding-inline: 4px;
  }
  .history .carsRank button {
    grid-template-columns: 26px 67px 1fr 33px 32px 32px;
    gap: 4px;
    font-size: 11px;
  }
  .history .graphBody.personCompare {
    min-width: calc(var(--num-cols) * 44px);
  }
  .history .carsRank .rail {
    height: 9px;
  }
  .history .scrollTable table thead {
    position: static;
    clip-path: none;
    height: auto;
    width: auto;
    overflow: visible;
  }
  .history .scrollTable table th .headLabel img {
    display: none;
  }
}
.history .hScroll .graphBody.months {
  min-width: calc(var(--num-cols) * 92px);
}
@media (max-width: 800px) {
  .history .pop.large {
    max-height: 94dvh;
    padding: 12px 14px;
    gap: 9px;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .pop.large > :not(.innerTable) {
    flex-shrink: 0;
  }
  .history .innerTable {
    min-height: 112px;
    overscroll-behavior: contain;
  }
  .history .drill,
  .history .drill tbody {
    width: 100%;
    min-width: 0;
    display: block;
  }
  .history .drill thead {
    display: none;
  }
  .history .drill tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 0.8fr);
    grid-template-areas: 'person person status' 'date time time' 'method plate ref';
    gap: 4px 6px;
    align-items: center;
    padding: 10px 0;
    border-top: 1px solid var(--line);
    height: auto;
  }
  .history .drill tbody tr td {
    display: block;
    position: static;
    justify-self: stretch;
    text-align: left;
    white-space: normal;
    min-width: 0;
    max-width: none;
    height: auto;
    padding: 0;
    border: 0;
    font-size: 12px;
    font-weight: 400;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .history .drill tbody tr td:nth-child(1) {
    grid-area: ref;
    text-align: right;
  }
  .history .drill tbody tr td:nth-child(2) {
    grid-area: date;
  }
  .history .drill tbody tr td:nth-child(3) {
    grid-area: person;
    font-weight: 600;
    font-size: 14px;
  }
  .history .drill tbody tr td:nth-child(4) {
    grid-area: method;
  }
  .history .drill tbody tr td:nth-child(5) {
    grid-area: plate;
  }
  .history .drill tbody tr td:nth-child(6) {
    grid-area: time;
    text-align: right;
  }
  .history .drill tbody tr td:nth-child(7) {
    grid-area: status;
    text-align: right;
    color: #28664f;
  }
  .pages button {
    min-height: 38px;
  }
}
</style>
