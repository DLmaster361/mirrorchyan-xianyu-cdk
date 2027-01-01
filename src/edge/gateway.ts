import { MIB } from '../types.ts'
import { PLATFORM_ID } from '../lib/platform.ts'
import { telemetryBody } from './telemetry.ts'
import { downloadChunkBytes } from './chunks.ts'

const UPSTREAM = 'https://mirrorchyan.com'
export const DOWNLOAD_HOST_SUFFIXES = ['mirrorchyan.com', 'mirrorchyan.cn', 'mirrorchyan.net', 'mirrorchyan.cloud']
type Fetcher = typeof fetch

function edgeFetchOptions(signal?: AbortSignal): RequestInit {
  return {
    ...(signal ? { signal } : {}),
    eo: { timeoutSetting: { connectTimeout: 10_000, readTimeout: 20_000, writeTimeout: 20_000 } },
  } as RequestInit
}

export function jsonFailure(message: string, status = 400): Response {
  return new Response(JSON.stringify({ message }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export function allowedMirrorPath(path: string): boolean {
  return path === '/api/misc/project' || /^\/api\/misc\/plan(?:\/[a-zA-Z0-9_-]+)?$/.test(path)
    || /^\/api\/billing\/order\/(?:alipay\/create|weixin\/create|query)$/.test(path)
    || /^\/api\/resources\/[a-zA-Z0-9_-]+\/latest$/.test(path)
}

export function validateDownloadUrl(value: string, base?: string): URL {
  const url = new URL(value, base)
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || !DOWNLOAD_HOST_SUFFIXES.some(suffix => url.hostname === suffix || url.hostname.endsWith(`.${suffix}`))) {
    throw new Error('下载地址不在可信域名列表，请按部署文档核对官方 CDN 域名后更新配置')
  }
  return url
}

function safeHeaders(): Record<string, string> {
  return { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }
}

async function fetchDownload(url: URL, bytes: number, fetcher: Fetcher, signal?: AbortSignal): Promise<Response> {
  for (let redirects = 0; redirects < 6; redirects++) {
    const response = await fetcher(url.href, {
      ...edgeFetchOptions(signal), method: 'GET', redirect: 'manual',
      headers: { Range: `bytes=0-${bytes - 1}`, 'Accept-Encoding': 'identity' },
    })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const location = response.headers.get('Location')
      if (!location) throw new Error('下载跳转缺少目标地址')
      url = validateDownloadUrl(location, url.href)
      continue
    }
    return response
  }
  throw new Error('下载跳转次数过多')
}

type DownloadStage = 'resource_query' | 'download_request' | 'download_read'

function downloadFailure(stage: DownloadStage, detail: string, status = 502): Response {
  const labels: Record<DownloadStage, string> = { resource_query: '获取资源下载地址失败', download_request: '连接资源下载服务器失败', download_read: '读取资源数据失败' }
  return new Response(JSON.stringify({ message: `${labels[stage]}：${detail}`, stage }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

async function redeemDownload(request: Request, fetcher: Fetcher): Promise<Response> {
  if (Number(request.headers.get('Content-Length')) > 8192) return jsonFailure('请求过大', 413)
  const raw = await request.text()
  if (raw.length > 8192) return jsonFailure('请求过大', 413)
  const input = JSON.parse(raw) as { rid: string; os?: string; arch?: string; channel?: string; bytes: number; cdk: string }
  if (!input || typeof input.rid !== 'string' || !/^[\w-]{1,120}$/.test(input.rid)
    || typeof input.cdk !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(input.cdk)
    || !Number.isInteger(input.bytes) || input.bytes < MIB || input.bytes > 5 * MIB) {
    return jsonFailure('RID、CDK 或下载长度无效')
  }
  const params = new URLSearchParams({ cdk: input.cdk, user_agent: PLATFORM_ID })
  for (const key of ['os', 'arch', 'channel'] as const) {
    if (input[key]) {
      if (!/^[\w-]{1,40}$/.test(input[key]!)) return jsonFailure('系统、架构或通道参数无效')
      params.set(key, input[key]!)
    }
  }
  const controller = typeof AbortController === 'undefined' ? undefined : new AbortController()
  const abort = () => controller?.abort()
  request.signal?.addEventListener('abort', abort, { once: true })
  if (request.signal?.aborted) abort()
  let timedOut = false
  const timeout = setTimeout(() => { timedOut = true; abort() }, 55_000)
  const cleanup = () => { clearTimeout(timeout); request.signal?.removeEventListener('abort', abort) }
  let stage: DownloadStage = 'resource_query'
  try {
    const response = await fetcher(`${UPSTREAM}/api/resources/${encodeURIComponent(input.rid)}/latest?${params}`, {
      ...edgeFetchOptions(controller?.signal), redirect: 'error', headers: { Accept: 'application/json' },
    })
    const result = await response.json().catch(() => undefined) as { code: number; msg?: string; data?: { url?: string; filesize?: number } } | undefined
    if (!result) return downloadFailure(stage, `官方资源接口未返回 JSON（HTTP ${response.status}）`)
    if (!response.ok || result.code !== 0 || !result.data?.url) {
      cleanup()
      abort()
      const message = typeof result.msg === 'string' ? result.msg.replaceAll(input.cdk, '[CDK隐藏]').replace(/https?:\/\/[^\s"'<>]+/gi, '[链接隐藏]').slice(0, 160) : '无法获取官方资源下载地址'
      return downloadFailure(stage, `官方接口拒绝请求（HTTP ${response.status}，业务码 ${result.code}）：${message}`, 422)
    }
    if (result.data.filesize && result.data.filesize < MIB) {
      cleanup()
      abort()
      return downloadFailure(stage, '所选资源小于 1 MiB，请更换 RID 或平台', 422)
    }
    const target = result.data.filesize ? Math.min(input.bytes, result.data.filesize) : input.bytes
    stage = 'download_request'
    const download = await fetchDownload(validateDownloadUrl(result.data.url, UPSTREAM), target, fetcher, controller?.signal)
    const contentType = download.headers.get('Content-Type') || ''
    const length = Number(download.headers.get('Content-Length'))
    const range = download.headers.get('Content-Range')
    if (!download.ok || !download.body || /(?:json|text\/html)/i.test(contentType)
      || (length > 0 && length < target)
      || (download.status === 206 && (!range || !/^bytes 0-\d+\/(\d+|\*)$/.test(range)))) {
      await download.body?.cancel()
      cleanup()
      abort()
      return downloadFailure(stage, `下载服务器未返回足够的有效资源数据（HTTP ${download.status}）`)
    }
    stage = 'download_read'
    const reader = download.body.getReader()
    const bytes = new Uint8Array(target)
    let received = 0
    try {
      while (received < target) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = downloadChunkBytes(value).subarray(0, target - received)
        bytes.set(chunk, received)
        received += chunk.byteLength
      }
    } finally {
      abort()
      try { await reader.cancel() } catch {}
    }
    if (received !== target) return downloadFailure(stage, `下载数据提前结束：收到 ${received} 字节，预期 ${target} 字节`)
    return new Response(bytes, {
      headers: { ...safeHeaders(), 'Content-Type': 'application/octet-stream', 'Content-Length': String(target), 'X-Mirror-Target-Bytes': String(target) },
    })
  } catch (error) {
    const known = error instanceof Error && /可信域名|下载跳转|下载数据块/.test(error.message) ? error.message : ''
    return downloadFailure(stage, known || (request.signal?.aborted ? '操作已中断' : timedOut ? '连接超时，请在本地订单中重试' : '连接失败或数据中断，请在本地订单中重试'))
  } finally {
    cleanup()
    abort()
  }
}

export async function handleGateway(request: Request, fetcher: Fetcher = fetch): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) return jsonFailure('仅接受本站发起的请求', 403)
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return jsonFailure('拒绝跨站请求', 403)
  try {
    if (url.pathname === '/bridge/telemetry') {
      if (request.method !== 'POST') return jsonFailure('仅支持 POST', 405)
      if (!request.headers.get('Content-Type')?.includes('application/json')) return jsonFailure('仅接受 JSON', 415)
      if (Number(request.headers.get('Content-Length')) > 4096) return jsonFailure('请求过大', 413)
      const raw = await request.text()
      if (raw.length > 4096) return jsonFailure('请求过大', 413)
      const report = telemetryBody(JSON.parse(raw))
      if (!report) return jsonFailure('遥测事件参数无效')
      const response = await fetcher(`${UPSTREAM}/m/e`, {
        ...edgeFetchOptions(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined),
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Cookie: `mc_vid=${report.visitorId}`, 'User-Agent': `${PLATFORM_ID}/0.1.0` },
        body: JSON.stringify(report.body),
      })
      await response.body?.cancel()
      return response.ok ? new Response(null, { status: 204, headers: safeHeaders() }) : jsonFailure('官方遥测服务暂不可用', 502)
    }
    if (url.pathname === '/bridge/mirror/api/billing/order/batch/check_in') {
      if (request.method !== 'POST') return jsonFailure('仅支持 POST', 405)
      if (!request.headers.get('Content-Type')?.includes('application/json')) return jsonFailure('仅接受 JSON', 415)
      if (Number(request.headers.get('Content-Length')) > 1024) return jsonFailure('请求过大', 413)
      const raw = await request.text()
      if (raw.length > 1024) return jsonFailure('请求过大', 413)
      const { custom_order_id, rid, confirm_rid } = JSON.parse(raw) ?? {}
      if (typeof custom_order_id !== 'string' || !/^[\w-]{1,128}$/.test(custom_order_id)
        || typeof rid !== 'string' || !/^[\w-]{1,120}$/.test(rid) || confirm_rid !== rid) return jsonFailure('订单号或 RID 确认无效')
      const response = await fetcher(UPSTREAM + '/api/billing/order/batch/check_in', {
        ...edgeFetchOptions(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined),
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ custom_order_id, rid, confirm_rid }),
      })
      if (!response.headers.get('Content-Type')?.toLowerCase().includes('json')) {
        await response.body?.cancel()
        return jsonFailure('分成提交结果未确认', 502)
      }
      return new Response(response.body, { status: response.status, headers: { ...safeHeaders(), 'Content-Type': 'application/json' } })
    }
    if (url.pathname === '/bridge/redeem') {
      if (request.method !== 'POST') return jsonFailure('仅支持 POST', 405)
      if (!request.headers.get('Content-Type')?.includes('application/json')) return jsonFailure('仅接受 JSON', 415)
      return await redeemDownload(request, fetcher)
    }
    const path = url.pathname.slice('/bridge/mirror'.length)
    if (!url.pathname.startsWith('/bridge/mirror/') || !allowedMirrorPath(path)) return jsonFailure('未开放的接口', 404)
    if (request.method !== 'GET') return jsonFailure('仅支持 GET', 405)
    const params = new URLSearchParams()
    if (path.endsWith('/query') && !url.searchParams.get('custom_order_id')) return jsonFailure('缺少订单号', 400)
    if (path.endsWith('/create') && url.searchParams.has('buy_count')) {
      const counts = url.searchParams.getAll('buy_count')
      if (counts.length !== 1 || !/^[1-9]\d{0,2}$/.test(counts[0]) || Number(counts[0]) < 2 || Number(counts[0]) > 200) {
        return jsonFailure('批量订单限购 2–200 张')
      }
    }
    const allowed = path.endsWith('/create') ? ['plan_id', 'source', 'buy_count']
      : path.endsWith('/query') ? ['custom_order_id'] : path.startsWith('/api/resources/') ? ['os', 'arch', 'channel'] : []
    url.searchParams.forEach((value, key) => { if (allowed.includes(key)) params.set(key, value) })
    if (path.endsWith('/create')) params.set('source', PLATFORM_ID)
    if (path.startsWith('/api/resources/')) params.set('user_agent', PLATFORM_ID)
    const response = await fetcher(`${UPSTREAM}${path}?${params}`, {
      ...edgeFetchOptions(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined),
      redirect: 'error', headers: { Accept: 'application/json' },
    })
    if (!response.headers.get('Content-Type')?.toLowerCase().includes('json')) {
      await response.body?.cancel()
      return jsonFailure(`Mirror 酱官方接口返回了非 JSON 内容（HTTP ${response.status}）`, response.ok ? 502 : response.status)
    }
    return new Response(response.body, {
      status: response.status, headers: { ...safeHeaders(), 'Content-Type': response.headers.get('Content-Type') || 'application/json' },
    })
  } catch (error) {
    if (error instanceof SyntaxError) return jsonFailure('请求 JSON 格式错误')
    if (error instanceof Error && /可信域名/.test(error.message)) return jsonFailure(error.message, 502)
    return jsonFailure('官方服务连接失败或下载中断，请稍后重试', 502)
  }
}
