<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, Clipboard, Download, KeyRound, Search } from '@lucide/vue'
import type { Order } from '../types'
import { KIND_LABELS, PLAN_LABELS } from '../types'
import { CDK_STATUS_LABELS, cdkStatus, cdkCount, findCdkOrders } from '../lib/cdks'
import type { CdkFilter } from '../lib/cdks'

const props = defineProps<{ orders: Order[] }>()
const search = ref('')
const filter = ref<CdkFilter>('all')
const copied = ref('')
const error = ref('')
const matches = computed(() => findCdkOrders(props.orders, search.value, filter.value))
const total = computed(() => cdkCount(props.orders))

const exportable = computed(() => matches.value.filter(order => !order.unavailableReason).map(order => order.cdk).join('\n'))

function date(value?: string) {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false }).format(parsed)
}

async function copy(value: string, id: string) {
  try { await navigator.clipboard.writeText(value); copied.value = id; error.value = '' }
  catch { error.value = '复制失败，请手动选择 CDK 复制' }
}

function exportCdks() {
  const content = exportable.value
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `mirror-cdks-${new Date().toISOString().slice(0, 10)}.txt`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <section class="panel cdk-list" aria-labelledby="cdk-list-title">
    <div class="panel-heading">
      <div class="title-with-icon"><KeyRound :size="18" /><h2 id="cdk-list-title">CDK 列表</h2><span class="subtle-tag">{{ matches.length }} / {{ total }}</span></div>
      <div class="cdk-tools">
        <button class="text-button" :disabled="!exportable" @click="copy(exportable, 'all')"><Clipboard :size="14" />{{ copied === 'all' ? '已复制' : '复制结果' }}</button>
        <button class="text-button" :disabled="!exportable" @click="exportCdks"><Download :size="14" />导出 TXT</button>
      </div>
    </div>
    <div class="cdk-filters">
      <label class="cdk-search"><Search :size="16" /><input v-model="search" type="search" aria-label="搜索 CDK、订单号、RID" placeholder="搜索 CDK、订单号、RID" /></label>
      <select v-model="filter" aria-label="CDK 录入状态">
        <option value="all">全部状态</option>
        <option v-for="(label, key) in CDK_STATUS_LABELS" :key="key" :value="key">{{ label }}</option>
      </select>
    </div>
    <p v-if="error" class="cdk-message" role="status">{{ error }}</p>
    <div v-if="!matches.length" class="recent-empty"><KeyRound :size="20" /><span>{{ total ? '没有匹配的 CDK' : '暂无 CDK' }}</span></div>
    <ul v-else class="cdk-records">
      <li v-for="order in matches" :key="order.rowKey || order.id">
        <div class="cdk-record-top"><code>{{ order.cdk }}</code><button v-if="!order.unavailableReason" class="icon-button" :aria-label="`复制 CDK ${order.id}`" @click="copy(order.cdk!, order.rowKey || order.id)"><Check v-if="copied === (order.rowKey || order.id)" :size="16" /><Clipboard v-else :size="16" /></button><span class="status-badge" :class="cdkStatus(order)">{{ order.unavailableReason || CDK_STATUS_LABELS[cdkStatus(order)] }}</span></div>
        <div class="cdk-record-meta"><span>{{ PLAN_LABELS[order.snapshot.plan] }}<template v-if="!order.snapshot.localOnly"> · {{ KIND_LABELS[order.snapshot.kind] }}</template></span><span>RID {{ order.snapshot.rid }}</span><span>{{ date(order.paidAt || order.createdAt) }}</span></div>
        <div class="cdk-record-meta"><span>订单 {{ order.id }}</span><span v-if="order.expiresAt">到期 {{ date(order.expiresAt) }}</span><span v-if="order.importedAt">{{ order.snapshot.cardName }}</span></div>
      </li>
    </ul>
  </section>
</template>
