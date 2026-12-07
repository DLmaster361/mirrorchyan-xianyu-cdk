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

function decodeHtmlAttribute(value: string): string {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi, entity => {
    const named: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' }
    const found = named[entity.toLowerCase()]
    if (found) return found
    const hexadecimal = entity.toLowerCase().startsWith('&#x')
    const point = parseInt(entity.slice(hexadecimal ? 3 : 2, -1), hexadecimal ? 16 : 10)
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ''
  })
}

// This recognizes the official Alipay cashier's hidden QR field only. It does
// not render HTML, execute its scripts, or treat a form action as a payment QR.
export function paymentUrlFromHtml(html: string): string {
  for (const tag of html.matchAll(/<input\b[^>]*>/gi)) {
    const attributes: Record<string, string> = {}
    for (const attribute of tag[0].matchAll(/\s(name|id|value)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
      attributes[attribute[1].toLowerCase()] = decodeHtmlAttribute(attribute[2] ?? attribute[3] ?? attribute[4] ?? '')
    }
    if (attributes.name?.toLowerCase() !== 'qrcode' && attributes.id?.toLowerCase() !== 'j_qrcode') continue
    try {
      const value = attributes.value?.trim()
      const url = new URL(value)
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port
        && (url.hostname === 'alipay.com' || url.hostname.endsWith('.alipay.com'))) return value
    } catch {}
  }
  return ''
}

export function resolvePaymentUrl(response: { pay_url?: string; html?: string }): string {
  if (typeof response.pay_url === 'string' && response.pay_url.trim()) return response.pay_url.trim()
  return typeof response.html === 'string' ? paymentUrlFromHtml(response.html) : ''
}
