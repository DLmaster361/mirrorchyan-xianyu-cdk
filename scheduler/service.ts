import { createServer } from 'node:http'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { XianyuUnavailableError } from '../src/lib/xianyu'
import { defaultSettings, normalizeBase } from '../src/lib/storage'
import { queryCdk, StockClient, type StockRun, type CdkStatus } from './stock'
import { dailySchedule, midnight, slot, startTrigger } from './trigger'
import { finishChecks, observe, probe, type Monitor } from './watch'

const auth = '/home/node/session.json'
const log = '/home/node/history.json'
function save(file: string, data: unknown) {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

const config = JSON.parse(readFileSync('/app/config.json', 'utf8'))
const ids = [...new Set<number>(config.cards)]
const { rid, os = '', arch = '', channel = 'stable' } = config
if (!Array.isArray(config.cards) || !ids.length || ids.some(n => !Number.isSafeInteger(n) || n <= 0)
  || typeof rid !== 'string' || !rid.trim() || ![os, arch, channel].every(v => typeof v === 'string')) {
  throw new Error('请检查目标卡券及资源配置')
}
const temporary = new Set<number>(config.temporaryCards)
if (!Array.isArray(config.temporaryCards) || [...temporary].some(n => !ids.includes(n))) {
  throw new Error('请指定临时卡券 ID 列表')
}
const resource = { rid, os, arch, channel }
const xianyuUrl = normalizeBase(config.xianyuUrl)
const session = JSON.parse(readFileSync(auth, 'utf8'))
if (!session.refreshToken || session.xianyuUrl !== xianyuUrl) throw new Error('请为当前闲鱼服务初始化登录会话')
const settings = { ...defaultSettings(), xianyuUrl, refreshToken: session.refreshToken }
const client = new StockClient(settings, s => save(auth, { xianyuUrl, refreshToken: s.refreshToken }))

let runs: StockRun[] = []
try {
  runs = JSON.parse(readFileSync(log, 'utf8'))
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
}
if (runs[0]?.status === 'running') {
  Object.assign(runs[0], { status: 'aborted', message: '服务重启，上轮执行结果未确认' })
  save(log, runs)
}

const stateFile = '/home/node/monitor.json'
type State = {
  plan?: ReturnType<typeof dailySchedule>
  cards: Record<number, Monitor>
  nextAt: number
  lastProbe?: { at: number; checked: number; alerts: number; failures: number }
}
let state: State = { cards: {}, nextAt: 0 }
try {
  state = JSON.parse(readFileSync(stateFile, 'utf8'))
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
}
for (const id of Object.keys(state.cards)) if (!ids.includes(Number(id))) delete state.cards[Number(id)]
let retryPlan = 0
let lastScan = 0
let scanError = ''
let scanning = false
const fallback = Array<number>(24).fill(5)
const current = () => slot(state.plan?.minutes ?? fallback, Date.now())

async function planDay(now: number) {
  if (state.plan?.end === midnight(now) || retryPlan > now) return
  try {
    const sales = await client.sales(midnight(now) - 14 * 86400_000)
    state.plan = dailySchedule(sales, ids, now)
    state.nextAt = 0
    retryPlan = 0
    console.log(new Date(now).toISOString(), '今日排班已更新', state.plan.orders, '单')
  } catch {
    retryPlan = now + 5 * 60_000
    console.warn('读取订单失败，沿用上次排班，5 分钟后重试')
  }
}

async function scan(force: boolean) {
  const now = Date.now()
  const before = JSON.stringify(state)
  await planDay(now)
  const scheduled = now >= state.nextAt
  const cards = await client.cards()
  const signal = AbortSignal.timeout(5 * 60_000)
  const failed: number[] = []
  const causes = new Set<string>()
  const results: StockRun['cards'] = []
  const probes = { at: now, checked: 0, alerts: 0, failures: 0 }
  let targets = 0
  for (const id of ids) {
    const card = cards.find(c => c.id === id && c.enabled !== false)
    if (!card || typeof card.data_content !== 'string') {
      if (scheduled || force) { failed.push(id); targets++ }
      continue
    }
    const monitor = state.cards[id] ??= { counts: {}, watches: {} }
    const { added, due, keys } = observe(card, monitor, temporary.has(id), now)
    let cause = force ? '手动' : scheduled ? '排班' : added ? '新增库存' :
      monitor.retry && monitor.retry <= now ? '重试' : ''
    const checked = new Map<string, CdkStatus>()
    if (!cause && due.size) {
      const { alert, failures } = await probe(due, checked, key => queryCdk(key, resource, signal))
      if (alert) { cause = '出库复查异常'; probes.alerts++ }
      probes.failures += failures
      probes.checked += checked.size
    }
    if (!cause) {
      finishChecks(monitor, keys, checked, now, false)
      continue
    }
    targets++
    causes.add(cause)
    try {
      const result = await client.reorderCard(id, resource, signal, checked)
      results.push({ ...result, name: '卡券' })
      delete monitor.retry
      finishChecks(monitor, keys, checked, now, true)
    } catch (err) {
      failed.push(id)
      monitor.retry = Date.now() + 60_000
      if (signal.aborted || err instanceof XianyuUnavailableError) {
        causes.add('连接失败或超时')
        for (const pending of ids.slice(ids.indexOf(id) + 1)) {
          if (state.cards[pending]) state.cards[pending].retry = Date.now() + 60_000
          failed.push(pending)
          targets++
        }
        break
      }
    }
  }
  lastScan = now
  scanError = ids.every(id => cards.some(c => c.id === id && c.enabled !== false && typeof c.data_content === 'string'))
    ? '' : '部分卡券不可读，请检查启用状态、内容及绑定'
  if (scheduled) state.nextAt = current().nextAt
  if (probes.checked || probes.failures) state.lastProbe = probes
  if (JSON.stringify(state) !== before) save(stateFile, state)
  if (!targets) return
  const updated = results.filter(c => c.outcome === 'updated').length
  const quota = results.reduce((n, c) => n + c.quotaKeys, 0)
  const message = '完成 ' + results.length + '/' + targets + ' 张，更新 ' + updated + ' 张，今日次数耗尽 ' + quota + ' 个'
    + (failed.length ? '。未确认卡券 #' + failed.join(', #') : '')
  const run: StockRun = { id: crypto.randomUUID(), scope: 'local', source: 'auto',
    trigger: [...causes].join('、') || '排班', startedAt: new Date(now).toISOString(),
    finishedAt: new Date().toISOString(), status: failed.length ? 'error' : 'success', message, cards: results }
  runs = [run, ...runs].slice(0, 20)
  save(log, runs)
  console.log(run.finishedAt, run.trigger, run.status, message)
}

const server = createServer((req, res) => {
  const reply = (code: number, data: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  if (!/^(127\.0\.0\.1|localhost):9001$/.test(req.headers.host || '')) return reply(403, {})
  if (req.method === 'GET' && req.url === '/v1/status') {
    const watches = Object.values(state.cards).flatMap(card => Object.values(card.watches)).filter(w => w.next <= w.until)
    return reply(200, { interval: current().interval, nextAt: state.nextAt, runs, lastScan, scanError,
      plan: state.plan, retryPlan, lastProbe: state.lastProbe, watching: watches.length,
      nextProbe: watches.length ? Math.min(...watches.map(w => w.next)) : null })
  }
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'" })
    return res.end(readFileSync('/status.html'))
  }
  if (req.method !== 'POST' || (req.url !== '/v1/reorder' && req.url !== '/v1/scan')) return reply(404, {})
  // Docker port forwarding comes from the bridge, never from the container loopback.
  if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.origin || req.headers['x-stock-trigger'] !== 'schedule') return reply(403, {})
  if (scanning) return reply(409, { busy: true })
  scanning = true
  void scan(req.url === '/v1/reorder').then(() => reply(200, { ok: true })).catch(() => {
    scanError = '本轮未完成，请检查闲鱼连接、登录会话和存储'
    reply(503, { ok: false })
  }).finally(() => { scanning = false })
})
server.listen(9001, '0.0.0.0', () => startTrigger('http://127.0.0.1:9001/v1/scan'))
