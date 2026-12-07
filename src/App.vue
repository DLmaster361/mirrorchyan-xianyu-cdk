<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  ArrowUpRight, Check, CheckCheck, ChevronDown, CircleHelp, Clipboard, CreditCard, Download,
  ExternalLink, Gift, History, KeyRound, Layers3, Link2, LoaderCircle, LockKeyhole,
  Monitor, Pause, Plus, QrCode, RefreshCw, Settings2, ShieldCheck, Ticket, X,
} from '@lucide/vue'
import QRCode from 'qrcode'
import CdkList from './components/CdkList.vue'
import { CDK_STATUS_LABELS, cdkStatus, isComplete } from './lib/cdks'
import { useDesk } from './composables/useDesk'
import { KIND_LABELS, MIB, PHASE_LABELS, PLAN_LABELS } from './types'
import type { PlanKey } from './types'

const desk = useDesk()
const {
  settings, orders, cards, plan, kind, payment, active, target, selectedPlan, selectedCard,
  busy, connecting, connected, plansLoading, progress, notice, storageError,
  repeatCount, batch, batchCompleted, batchRunning, batchPending, workflowLocked, localOnly,
} = desk
const configOpen = ref(!settings.rid)
const helpOpen = ref(false)
const tab = ref<'purchase' | 'history' | 'cdks'>('purchase')
const username = ref('')
const password = ref('')
const showToken = ref(false)
const showCdk = ref(false)
const qrImage = ref('')
const copied = ref(false)
const planKeys: PlanKey[] = ['monthly', 'quarterly', 'annual']
const sourceUrl = 'https://github.com/DLmaster361/mirrorchyan-xianyu-cdk'
const running = computed(() => active.value && !['done', 'error', 'paused'].includes(active.value.phase))
const cdkCount = computed(() => orders.value.filter(order => order.cdk).length)
const completeCount = computed(() => orders.value.filter(order => order.phase === 'done').length)
const importedRows = computed(() => orders.value.filter(order => order.importedAt).reduce((total, order) => total + (order.snapshot.kind === 'temporary' ? 5 : 1), 0))
const canOrder = computed(() => !!settings.rid && !!selectedPlan.value && !busy.value && !batchPending.value && !storageError.value && Number.isInteger(repeatCount.value) && repeatCount.value >= 1 && repeatCount.value <= 1000)
const estimatedTotal = computed(() => {
  const price = Number(selectedPlan.value?.price)
  return Number.isFinite(price) && Number.isInteger(repeatCount.value) && repeatCount.value > 0 ? (price * repeatCount.value).toFixed(2) : '—'
})
const stages = computed(() => {
  const order = active.value
  return [
    { label: '扫码付款', detail: order?.paidAt ? '官方已确认付款' : '等待支付平台确认', icon: CreditCard, done: !!order?.paidAt, current: order?.phase === 'waiting' },
    { label: '抽取时长', detail: order?.rewardAcknowledged ? '已完成官方时长展示' : '付款后自动处理', icon: Gift, done: !!order?.rewardAcknowledged, current: order?.phase === 'paid' },
    { label: '首次下载', detail: order?.redeemedAt ? `${((order.downloadedBytes || 0) / MIB).toFixed(1)} MiB 数据已下载` : order?.phase === 'redeeming' ? `下载中 ${Math.round(progress.value * 100)}%` : '按指定 RID 自动核销', icon: Download, done: !!order?.redeemedAt, current: order?.phase === 'redeeming' },
    { label: order?.snapshot.localOnly || (order && isComplete(order) && !order.importedAt) ? '保存 CDK' : '录入闲鱼', detail: order && isComplete(order) ? CDK_STATUS_LABELS[cdkStatus(order)] : order?.snapshot.localOnly ? '核销后保存本地' : '核销完成后自动入库', icon: Ticket, done: !!order && isComplete(order), current: order?.phase === 'importing' },
  ]
})

