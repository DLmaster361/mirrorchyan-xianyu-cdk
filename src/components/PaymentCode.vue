<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Clipboard, ExternalLink, QrCode } from '@lucide/vue'
import { createPaymentQr, safePaymentLink } from '../lib/payment'

const props = defineProps<{ value: string; refreshVersion?: number }>()
const copied = ref(false)
const copyError = ref('')
const qr = computed(() => {
  void props.refreshVersion
  try { return { image: createPaymentQr(props.value), error: '' } }
  catch { return { image: undefined, error: props.value ? '二维码生成失败，请使用支付链接' : '订单未返回支付链接' } }
})
const paymentLink = computed(() => safePaymentLink(props.value))
watch(() => props.value, () => { copied.value = false; copyError.value = '' })

async function copyPaymentLink() {
  try { await navigator.clipboard.writeText(props.value); copied.value = true; copyError.value = '' }
  catch { copyError.value = '复制失败，请从下方选择链接手动复制' }
}
</script>

<template>
  <div class="payment-code">
    <div class="qr-frame">
      <svg v-if="qr.image" :key="refreshVersion" :viewBox="`0 0 ${qr.image.size} ${qr.image.size}`" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Mirror 酱官方订单支付二维码" shape-rendering="crispEdges" class="payment-qr">
        <rect width="100%" height="100%" fill="#ffffff" />
        <path :d="qr.image.path" fill="#17203a" />
      </svg>
      <QrCode v-else :size="60" />
    </div>
    <p v-if="qr.error" class="inline-error" role="alert">{{ qr.error }}</p>
    <div v-if="value" class="payment-link-actions">
      <button class="text-button" @click="copyPaymentLink"><Clipboard :size="14" />{{ copied ? '已复制' : '复制支付链接' }}</button>
      <a v-if="paymentLink" :href="paymentLink" target="_blank" rel="noopener noreferrer" class="text-button"><ExternalLink :size="14" />打开支付链接</a>
    </div>
    <div v-if="copyError" class="payment-link-fallback"><p role="status">{{ copyError }}</p><code>{{ value }}</code></div>
  </div>
</template>
