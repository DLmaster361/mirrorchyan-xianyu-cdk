<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  ArrowUpRight, Check, CheckCheck, CircleHelp, Clipboard, CreditCard, Download,
  ExternalLink, Gift, History, KeyRound, Layers3, Link2, LoaderCircle, LockKeyhole,
  Pause, Plus, QrCode, RefreshCw, Settings2, ShieldCheck, Ticket, X,
} from '@lucide/vue'
import SettingsPanel from './components/SettingsPanel.vue'
import { useDeskNavigation } from './composables/useDeskNavigation'
import type { DeskTab } from './composables/useDeskNavigation'
import PaymentCode from './components/PaymentCode.vue'
import { formatPaymentAmount } from './lib/payment'
import CdkList from './components/CdkList.vue'
import { importedCount, orderKeys } from './lib/bulk'
import { CDK_STATUS_LABELS, cdkCount as countKeys, cdkStatus, isComplete } from './lib/cdks'
import { useDesk } from './composables/useDesk'
import { KIND_LABELS, MIB, PHASE_LABELS, PLAN_LABELS } from './types'
import type { PlanKey } from './types'

const desk = useDesk()
const {
  settings, orders, cards, plan, kind, payment, active, selectedPlan,
  busy, connecting, connected, connectionError, connectionLabel, plansLoading, progress, notice, storageError,
  repeatCount, bulkMode, wantsBulk, chunks, confirmRid, batch, batchCompleted, batchSkipped, batchRunning, batchPending, workflowLocked, localOnly,
  configError, configReady, paymentRefreshVersion,
} = desk
const { tab, navigate } = useDeskNavigation(configReady)
const tabLabels: Record<DeskTab, string> = { purchase: '快速下单', history: '本地订单', cdks: 'CDK 列表', settings: '连接与配置' }
const showCdk = ref(false)
const copied = ref(false)
const planKeys: PlanKey[] = ['monthly', 'quarterly', 'annual']
const sourceUrl = 'https://github.com/DLmaster361/mirrorchyan-xianyu-cdk'
const running = computed(() => active.value && !['done', 'error', 'paused'].includes(active.value.phase))
const cdkCount = computed(() => countKeys(orders.value))
const completeCount = computed(() => orders.value.filter(isComplete).length)
const importedRows = computed(() => orders.value.reduce((total, order) =>
  total + importedCount(order) * (order.snapshot.kind === 'temporary' ? 5 : 1), 0))
const activeKeys = computed(() => active.value ? orderKeys(active.value) : [])
const canOrder = computed(() => configReady.value && !!selectedPlan.value && !busy.value && !connecting.value
  && !batchPending.value && !storageError.value && chunks.value.length > 0
  && (!wantsBulk.value || confirmRid.value.trim() === settings.rid.trim()))
