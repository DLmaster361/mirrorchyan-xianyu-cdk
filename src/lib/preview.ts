// Preview tokens stay in memory and are sent only to our same-origin bridge.
// Never copy them into MirrorChyan/Xianyu URLs, saved settings or error messages.
export function previewRequestUrl(value: string): string {
  if (typeof window === 'undefined' || !window.location?.href) return value
  const page = new URL(window.location.href)
  const target = new URL(value, page)
  if (target.origin !== page.origin || !target.pathname.startsWith('/bridge/')) return value
  const token = page.searchParams.get('eo_token')
  const time = page.searchParams.get('eo_time')
  if (!token || !time) return value
  target.searchParams.set('eo_token', token)
  target.searchParams.set('eo_time', time)
  return target.href
}

export function nonJsonError(url: string, status: number): string {
  let path = ''
  try { path = new URL(url, 'https://local.invalid').pathname } catch {}
  const bridge = path.startsWith('/bridge/')
  const source = bridge ? 'Mirror 酱网关' : path.includes('/api/v1/') ? '闲鱼接口' : '接口'
  if (status === 401 && bridge) {
    return 'EO Makers 访问鉴权失败（HTTP 401）。请从控制台重新打开完整预览链接，或使用已绑定的自定义域名'
  }
  return `${source}返回了非 JSON 内容（HTTP ${status}）${status === 401 ? '，请检查系统地址和访问鉴权' : ''}`
}
