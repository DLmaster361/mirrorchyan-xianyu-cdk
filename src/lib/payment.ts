import QRCode from 'qrcode'

export interface PaymentQr {
  size: number
  path: string
}

// Draw the module matrix directly as SVG. No Canvas, data URL or image request.
export function createPaymentQr(value: string): PaymentQr {
  if (typeof value !== 'string' || !value.trim()) throw new Error('订单没有可用的支付链接')
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' })
  const margin = 4
  let path = ''
  for (let y = 0; y < modules.size; y++) {
    let x = 0
    while (x < modules.size) {
      if (!modules.get(y, x)) { x++; continue }
      const start = x
      while (x < modules.size && modules.get(y, x)) x++
      const length = x - start
      path += `M${start + margin} ${y + margin}h${length}v1h-${length}z`
    }
  }
  return { size: modules.size + margin * 2, path }
}

// MirrorChyan's order/create amount is in fen. Keep the stored value unchanged.
export function formatPaymentAmount(amount: number): string {
  return Number.isFinite(amount) && amount >= 0 ? (amount / 100).toFixed(2) : '—'
}

export function safePaymentLink(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (['https:', 'alipays:', 'alipay:', 'weixin:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch {}
  return undefined
}
