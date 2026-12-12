import { nonJsonError, previewRequestUrl } from './preview'

export async function requestJson<T>(url: string, init: RequestInit = {}, acceptedStatuses: readonly number[] = []): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort(init.signal?.reason)
  init.signal?.addEventListener('abort', abort, { once: true })
  if (init.signal?.aborted) abort()
  const timeout = setTimeout(() => controller.abort(), 25_000)
  try {
    const response = await fetch(previewRequestUrl(url), { ...init, signal: controller.signal, cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' })
    let data: T & { message?: string; msg?: string }
    try { data = await response.json() } catch { throw new Error(nonJsonError(url, response.status)) }
    if (!response.ok && !acceptedStatuses.includes(response.status)) throw new Error(data.message || data.msg || `请求失败（HTTP ${response.status}）`)
    return data
  } catch (error) {
    if (init.signal?.aborted) throw new Error('操作已暂停')
    if (controller.signal.aborted) throw new Error('请求超时，请检查网络后重试')
    if (error instanceof TypeError) throw new Error('连接失败，请检查地址、HTTPS 与跨域配置')
    throw error
  } finally {
    clearTimeout(timeout)
    init.signal?.removeEventListener('abort', abort)
  }
}