const estimatedTotal = computed(() => {
  const price = Number(selectedPlan.value?.price)
  return Number.isFinite(price) && Number.isInteger(repeatCount.value) && repeatCount.value > 0 ? (price * repeatCount.value).toFixed(2) : '—'
})
const stages = computed(() => {
  const order = active.value
  const saveOnly = order ? order.snapshot.localOnly || (isComplete(order) && !order.importedAt) : localOnly.value
  return [
    { label: '扫码付款', detail: order?.paidAt ? '官方已确认付款' : '等待支付平台确认', icon: CreditCard, done: !!order?.paidAt, current: order?.phase === 'waiting' },
    ...(order?.bulk || (!order && wantsBulk.value) ? [
      { label: '批量发码', detail: `已发放 ${order?.bulk?.items.length ?? 0} / ${order?.bulk?.count ?? chunks.value[0] ?? 0} 张`, icon: KeyRound,
        done: !!order?.bulk && order.bulk.items.length === order.bulk.count, current: order?.phase === 'issuing' },
      { label: '分成归属', detail: (order?.bulk?.attributedAt ? '已处理 · ' : '') + (order?.snapshot.rid ?? settings.rid), icon: ShieldCheck,
        done: !!order?.bulk?.attributedAt, current: order?.phase === 'attributing' },
    ] : [
      { label: '抽取时长', detail: order?.rewardAcknowledged ? '已完成官方时长展示' : '付款后自动处理', icon: Gift, done: !!order?.rewardAcknowledged, current: order?.phase === 'paid' },
      { label: '首次下载', detail: order?.redeemedAt ? `${((order.downloadedBytes || 0) / MIB).toFixed(1)} MiB 数据已下载` : order?.phase === 'redeeming' ? `下载中 ${Math.round(progress.value * 100)}%` : '按指定 RID 自动核销', icon: Download, done: !!order?.redeemedAt, current: order?.phase === 'redeeming' },
    ]),
    { label: saveOnly ? '保存 CDK' : '录入闲鱼', detail: order && isComplete(order) ? (order.bulk && order.importedAt ? `已录入 ${importedCount(order)} 张` : CDK_STATUS_LABELS[cdkStatus(order)]) : saveOnly ? '保存到 CDK 列表' : '处理完成后自动入库', icon: Ticket, done: !!order && isComplete(order), current: order?.phase === 'importing' },
  ]
})

watch(() => active.value?.id, () => { showCdk.value = false; copied.value = false })

function date(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}

async function copyCdk() {
  if (!activeKeys.value.length) return
  try {
    await navigator.clipboard.writeText(activeKeys.value.join('\n'))
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  } catch { notice.value = '复制失败，请展开 CDK 后手动复制' }
}

