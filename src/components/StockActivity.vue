<script setup lang="ts">
import { computed } from 'vue'
import { RefreshCw } from '@lucide/vue'
import type { StockRun } from '../lib/stock-report'

const props = defineProps<{ runs: StockRun[]; connected: boolean; running: boolean; busy: boolean; xianyuUrl: string; progress: string; logError: string }>()
defineEmits<{ sort: [] }>()
const localService = computed(() => {
  try { return ['127.0.0.1', 'localhost'].includes(new URL(props.xianyuUrl).hostname) }
  catch { return false }
})
const latest = computed(() => props.runs.find(run => run.source === 'manual'))
const lastSuccess = computed(() => props.runs.find(run => run.source === 'manual' && run.status === 'success'))
const labels = { running: '整理中', success: '已完成', skipped: '已跳过', error: '失败', aborted: '已中止' }
function time(value: string | number | undefined) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value))
}
</script>

<template>
  <section class="panel stock-activity" aria-label="卡券整理记录">
    <div class="stock-activity-top">
      <div><strong>手动整理</strong><span class="stock-state" role="status">{{ running ? '整理中' : latest ? labels[latest.status] : '尚未执行' }}</span></div>
      <button class="text-button" :disabled="!connected || busy || running" @click="$emit('sort')"><RefreshCw :size="14" :class="{ spin: running }" />立即整理</button>
    </div>
    <p class="stock-result" role="status">{{ running ? progress || '正在读取库存' : latest?.message || '连接闲鱼后可手动整理绑定的卡券' }}</p>
    <div class="stock-times"><span>上次完成 {{ time(lastSuccess?.finishedAt) }}</span><a v-if="localService" href="http://127.0.0.1:9001/" target="_blank" rel="noopener noreferrer">查看容器自动整理记录 ↗</a></div>
    <p v-if="logError" class="inline-error">{{ logError }}</p>
    <details v-if="runs.length" class="stock-log">
      <summary>执行记录（{{ runs.length }}）</summary>
      <article v-for="run in runs" :key="run.id">
        <div class="stock-log-head"><time>{{ time(run.startedAt) }}</time><span>{{ run.source === 'auto' ? '旧版自动' : '手动' }} · {{ labels[run.status] }}</span></div>
        <p>{{ run.message }}</p>
        <ul v-if="run.cards.length"><li v-for="card in run.cards" :key="card.id"><strong>{{ card.name }} #{{ card.id }} · {{ card.outcome === 'updated' ? '已更新' : '无需变更' }}</strong><span>检查 {{ card.keys }} 个 CDK · 可下载 {{ card.downloadableKeys }} 个 · 今日次数耗尽 {{ card.quotaKeys }} 个（{{ card.quotaRows }} 行） · 其他限制 {{ card.restrictedKeys }} 个 · 清理 {{ card.removedRows }} 行</span></li></ul>
      </article>
    </details>
  </section>
</template>