watch(() => active.value?.payUrl, async value => {
  qrImage.value = ''
  if (!value) return
  const image = await QRCode.toDataURL(value, { width: 280, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#17203a', light: '#ffffff' } }).catch(() => '')
  if (active.value?.payUrl === value) qrImage.value = image
}, { immediate: true })
watch(() => active.value?.id, () => { showCdk.value = false })

function date(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}

async function connect() {
  await desk.connect(username.value, password.value)
  password.value = ''
}

async function copyCdk() {
  if (!active.value?.cdk) return
  try {
    await navigator.clipboard.writeText(active.value.cdk)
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

function newPurchase() { tab.value = 'purchase'; document.querySelector('#purchase')?.scrollIntoView({ behavior: 'smooth' }) }
onMounted(() => { void desk.refreshPlans() })
</script>

<template>
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="/" aria-label="Mirror Desk 首页"><span class="brand-mark"><Layers3 :size="24" :stroke-width="2.3" /></span><span>Mirror Desk<small>CDK 工作台</small></span></a>
      <div class="nav-caption">工作空间</div>
      <nav class="side-nav" aria-label="主要导航">
        <button :class="{ active: tab === 'purchase' }" @click="newPurchase"><QrCode :size="19" /> 快速下单<span class="nav-mini">01</span></button>
        <button :class="{ active: tab === 'history' }" @click="tab = 'history'"><History :size="19" /> 本地订单<span class="nav-count">{{ orders.length }}</span></button>
        <button :class="{ active: tab === 'cdks' }" @click="tab = 'cdks'"><KeyRound :size="19" /> CDK 列表<span class="nav-count">{{ cdkCount }}</span></button>
        <button @click="configOpen = true"><Settings2 :size="19" /> 连接与配置</button>
      </nav>
      <div class="sidebar-bottom">
        <div class="local-note"><span class="local-icon"><ShieldCheck :size="19" /></span><strong>本地存储</strong></div>
        <a :href="sourceUrl" target="_blank" rel="noreferrer" class="source-link"><span class="code-symbol">&lt;/&gt;</span> AGPL-3.0 开源项目<ArrowUpRight :size="15" /></a>
        <div class="sidebar-meta"><span>Mirror Desk</span><span>v0.1.0</span></div>
      </div>
    </aside>

    <div class="main-shell">
      <header class="topbar"><div class="breadcrumb">工作空间<span>/</span><strong>{{ tab === 'purchase' ? '快速下单' : tab === 'cdks' ? 'CDK 列表' : '本地订单' }}</strong></div><div class="topbar-actions"><span class="local-pill"><LockKeyhole :size="13" /> 本地存储</span><button class="icon-button" aria-label="使用说明" @click="helpOpen = true"><CircleHelp :size="20" /></button><span class="avatar">M</span></div></header>
      <main>
        <section class="page-heading"><div><div class="eyebrow">MIRRORCHYAN × XIANYU</div><h1>{{ tab === 'purchase' ? 'CDK 补货' : tab === 'cdks' ? 'CDK 列表' : '本地订单' }}</h1></div><button v-if="tab === 'purchase'" class="button secondary" @click="configOpen = true"><Settings2 :size="17" /> 连接配置</button><button v-else class="button secondary" :disabled="!orders.length" @click="exportOrders"><Download :size="17" /> 备份订单</button></section>

        <div v-if="storageError" class="alert error" role="alert"><ShieldCheck :size="19" /><span>{{ storageError }}。为保护现有记录，已停止创建与处理订单。</span></div>
        <div v-if="notice" class="alert" role="status"><CircleHelp :size="18" /><span>{{ notice }}</span><button class="icon-button" aria-label="关闭提示" @click="notice = ''"><X :size="17" /></button></div>

        <div class="stats-grid"><div class="stat-card"><span class="stat-icon purple"><CheckCheck :size="21" /></span><div><span>已完成订单</span><strong>{{ completeCount }}<small>笔</small></strong></div><span class="stat-caption">本地累计</span></div><div class="stat-card"><span class="stat-icon blue"><Ticket :size="21" /></span><div><span>已录入卡券</span><strong>{{ importedRows }}<small>行</small></strong></div><span class="stat-caption">临时卡 × 5</span></div><div class="stat-card"><span class="stat-icon green"><Link2 :size="21" /></span><div><span>闲鱼系统</span><strong class="connection-text">{{ connected ? '已连接' : '仅保存本地' }}</strong></div><button class="text-button" @click="configOpen = true">{{ connected ? '管理连接' : '去配置' }}<ArrowUpRight :size="14" /></button></div></div>

        <template v-if="tab === 'purchase'">
          <div class="workspace-grid">
            <section id="purchase" class="panel purchase-panel">
              <div class="panel-heading"><div class="title-with-icon"><span class="panel-icon"><Plus :size="19" /></span><h2>新建 CDK 订单</h2></div><span class="subtle-tag">官方实时价格</span></div>
              <div class="panel-body">
                <div class="field-heading"><span>订阅时长</span><button class="text-button muted" :disabled="plansLoading" @click="desk.refreshPlans"><RefreshCw :size="13" :class="{ spin: plansLoading }" />刷新价格</button></div>
                <div class="plan-options" role="group" aria-label="订阅时长"><button v-for="key in planKeys" :key="key" :disabled="workflowLocked" :aria-pressed="plan === key" class="plan-option" :class="{ selected: plan === key }" @click="plan = key"><span class="radio-dot"><span v-if="plan === key"></span></span><span class="plan-name">{{ PLAN_LABELS[key] }}</span><span class="plan-price"><small>¥</small>{{ desk.plans.value.find(item => item.plan_id === `gametools_${key}`)?.price || '—' }}</span></button></div>

                <label class="field-label">卡券类型</label><div class="type-options"><button class="type-option" :disabled="workflowLocked" :class="{ selected: kind === 'temporary' }" :aria-pressed="kind === 'temporary'" @click="kind = 'temporary'"><span class="type-icon"><Layers3 :size="21" /></span><span><strong>临时卡券</strong><small>同一 CDK 录入 5 行</small></span><span class="choice-check"><Check v-if="kind === 'temporary'" :size="13" /></span></button><button class="type-option" :disabled="workflowLocked" :class="{ selected: kind === 'exclusive' }" :aria-pressed="kind === 'exclusive'" @click="kind = 'exclusive'"><span class="type-icon"><KeyRound :size="21" /></span><span><strong>独享卡券</strong><small>录入 1 行</small></span><span class="choice-check"><Check v-if="kind === 'exclusive'" :size="13" /></span></button></div>
                <label class="field-label">支付方式</label><div class="payment-options"><button :disabled="workflowLocked" :class="{ selected: payment === 'alipay' }" :aria-pressed="payment === 'alipay'" @click="payment = 'alipay'"><span class="pay-symbol alipay">支</span>支付宝<span class="choice-check"><Check v-if="payment === 'alipay'" :size="13" /></span></button><button :disabled="workflowLocked" :class="{ selected: payment === 'weixin' }" :aria-pressed="payment === 'weixin'" @click="payment = 'weixin'"><span class="pay-symbol weixin">微</span>微信支付<span class="choice-check"><Check v-if="payment === 'weixin'" :size="13" /></span></button></div>

                <div class="target-box"><label for="card-target" class="field-label">录入到闲鱼卡券</label><div class="select-wrap"><Ticket :size="17" /><select id="card-target" v-model="target" :disabled="!connected || workflowLocked"><option value="">{{ connected ? '不录入，仅保存 CDK' : '未连接，仅保存 CDK' }}</option><option v-for="card in cards" :key="card.id" :value="String(card.id)">{{ card.name }} · #{{ card.id }}</option></select><ChevronDown :size="15" /></div><p v-if="kind === 'temporary' && !localOnly"><ShieldCheck :size="14" /> 2 行插入现有列表中间，3 行追加至末尾。</p></div>

                <div class="repeat-field"><label for="repeat-count" class="field-label">下单次数<span>每次购买 1 个 CDK</span></label><input id="repeat-count" v-model.number="repeatCount" type="number" min="1" max="1000" step="1" :disabled="workflowLocked || batchPending" /></div>
                <div class="order-summary"><div><span>预计合计</span><strong>{{ PLAN_LABELS[plan] }} · {{ KIND_LABELS[kind] }} × {{ repeatCount || '—' }}</strong></div><div class="total-price"><small>¥</small>{{ estimatedTotal }}</div></div>
                <button class="button primary order-button" :disabled="!canOrder" @click="desk.startOrder"><LoaderCircle v-if="busy" :size="18" class="spin" /><QrCode v-else :size="18" />{{ batchRunning ? '补货中' : '开始补货' }}</button>
                <p class="secure-caption">逐单扫码付款，处理完成后自动生成下一单。</p>
                <div v-if="batch" class="batch-progress" role="status" aria-live="polite">
                  <div class="batch-progress-heading"><strong>{{ batch.status === 'done' ? '补货完成' : batch.status === 'stopped' ? '补货已结束' : batchRunning ? '补货中' : '补货已暂停' }}</strong><span>已完成 {{ batchCompleted }} / {{ batch.total }} 个 CDK</span></div>
                  <progress :value="batchCompleted" :max="batch.total" aria-label="补货进度"></progress>
                  <p>{{ PLAN_LABELS[batch.snapshot.plan] }} · {{ KIND_LABELS[batch.snapshot.kind] }} · {{ batch.snapshot.localOnly ? '仅保存 CDK' : batch.snapshot.cardName }}</p>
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
                <div v-else class="payment-active"><template v-if="!active.paidAt"><div class="qr-frame"><img v-if="qrImage" :src="qrImage" alt="Mirror 酱官方订单支付二维码" /><QrCode v-else :size="76" /></div><h3>使用{{ active.snapshot.payment === 'alipay' ? '支付宝' : '微信' }}扫码付款</h3><p>¥ {{ active.amount }} · {{ active.title }}</p><span class="small-hint">{{ active.phase === 'waiting' ? '每 2 秒自动查询付款结果，请保持页面开启' : '自动查询已暂停，可点击下方继续' }}</span></template><template v-else><div class="result-icon" :class="{ success: active.phase === 'done' }"><CheckCheck v-if="active.phase === 'done'" :size="35" /><LoaderCircle v-else-if="running" :size="35" class="spin" /><CircleHelp v-else :size="35" /></div><h3>{{ active.phase === 'done' ? CDK_STATUS_LABELS[cdkStatus(active)] : PHASE_LABELS[active.phase] }}</h3><p>{{ active.snapshot.localOnly ? '仅保存 CDK' : active.snapshot.cardName }} · {{ PLAN_LABELS[active.snapshot.plan] }} · {{ KIND_LABELS[active.snapshot.kind] }}</p><div class="cdk-box"><code>{{ showCdk ? active.cdk : '•••••••• •••••••• ••••••••' }}</code><button class="text-button" @click="showCdk = !showCdk">{{ showCdk ? '隐藏' : '显示' }}</button><button class="icon-button" :aria-label="copied ? '已复制' : '复制 CDK'" @click="copyCdk"><Check v-if="copied" :size="16" /><Clipboard v-else :size="16" /></button></div></template><div v-if="active.error" class="inline-error">{{ active.error }}</div><div class="order-id">订单 {{ active.id }}</div><div class="order-actions"><button v-if="running" class="button secondary small" @click="desk.pause"><Pause :size="14" />暂停</button><button v-if="!isComplete(active) && !busy" class="button secondary small" :disabled="!!storageError" @click="desk.resume()"><RefreshCw :size="14" />{{ active.phase === 'waiting' ? '立即查询' : '继续处理' }}</button></div></div>
                <div class="steps"><div v-for="stage in stages" :key="stage.label" class="step" :class="{ complete: stage.done, current: stage.current }"><span class="step-circle"><Check v-if="stage.done" :size="14" /><component :is="stage.icon" v-else :size="15" /></span><div><strong>{{ stage.label }}</strong><span>{{ stage.detail }}</span></div><LoaderCircle v-if="stage.current && busy" class="spin step-loading" :size="15" /></div></div>
              </section>
              <section class="rid-card"><span class="rid-icon"><Monitor :size="19" /></span><div><strong>核销环境</strong><p>{{ settings.rid || '尚未配置 RID' }}<span v-if="settings.os || settings.arch"> · {{ [settings.os, settings.arch].filter(Boolean).join(' / ') }}</span></p><small>{{ settings.channel }} · 首次下载 {{ settings.downloadMiB }} MiB</small></div><button class="icon-button" aria-label="修改核销环境" @click="configOpen = true"><Settings2 :size="17" /></button></section>
            </div>
          </div>
          <CdkList :orders="orders" />
          <section class="panel recent-panel"><div class="panel-heading"><div class="title-with-icon"><History :size="18" /><h2>最近订单</h2><span class="subtle-tag">{{ orders.length }}</span></div><button class="text-button muted" @click="tab = 'history'">查看全部<ArrowUpRight :size="14" /></button></div><div v-if="!orders.length" class="recent-empty"><History :size="23" /><div><strong>暂无订单</strong></div></div><div v-else class="recent-list"><button v-for="order in orders.slice(0, 3)" :key="order.id" :disabled="workflowLocked" @click="desk.selectOrder(order)"><span class="mini-ticket"><Ticket :size="18" /></span><span class="recent-title"><strong>{{ PLAN_LABELS[order.snapshot.plan] }} · {{ KIND_LABELS[order.snapshot.kind] }}</strong><small>{{ date(order.createdAt) }} · {{ order.snapshot.cardName || '仅保存 CDK' }}</small></span><span class="recent-amount">¥ {{ order.amount }}</span><span class="status-badge" :class="order.phase">{{ PHASE_LABELS[order.phase] }}</span><ArrowUpRight :size="16" /></button></div></section>
        </template>

        <CdkList v-else-if="tab === 'cdks'" :orders="orders" />
        <template v-else><section class="panel history-panel"><div class="panel-heading"><h2>全部本地订单</h2><span class="subtle-tag">{{ orders.length }} 笔</span></div><div v-if="!orders.length" class="history-empty"><History :size="40" /><h3>暂无订单</h3><button class="button primary" @click="newPurchase">新建订单</button></div><div v-else class="history-list"><article v-for="order in orders" :key="order.id" class="history-item"><div class="history-item-head"><span class="mini-ticket"><Ticket :size="20" /></span><div><strong>{{ PLAN_LABELS[order.snapshot.plan] }} · {{ KIND_LABELS[order.snapshot.kind] }}</strong><p>{{ date(order.createdAt) }} · {{ order.snapshot.cardName || '仅保存 CDK' }}</p></div><span class="status-badge" :class="order.phase">{{ PHASE_LABELS[order.phase] }}</span><strong>¥ {{ order.amount }}</strong></div><div class="history-meta"><span>订单 <code>{{ order.id }}</code></span><span>RID {{ order.snapshot.rid }}</span></div><details><summary>查看处理记录</summary><ul class="event-list"><li v-for="(event, index) in order.events" :key="index"><time>{{ date(event.at) }}</time><span>{{ event.text }}</span></li></ul></details><div class="history-actions"><button class="text-button" :disabled="workflowLocked" @click="desk.selectOrder(order); tab = 'purchase'">{{ order.phase === 'done' ? '查看结果' : '查看与恢复' }}<ArrowUpRight :size="14" /></button></div></article></div></section><p class="backup-note"><LockKeyhole :size="14" /> 备份文件包含 CDK 明文，请妥善保管。令牌与密码不会包含在订单备份中。</p></template>
        <footer class="page-footer"><span>非 Mirror 酱官方项目 <span class="footer-dot">·</span><a :href="sourceUrl" target="_blank" rel="noreferrer">查看源码<ExternalLink :size="12" /></a></span></footer>
      </main>
    </div>

    <div v-if="configOpen" class="modal-backdrop" @click.self="!busy && (configOpen = false)"><section class="config-modal" role="dialog" aria-modal="true" aria-labelledby="config-title"><div class="modal-heading"><div><span class="eyebrow">WORKSPACE SETTINGS</span><h2 id="config-title">连接与配置</h2></div><button class="icon-button" aria-label="关闭设置" @click="configOpen = false"><X :size="22" /></button></div><div class="modal-body"><p class="settings-intro">闲鱼连接可选。未连接时仅在本地保存 CDK。</p><fieldset :disabled="workflowLocked || connecting"><legend><span class="section-number">1</span> 闲鱼自动回复系统</legend><label class="field-label" for="xianyu-url">系统根地址</label><input id="xianyu-url" v-model="settings.xianyuUrl" placeholder="https://xianyu.example.com" type="url" autocomplete="off" /><p class="field-help">HTTPS 网页需要连接 HTTPS 系统地址。卡券接口需要登录令牌。</p><div class="two-fields"><div><label for="username" class="field-label">用户名</label><input id="username" v-model="username" placeholder="管理员用户名" autocomplete="username" /></div><div><label for="password" class="field-label">密码</label><input id="password" v-model="password" placeholder="仅用于此次登录" type="password" autocomplete="current-password" /></div></div><div class="connect-actions"><button class="button secondary" :disabled="connecting" @click="connect"><LoaderCircle v-if="connecting" class="spin" :size="16" /><Link2 v-else :size="16" />{{ connecting ? '连接中' : username || password ? '登录并读取卡券' : '使用已存令牌连接' }}</button><span v-if="connected" class="connected-label"><Check :size="14" />已连接</span><button v-if="settings.accessToken" class="text-button muted" @click="desk.disconnect">退出连接</button></div><details class="advanced"><summary>使用访问令牌连接</summary><label for="access-token" class="field-label">访问令牌（JWT）</label><input id="access-token" v-model="settings.accessToken" :type="showToken ? 'text' : 'password'" autocomplete="off" placeholder="粘贴该系统的 auth_token" /><label class="checkbox-label"><input v-model="showToken" type="checkbox" />显示令牌</label><p class="field-help">令牌也会保存在浏览器本地。外部 API secret_key 不能用于卡券管理接口。</p></details></fieldset><fieldset :disabled="workflowLocked"><legend><span class="section-number">2</span> 首次下载核销</legend><label for="rid" class="field-label">资源 RID <span>必填</span></label><input id="rid" v-model="settings.rid" placeholder="填写实际使用的 Mirror 酱资源 RID" autocomplete="off" /><div class="two-fields"><div><label for="os" class="field-label">OS <span>按资源填写</span></label><input id="os" v-model="settings.os" placeholder="例如 windows，可留空" list="os-options" /><datalist id="os-options"><option>windows</option><option>linux</option><option>darwin</option><option>android</option></datalist></div><div><label for="arch" class="field-label">Arch <span>按资源填写</span></label><input id="arch" v-model="settings.arch" placeholder="例如 amd64，可留空" list="arch-options" /><datalist id="arch-options"><option>amd64</option><option>arm64</option><option>386</option><option>arm</option></datalist></div></div><div class="two-fields"><div><label for="channel" class="field-label">更新通道</label><select id="channel" v-model="settings.channel"><option value="stable">stable · 正式版</option><option value="beta">beta · 测试版</option><option value="alpha">alpha · 开发版</option></select></div><div><label for="download-size" class="field-label">首次下载长度</label><select id="download-size" v-model.number="settings.downloadMiB"><option v-for="size in 5" :key="size" :value="size">{{ size }} MiB</option></select></div></div><p class="field-help">OS / Arch 必须与 RID 发布包匹配；不区分平台的资源请留空。仅收到完整目标数据后才会入库。</p></fieldset><div v-if="notice" class="inline-notice" role="status">{{ notice }}</div><div class="settings-note"><ShieldCheck :size="18" /><p>卡券录入采用读取后更新。操作期间请暂停该卡券的发货与人工编辑，避免库存并发覆盖。</p></div></div><div class="modal-footer"><span><LockKeyhole :size="13" />自动保存到本地</span><button class="button primary" @click="configOpen = false">完成配置</button></div></section></div>

    <div v-if="helpOpen" class="modal-backdrop" @click.self="helpOpen = false"><section class="config-modal help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title"><div class="modal-heading"><h2 id="help-title">开始使用工作台</h2><button class="icon-button" aria-label="关闭说明" @click="helpOpen = false"><X :size="21" /></button></div><div class="modal-body"><ol class="help-steps"><li><strong>连接你的闲鱼系统</strong><p>填入根地址和管理员账号登录，读取现有的批量数据卡券。</p></li><li><strong>指定核销环境与录入目标</strong><p>填写真实 RID、需要的 OS / Arch。分别为月 / 季 / 年卡与临时 / 独享类型选择卡券。</p></li><li><strong>创建订单并扫码付款</strong><p>输入次数后开始补货。每单扫码付款后自动核销，闲鱼未配置或不可用时仅保存 CDK。CDK 列表支持本地查询。</p></li><li><strong>核对并备份</strong><p>临时卡同一 CDK 共 5 行，中间 2 行、末尾 3 行；独享卡末尾 1 行。异常时可从本地订单恢复。</p></li></ol><div class="settings-note"><CircleHelp :size="18" /><p>官方当前“抽取时长”仅展示已包含的 1 天，不会发起额外请求。“临时 / 独享”是本工具的库存规则，并非 Mirror 酱官方商品类型。首次下载一经触发无法撤销。</p></div><p class="field-help">本工具没有云数据库。EO Worker 仅托管静态页面、转发固定官方接口并限制下载长度；闲鱼令牌直接发送到你填写的系统。</p><a class="text-button" :href="sourceUrl" target="_blank" rel="noreferrer">阅读部署与使用文档<ExternalLink :size="14" /></a></div></section></div>
  </div>
</template>
