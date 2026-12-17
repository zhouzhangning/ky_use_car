<script setup lang="ts">
import VehicleStrip from './VehicleStrip.vue'
import People from './People.vue'
import { ref } from 'vue'
import { b, show } from './store'
import { num, full, verbs } from './format'
const people = ref(false)
</script>
<template>
  <div class="title">
    <h1>车队管理</h1>
    <div class="actions">
      <button @click="show('issue')">
        <Icon name="Wrench" />
        上报异常
      </button>
      <button class="primary" @click="show('add')">
        <Icon name="Plus" />
        新增车辆
      </button>
    </div>
  </div>
  <div class="panel rules-row">
    <b>
      <Icon name="CalendarRange" />
      用车规则
    </b>
    <span>
      申请周期
      <strong>{{ b.policy.label }}</strong>
    </span>
    <span>
      还车前
      <strong>{{ b.policy.lead }} 分钟</strong>
      提醒
    </span>
    <span v-if="b.approvalRequired">
      提前占位
      <strong>{{ b.policy.maxAdvance ? b.policy.maxAdvance + ' 段 / 人' : '不限' }}</strong>
    </span>
    <div class="actions">
      <button class="text" @click="show('alerts')">通知设置</button>
      <button class="soft" @click="show('policy')">修改规则</button>
    </div>
  </div>
  <div v-if="b.user.admin" class="panel rules-row member-entry">
    <b>人员与权限</b>
    <span>钉钉首次登录自动登记</span>
    <div class="actions"><button class="soft" @click="people = true">管理人员</button></div>
    <People v-if="people" @close="people = false" />
  </div>
  <div class="tiles"><VehicleStrip /></div>
  <section v-if="b.loans?.length" class="panel offline-loans">
    <div class="section">
      <h2>线下借车</h2>
      <small>到点自动释放，未还请提前改时间</small>
    </div>
    <article v-for="x in b.loans" :key="x.id" class="task">
      <div class="row">
        <b>{{ b.cars.find((c) => c.id === x.car)?.plate }}</b>
        <span class="badge" :class="x.start > b.now ? 'blue' : 'ink'">
          {{ x.start > b.now ? '待借出' : '借出中' }}
        </span>
        <span>{{ full(x.start) }} 至 {{ full(x.end) }}</span>
      </div>
      <p v-if="x.note">{{ x.note }}</p>
      <div class="row">
        <small>{{ x.manager }} 登记</small>
        <div class="actions">
          <button class="text" @click="show('reloan', undefined, x.id)">修改</button>
          <button class="soft" @click="show('release', undefined, x.id)">
            {{ x.start > b.now ? '取消计划' : '提前释放' }}
          </button>
        </div>
      </div>
    </article>
  </section>
  <details v-if="b.retired?.length" class="panel" style="padding: 14px; margin-top: 12px">
    <summary>已删除车辆 · {{ b.retired.length }}</summary>
    <div class="line row" v-for="c in b.retired" :key="c.id">
      {{ c.plate }} · {{ full(c.retired) }}
      <button class="text" @click="show('vehicle', undefined, c.id)">记录</button>
      <button @click="show('restore', undefined, c.id)">恢复车辆</button>
    </div>
  </details>
  <div class="work">
    <section class="panel">
      <div class="section">
        <h2>{{ b.approvalRequired ? '车辆状态记录' : '异常记录' }}</h2>
        <small>未结及最近 50 项已结</small>
      </div>
      <article v-for="i in b.issues" :key="i.id" class="task">
        <div class="row">
          <b>{{ i.plate }} · {{ i.kind }}</b>
          <span class="badge" :class="i.closed ? 'green' : 'red'">
            {{
              i.plannedEnd
                ? i.closed
                  ? i.closed < i.opened
                    ? '已取消'
                    : '已完成'
                  : i.opened > b.now
                    ? '已计划'
                    : i.plannedEnd <= b.now
                      ? '待恢复'
                      : '保养中'
                : i.closed
                  ? '已处理'
                  : i.needsReview
                    ? '待核实'
                    : '停用'
            }}
          </span>
        </div>
        <p>{{ i.detail }}</p>
        <p v-if="i.plannedEnd">预计结束 {{ full(i.plannedEnd) }}</p>
        <div class="row">
          <small>{{ i.reporter }}　{{ full(i.opened) }}</small>
          <button v-if="!i.closed && i.needsReview" class="soft" @click="show('hold', undefined, i.id)">
            确认停用
          </button>
          <span
            v-if="
              !i.closed &&
              i.plannedEnd &&
              i.opened <= b.now &&
              b.active.some((t) => t.car === i.car && ['out', 'late', 'returning'].includes(t.state))
            "
            class="warn"
          >
            请先办理收车
          </span>
          <button v-else-if="!i.closed" class="soft" @click="show('resolve', undefined, i.id)">
            {{
              i.plannedEnd && i.opened > b.now
                ? '取消计划'
                : b.approvalRequired
                  ? i.needsReview
                    ? '无需停用'
                    : '恢复使用'
                  : '处理异常'
            }}
          </button>
        </div>
        <p v-if="i.closed">{{ i.resolver }} · {{ full(i.closed) }}　{{ i.resolution }}</p>
      </article>
      <div v-if="!b.issues.length" class="empty">暂无状态记录</div>
    </section>
    <section class="panel">
      <div class="section"><h2>最近办理</h2></div>
      <div v-for="e in b.recent" :key="e.seq" class="line">
        <small>{{ full(e.happened) }}　{{ e.actor }}</small>
        <p>{{ verbs[e.action] }}　{{ e.trip ? num(e.trip) : e.detail }}</p>
      </div>
      <div v-if="!b.recent.length" class="empty">暂无新操作</div>
    </section>
  </div>
</template>
