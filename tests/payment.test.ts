import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'
import jsQR from 'jsqr'
import PaymentCode from '../src/components/PaymentCode.vue'
import { createPaymentQr, formatPaymentAmount, paymentUrlFromHtml, resolvePaymentUrl, safePaymentLink } from '../src/lib/payment'

function decodeSvg(size: number, path: string): string | undefined {
  const scale = 6
  const width = size * scale
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255)
  for (const run of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    const x = Number(run[1]) * scale
    const y = Number(run[2]) * scale
    const length = Number(run[3]) * scale
    for (let row = y; row < y + scale; row++) {
      for (let col = x; col < x + length; col++) {
        const offset = (row * width + col) * 4
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0
      }
    }
  }
  return jsQR(pixels, width, width)?.data
}

describe('付款码 SVG', () => {
  it.each([
    'https://qr.alipay.com/bax00000000000000000',
    'weixin://wxpay/bizpayurl?pr=TEST-payment-code',
    `https://openapi.alipay.com/gateway.do?app_id=123&sign=${'AbCd1234'.repeat(90)}&body=Mirror%E9%85%B1`,
  ])('不依赖 Canvas 的 SVG 可以解码回原支付链接', value => {
    const qr = createPaymentQr(value)
    expect(qr.path).toBeTruthy()
    expect(decodeSvg(qr.size, qr.path)).toBe(value)
  })

  it('空链接或超长支付数据不会被静默当作有效二维码', () => {
    expect(() => createPaymentQr('')).toThrow()
    expect(() => createPaymentQr('x'.repeat(20_000))).toThrow()
  })
})

describe('付款码组件', () => {
  it('从已有订单链接直接输出可解码的 SVG，不依赖 Canvas 或图片', async () => {
    for (const value of ['https://qr.alipay.com/test-order-1', 'weixin://wxpay/bizpayurl?pr=order-2']) {
      const html = await renderToString(createSSRApp(PaymentCode, { value }))
      expect(html).toContain('aria-label="Mirror 酱官方订单支付二维码"')
      const size = Number(html.match(/viewBox="0 0 (\d+) (\d+)"/)?.[1])
      const path = html.match(/<path d="([^"]+)" fill="#17203a"/)?.[1]
      expect(path).toBeTruthy()
      expect(decodeSvg(size, path!)).toBe(value)
      expect(html).not.toContain('<canvas')
      expect(html).not.toContain('<img')
      expect(html).toContain('复制支付链接')
    }
  })

  it('生成失败时显示错误并保留复制支付链接入口', async () => {
    const html = await renderToString(createSSRApp(PaymentCode, { value: 'x'.repeat(20_000) }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('二维码生成失败，请使用支付链接')
    expect(html).toContain('复制支付链接')
  })
})

describe('支付金额与备用链接', () => {
  it('将订单返回的分转换为元，不改变原始存储值', () => {
    expect(formatPaymentAmount(690)).toBe('6.90')
    expect(formatPaymentAmount(1290)).toBe('12.90')
    expect(formatPaymentAmount(2990)).toBe('29.90')
    expect(formatPaymentAmount(0)).toBe('0.00')
    expect(formatPaymentAmount(NaN)).toBe('—')
  })

  it('备用支付链接不执行脚本或 HTML', () => {
    expect(safePaymentLink('https://qr.alipay.com/test')).toBe('https://qr.alipay.com/test')
    expect(safePaymentLink('weixin://wxpay/bizpayurl?pr=test')).toBeTruthy()
    for (const value of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://user:pass@example.com/']) {
      expect(safePaymentLink(value)).toBeUndefined()
    }
  })
})

describe('官方 HTML 支付返回值', () => {
  it('识别真实支付宝页面结构中的隐藏 qrCode 字段，而不执行脚本', () => {
    const html = '<html><script>throw new Error("must not run")</script><input name="qrCode" type="hidden" value="https://qr.alipay.com/TEST-UNPAID" id="J_qrCode"/></html>'
    const url = resolvePaymentUrl({ html })
    expect(url).toBe('https://qr.alipay.com/TEST-UNPAID')
    const qr = createPaymentQr(url)
    expect(decodeSvg(qr.size, qr.path)).toBe(url)
  })
  it('支持单引号、字段顺序和 HTML 实体编码', () => {
    expect(paymentUrlFromHtml("<input value='https://qr.alipay.com/test?a=1&amp;b=2' id='J_qrCode' type='hidden'>")).toBe('https://qr.alipay.com/test?a=1&b=2')
  })
  it('微信及直接返回的支付链接优先使用 pay_url', () => {
    const url = 'weixin://wxpay/bizpayurl?pr=TEST-UNPAID'
    expect(resolvePaymentUrl({ pay_url: url, html: '<script>throw 1</script>' })).toBe(url)
  })
  it('不将表单提交地址、其他链接或脚本伪装为付款码', () => {
    for (const html of [
      '<form action="https://openapi.alipay.com/gateway.do"></form>',
      '<a href="https://qr.alipay.com/test">help</a>',
      '<input name="qrCode" value="javascript:alert(1)">',
      '<input name="qrCode" value="https://alipay.com.evil.example/test">',
      '<input name="qrCode" value="https://user:pass@qr.alipay.com/test">',
    ]) expect(paymentUrlFromHtml(html)).toBe('')
  })
})
