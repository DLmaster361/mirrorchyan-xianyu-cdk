import { createServer } from 'node:http'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { XianyuClient, XianyuUnavailableError } from '../src/lib/xianyu'
import { defaultSettings, normalizeBase } from '../src/lib/storage'
import type { StockRun } from '../src/lib/stock-report'
import { slot, startTrigger, validateSchedule } from './trigger'

const auth = '/home/node/session.json'
const log = '/home/node/history.json'
function save(file: string, data: unknown) {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

const table = validateSchedule(JSON.parse(readFileSync('/app/schedule.json', 'utf8')))
const config = JSON.parse(readFileSync('/app/config.json', 'utf8'))
const ids = [...new Set<number>(config.cards)]
const { rid, os = '', arch = '', channel = 'stable' } = config
if (!Array.isArray(config.cards) || !ids.length || ids.some(n => !Number.isSafeInteger(n) || n <= 0)
  || typeof rid !== 'string' || !rid.trim() || ![os, arch, channel].every(v => typeof v === 'string')) {
  throw new Error('请检查目标卡券及资源配置')
}
const xianyuUrl = normalizeBase(config.xianyuUrl)
const session = JSON.parse(readFileSync(auth, 'utf8'))
if (!session.refreshToken || session.xianyuUrl !== xianyuUrl) throw new Error('请为当前闲鱼服务初始化登录会话')
const settings = { ...defaultSettings(), xianyuUrl, refreshToken: session.refreshToken }
const client = new XianyuClient(settings, s => save(auth, { xianyuUrl, refreshToken: s.refreshToken }))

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

async function reorder() {
  const run: StockRun = { id: crypto.randomUUID(), scope: 'local', source: 'auto',
    startedAt: new Date().toISOString(), status: 'running', message: '正在读取库存', cards: [] }
  runs = [run, ...runs].slice(0, 20)
  save(log, runs)
  const signal = AbortSignal.timeout(5 * 60_000)
  const failed: number[] = []
  let reason = '查询失败、库存变动或写入未确认'
  for (const id of ids) {
    run.message = '正在整理卡券 #' + id
    try {
      const result = await client.reorderCard(id, { rid, os, arch, channel }, signal)
      // Do not log user-defined names, keys, URLs, raw server responses or credentials.
      run.cards.push({ ...result, name: '卡券' })
    } catch (err) {
      failed.push(id)
      if (signal.aborted || err instanceof XianyuUnavailableError) {
        reason = signal.aborted ? '本轮超时' : '闲鱼连接或登录失败，请检查服务与会话'
        break
      }
    }
    save(log, runs)
  }
  const updated = run.cards.filter(c => c.outcome === 'updated').length
  const quota = run.cards.reduce((n, c) => n + c.quotaKeys, 0)
  run.status = failed.length ? 'error' : 'success'
  run.message = '完成 ' + run.cards.length + '/' + ids.length + ' 张，更新 ' + updated + ' 张，今日次数耗尽 ' + quota + ' 个'
    + (failed.length ? '。' + reason + ' #' + failed.join(', #') : '')
  run.finishedAt = new Date().toISOString()
  save(log, runs)
  console.log(run.finishedAt, run.status, run.message)
}

let clock: { nextAt: number }
const server = createServer((req, res) => {
  const reply = (code: number, data: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  if (!/^(127\.0\.0\.1|localhost):9001$/.test(req.headers.host || '')) return reply(403, {})
  if (req.method === 'GET' && req.url === '/v1/status') {
    return reply(200, { interval: slot(table, Date.now()).interval, nextAt: clock.nextAt, runs })
  }
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'" })
    return res.end(readFileSync('/status.html'))
  }
  if (req.method !== 'POST' || req.url !== '/v1/reorder') return reply(404, {})
  // Docker port forwarding comes from the bridge, never from the container loopback.
  if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.origin || req.headers['x-stock-trigger'] !== 'schedule') return reply(403, {})
  if (runs[0]?.status === 'running') return reply(409, { busy: true })
  void reorder().catch(() => { console.error('整理记录保存失败'); process.exit(1) })
  reply(202, { id: runs[0].id })
})
server.listen(9001, '0.0.0.0', () => {
  clock = startTrigger(table, 'http://127.0.0.1:9001/v1/reorder', Date.parse(runs[0]?.startedAt || '') || 0)
})