function exportOrders() {
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), orders: orders.value, batch: batch.value }, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `mirror-desk-orders-${new Date().toISOString().slice(0, 10)}.json`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function newPurchase() { navigate('purchase'); document.querySelector('#purchase')?.scrollIntoView({ behavior: 'smooth' }) }
onMounted(() => { void desk.refreshPlans() })
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <button class="brand" :disabled="!configReady" aria-label="Mirror Desk 首页" @click="navigate('purchase')"><img class="brand-icon" src="/favicon.svg" alt="" width="40" height="40" /><span>Mirror Desk<small>CDK 工作台</small></span></button>
      <nav class="side-nav" aria-label="主要导航">
        <button :disabled="!configReady" :class="{ active: tab === 'purchase' }" @click="newPurchase"><QrCode :size="19" /> 快速下单</button>
        <button :disabled="!configReady" :class="{ active: tab === 'history' }" @click="navigate('history')"><History :size="19" /> 本地订单<span class="nav-count">{{ orders.length }}</span></button>
        <button :disabled="!configReady" :class="{ active: tab === 'cdks' }" @click="navigate('cdks')"><KeyRound :size="19" /> CDK 列表<span class="nav-count">{{ cdkCount }}</span></button>
        <button :class="{ active: tab === 'settings' }" @click="navigate('settings')"><Settings2 :size="19" /> 连接与配置</button>
      </nav>
      <div class="sidebar-bottom">
        <a :href="sourceUrl" target="_blank" rel="noreferrer" class="source-link"><span class="code-symbol">&lt;/&gt;</span> AGPL-3.0 开源项目<ArrowUpRight :size="15" /></a>
        <div class="sidebar-meta"><span>Mirror Desk</span><span>v0.1.0</span></div>
      </div>
    </aside>

    <div class="main-shell">

      <main>
        <section class="page-heading"><div><div class="eyebrow">MIRRORCHYAN × XIANYU</div><h1>{{ tab === 'purchase' ? 'CDK 补货' : tabLabels[tab] }}</h1></div><button v-if="tab === 'history' || tab === 'cdks'" class="button secondary" :disabled="!orders.length" @click="exportOrders"><Download :size="17" /> 备份订单</button></section>

        <div v-if="storageError" class="alert error" role="alert"><ShieldCheck :size="19" /><span>{{ storageError }}。为保护现有记录，已停止创建与处理订单。</span></div>
        <div v-if="notice" class="alert" role="status"><CircleHelp :size="18" /><span>{{ notice }}</span><button class="icon-button" aria-label="关闭提示" @click="notice = ''"><X :size="17" /></button></div>


        <div v-if="tab !== 'settings'" class="stats-grid"><div class="stat-card"><span class="stat-icon purple"><CheckCheck :size="21" /></span><div><span>已完成订单</span><strong>{{ completeCount }}<small>笔</small></strong></div><span class="stat-caption">本地累计</span></div><div class="stat-card"><span class="stat-icon blue"><Ticket :size="21" /></span><div><span>已录入卡券</span><strong>{{ importedRows }}<small>行</small></strong></div></div><div class="stat-card"><span class="stat-icon green"><Link2 :size="21" /></span><div><span>闲鱼系统</span><strong class="connection-text">{{ connectionLabel }}</strong></div></div></div>

        <SettingsPanel v-if="tab === 'settings'" :settings="settings" :cards="cards" :connecting="connecting" :connected="connected" :connection-label="connectionLabel" :connection-error="connectionError" :locked="workflowLocked" :config-error="configError" @connect="desk.connect" @disconnect="desk.disconnect" />
        <template v-else-if="tab === 'purchase'">
          <div class="workspace-grid">
            <section id="purchase" class="panel purchase-panel">
              <div class="panel-heading"><div class="title-with-icon"><span class="panel-icon"><Plus :size="19" /></span><h2>新建 CDK 订单</h2></div><span class="subtle-tag">官方实时价格</span></div>
              <div class="panel-body">
                <div class="field-heading"><span>订阅时长</span><button class="text-button muted" :disabled="plansLoading" @click="desk.refreshPlans"><RefreshCw :size="13" :class="{ spin: plansLoading }" />刷新价格</button></div>
                <div class="plan-options" role="group" aria-label="订阅时长"><button v-for="key in planKeys" :key="key" :disabled="workflowLocked || batchPending" :aria-pressed="plan === key" class="plan-option" :class="{ selected: plan === key }" @click="plan = key"><span class="radio-dot"><span v-if="plan === key"></span></span><span class="plan-name">{{ PLAN_LABELS[key] }}</span><span class="plan-price"><small>¥</small>{{ desk.plans.value.find(item => item.plan_id === `gametools_${key}`)?.price || '—' }}</span></button></div>

                <template v-if="connected"><label class="field-label">卡券类型</label><div class="type-options"><button class="type-option" :disabled="workflowLocked || batchPending" :class="{ selected: kind === 'temporary' }" :aria-pressed="kind === 'temporary'" @click="kind = 'temporary'"><span class="type-icon"><Layers3 :size="21" /></span><span><strong>临时卡券</strong><small>同一 CDK 录入 5 行</small></span><span class="choice-check"><Check v-if="kind === 'temporary'" :size="13" /></span></button><button class="type-option" :disabled="workflowLocked || batchPending" :class="{ selected: kind === 'exclusive' }" :aria-pressed="kind === 'exclusive'" @click="kind = 'exclusive'"><span class="type-icon"><KeyRound :size="21" /></span><span><strong>独享卡券</strong><small>录入 1 行</small></span><span class="choice-check"><Check v-if="kind === 'exclusive'" :size="13" /></span></button></div></template>
                <label class="field-label">支付方式</label><div class="payment-options"><button :disabled="workflowLocked || batchPending" :class="{ selected: payment === 'alipay' }" :aria-pressed="payment === 'alipay'" @click="payment = 'alipay'"><span class="pay-symbol alipay">支</span>支付宝<span class="choice-check"><Check v-if="payment === 'alipay'" :size="13" /></span></button><button :disabled="workflowLocked || batchPending" :class="{ selected: payment === 'weixin' }" :aria-pressed="payment === 'weixin'" @click="payment = 'weixin'"><span class="pay-symbol weixin">微</span>微信支付<span class="choice-check"><Check v-if="payment === 'weixin'" :size="13" /></span></button></div>

                <div class="repeat-field"><label for="repeat-count" class="field-label">购买数量<span>1–1000 张</span></label><input id="repeat-count" v-model.number="repeatCount" type="number" min="1" max="1000" step="1" :disabled="workflowLocked || batchPending" /></div>
                <template v-if="repeatCount > 1">
                  <div class="payment-options purchase-mode" role="group" aria-label="下单方式">
                    <button :disabled="workflowLocked || batchPending" :class="{ selected: bulkMode }" :aria-pressed="bulkMode" @click="bulkMode = true">批量购买</button>
                    <button :disabled="workflowLocked || batchPending" :class="{ selected: !bulkMode }" :aria-pressed="!bulkMode" @click="bulkMode = false">逐张购买</button>
                  </div>
                  <template v-if="wantsBulk && !batchPending">
                    <label for="confirm-rid" class="field-label">确认分成 RID <span>提交后不可更改</span></label>
                    <p class="attribution-rid">{{ settings.rid.trim() }}</p>
                    <input id="confirm-rid" v-model="confirmRid" :disabled="workflowLocked" autocomplete="off" spellcheck="false" placeholder="请再次输入上方 RID" />
                    <p v-if="confirmRid && confirmRid.trim() !== settings.rid.trim()" class="inline-error">两次输入的 RID 不一致</p>
                    <p class="field-help">付款后自动提交分成，已有归属的 CDK 保持原归属。</p>
                  </template>
                </template>
                <div class="order-summary"><div><span>预计合计</span><strong>{{ PLAN_LABELS[plan] }}<template v-if="connected"> · {{ KIND_LABELS[kind] }}</template> × {{ repeatCount || '—' }}</strong></div><div class="total-price"><small>¥</small>{{ estimatedTotal }}</div></div>
                <button class="button primary order-button" :disabled="!canOrder" @click="desk.startOrder"><LoaderCircle v-if="busy" :size="18" class="spin" /><QrCode v-else :size="18" />{{ batchRunning ? '补货中' : '开始补货' }}</button>
                <p v-if="repeatCount > 1 && chunks.length" class="secure-caption">
                  {{ wantsBulk ? (chunks.length === 1 ? '合并为 1 笔付款' : `分 ${chunks.length} 笔付款，每笔张数为 ${chunks.join('、')}`) : `逐张扫码，共 ${repeatCount} 笔` }}
                </p>
                <div v-if="batch" class="batch-progress" role="status" aria-live="polite">
                  <div class="batch-progress-heading"><strong>{{ batch.status === 'done' ? '补货完成' : batch.status === 'stopped' ? '补货已结束' : batchRunning ? '补货中' : '补货已暂停' }}</strong><span>已处理 {{ batchCompleted }} / {{ batch.total }} 张</span></div>
                  <progress :value="batchCompleted" :max="batch.total" aria-label="补货进度"></progress>
                  <p>{{ PLAN_LABELS[batch.snapshot.plan] }}<template v-if="!batch.snapshot.localOnly"> · {{ KIND_LABELS[batch.snapshot.kind] }}</template> · {{ batch.snapshot.localOnly ? '仅保存 CDK' : batch.snapshot.cardName }}<template v-if="batch.confirmedRid"> · 分成 RID {{ batch.confirmedRid }}</template></p>
                  <p v-if="batchSkipped" class="inline-error">已跳过 {{ batchSkipped }} 张不可用 CDK</p>
                  <div v-if="batchPending" class="batch-actions">
                    <button v-if="batchRunning" class="button secondary small" @click="desk.pause"><Pause :size="14" />暂停补货</button>
                    <button v-else class="button secondary small" :disabled="busy || !!storageError" @click="desk.resumeBatch"><RefreshCw :size="14" />继续补货</button>
                    <button class="text-button muted" :disabled="busy" @click="desk.stopBatch">结束循环</button>
                  </div>
                </div>
              </div>
            </section>

            <div class="right-column">
              <section class="panel payment-panel"><div class="panel-heading"><div class="title-with-icon"><QrCode :size="19" /><h2>支付与处理进度</h2></div><span v-if="active" class="status-badge" :class="active.phase">{{ PHASE_LABELS[active.phase] }}</span><span v-else class="subtle-tag">等待创建</span></div>
                <div v-if="!active" class="payment-empty"><div class="qr-placeholder"><QrCode :size="68" :stroke-width="1.1" /><span class="placeholder-corner top-left"></span><span class="placeholder-corner top-right"></span><span class="placeholder-corner bottom-left"></span><span class="placeholder-corner bottom-right"></span></div><h3>等待生成付款码</h3></div>
                <div v-else class="payment-active">
                  <template v-if="!active.paidAt">
                    <PaymentCode :value="active.payUrl" :refresh-version="paymentRefreshVersion" />
                    <h3>使用{{ active.snapshot.payment === 'alipay' ? '支付宝' : '微信' }}扫码付款</h3>
                    <p>¥ {{ formatPaymentAmount(active.amount) }} · {{ active.title }}<template v-if="active.bulk"> × {{ active.bulk.count }}</template></p>
                    <span class="small-hint">{{ active.phase === 'waiting' ? '每 2 秒自动查询付款结果，请保持页面开启' : '自动查询已暂停，可点击下方继续' }}</span>
                  </template>
                  <template v-else>
                    <div class="result-icon" :class="{ success: active.phase === 'done' }">
                      <CheckCheck v-if="active.phase === 'done'" :size="35" />
                      <LoaderCircle v-else-if="running" :size="35" class="spin" />
                      <CircleHelp v-else :size="35" />
                    </div>
                    <h3>{{ active.phase === 'done' ? CDK_STATUS_LABELS[cdkStatus(active)] : PHASE_LABELS[active.phase] }}</h3>
                    <p>{{ active.snapshot.localOnly ? '仅保存 CDK' : active.snapshot.cardName }} · {{ PLAN_LABELS[active.snapshot.plan] }}<template v-if="!active.snapshot.localOnly"> · {{ KIND_LABELS[active.snapshot.kind] }}</template></p>
                    <span v-if="active.bulk" class="small-hint">已发码 {{ active.bulk.items.length }} / {{ active.bulk.count }} 张 · 可用 {{ activeKeys.length }} 张</span>
                    <div v-if="activeKeys.length" class="cdk-box">
                      <code>{{ showCdk ? activeKeys.join('\n') : '•••••••• •••••••• ••••••••' }}</code>
                      <button class="text-button" @click="showCdk = !showCdk">{{ showCdk ? '隐藏' : '显示' }}</button>
                      <button class="icon-button" :aria-label="copied ? '已复制' : '复制可用 CDK'" @click="copyCdk"><Check v-if="copied" :size="16" /><Clipboard v-else :size="16" /></button>
                    </div>
                  </template>
                  <div v-if="active.error" class="inline-error">{{ active.error }}</div>
                  <div class="order-id">订单 {{ active.id }}</div>
                  <div class="order-actions">
                    <button v-if="running" class="button secondary small" @click="desk.pause"><Pause :size="14" />暂停</button>
                    <button v-if="!isComplete(active) && !busy" class="button secondary small" :disabled="!!storageError" @click="desk.resume()"><RefreshCw :size="14" />{{ ['waiting', 'issuing'].includes(active.phase) ? '立即查询' : '继续处理' }}</button>
                  </div>
                </div>
                <div class="steps"><div v-for="stage in stages" :key="stage.label" class="step" :class="{ complete: stage.done, current: stage.current }"><span class="step-circle"><Check v-if="stage.done" :size="14" /><component :is="stage.icon" v-else :size="15" /></span><div><strong>{{ stage.label }}</strong><span>{{ stage.detail }}</span></div><LoaderCircle v-if="stage.current && busy" class="spin step-loading" :size="15" /></div></div>
              </section>

            </div>
          </div>
          <CdkList :orders="orders" />
          <section class="panel recent-panel"><div class="panel-heading"><div class="title-with-icon"><History :size="18" /><h2>最近订单</h2><span class="subtle-tag">{{ orders.length }}</span></div><button class="text-button muted" @click="navigate('history')">查看全部<ArrowUpRight :size="14" /></button></div><div v-if="!orders.length" class="recent-empty"><History :size="23" /><div><strong>暂无订单</strong></div></div><div v-else class="recent-list"><button v-for="order in orders.slice(0, 3)" :key="order.id" :disabled="workflowLocked" @click="desk.selectOrder(order)"><span class="mini-ticket"><Ticket :size="18" /></span><span class="recent-title"><strong>{{ PLAN_LABELS[order.snapshot.plan] }}<template v-if="order.bulk"> × {{ order.bulk.count }}</template><template v-if="!order.snapshot.localOnly"> · {{ KIND_LABELS[order.snapshot.kind] }}</template></strong><small>{{ date(order.createdAt) }} · {{ order.snapshot.cardName || '仅保存 CDK' }}</small></span><span class="recent-amount">¥ {{ formatPaymentAmount(order.amount) }}</span><span class="status-badge" :class="order.phase">{{ PHASE_LABELS[order.phase] }}</span><ArrowUpRight :size="16" /></button></div></section>
        </template>

        <CdkList v-else-if="tab === 'cdks'" :orders="orders" />
        <template v-else><section class="panel history-panel"><div class="panel-heading"><h2>全部本地订单</h2><span class="subtle-tag">{{ orders.length }} 笔</span></div><div v-if="!orders.length" class="history-empty"><History :size="40" /><h3>暂无订单</h3><button class="button primary" @click="newPurchase">新建订单</button></div><div v-else class="history-list"><article v-for="order in orders" :key="order.id" class="history-item"><div class="history-item-head"><span class="mini-ticket"><Ticket :size="20" /></span><div><strong>{{ PLAN_LABELS[order.snapshot.plan] }}<template v-if="order.bulk"> × {{ order.bulk.count }}</template><template v-if="!order.snapshot.localOnly"> · {{ KIND_LABELS[order.snapshot.kind] }}</template></strong><p>{{ date(order.createdAt) }} · {{ order.snapshot.cardName || '仅保存 CDK' }}</p></div><span class="status-badge" :class="order.phase">{{ PHASE_LABELS[order.phase] }}</span><strong>¥ {{ formatPaymentAmount(order.amount) }}</strong></div><div class="history-meta"><span>订单 <code>{{ order.id }}</code></span><span>RID {{ order.snapshot.rid }}</span></div><details><summary>查看处理记录</summary><ul class="event-list"><li v-for="(event, index) in order.events" :key="index"><time>{{ date(event.at) }}</time><span>{{ event.text }}</span></li></ul></details><div class="history-actions"><button class="text-button" :disabled="workflowLocked" @click="desk.selectOrder(order); navigate('purchase')">{{ order.phase === 'done' ? '查看结果' : '查看与恢复' }}<ArrowUpRight :size="14" /></button></div></article></div></section><p class="backup-note"><LockKeyhole :size="14" /> 备份文件包含 CDK 明文，请妥善保管。令牌与密码不会包含在订单备份中。</p></template>
        <footer class="page-footer"><span>非 Mirror 酱官方项目 <span class="footer-dot">·</span><a :href="sourceUrl" target="_blank" rel="noreferrer">查看源码<ExternalLink :size="12" /></a></span></footer>
      </main>
    </div>

  </div>
</template>
