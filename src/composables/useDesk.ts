import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { Batch, Card, CardKind, Order, Payment, Plan, PlanKey, Snapshot } from '../types'
import { targetKey } from '../types'
import { defaultSettings, normalizeBase, persistBatch, persistOrders, persistSettings, readBatch, readOrders, readSettings } from '../lib/storage'
import { createPayment, loadPlan, loadPlans, preflightResource, queryPayment, redeem } from '../lib/mirror'
import { XianyuClient, XianyuUnavailableError } from '../lib/xianyu'
import { isComplete } from '../lib/cdks'
import { configurationError } from '../lib/configuration'
import { trackOrder } from '../lib/telemetry'
import { persistStockRuns, readStockRuns, STOCK_LOG_KEY, type StockRun } from '../lib/stock-report'

export function useDesk() {
  const notice = ref('')
  const storageError = ref('')
  const settings = reactive(defaultSettings())
  const orders = ref<Order[]>([])
  const batch = ref<Batch | null>(null)
  try {
    Object.assign(settings, readSettings())
    orders.value = readOrders()
    batch.value = readBatch()
    if (batch.value?.status === 'paused') {
      for (const order of orders.value) {
        if (order.batchId === batch.value.id && !isComplete(order) && order.phase !== 'error') order.phase = 'paused'
      }
    }
  }
  catch (error) { storageError.value = error instanceof Error ? error.message : '无法读取浏览器本地数据' }
  const cards = ref<Card[]>([])
  const plans = ref<Plan[]>([])
  const plan = ref<PlanKey>('monthly')
  const kind = ref<CardKind>('temporary')
  const payment = ref<Payment>('alipay')
  const repeatCount = ref(batch.value?.total || 1)
  const selectedOrderId = ref(orders.value[0]?.id || '')
  const busy = ref(false)
  const connecting = ref(false)
  const plansLoading = ref(false)
  const connected = ref(false)
  const connectionError = ref('')
  const connectionLabel = computed(() => connecting.value ? '连接中' : connected.value ? '已连接' : !settings.xianyuUrl.trim() ? '未配置' : connectionError.value ? '连接失败' : '未连接')
  const progress = ref(0)
  const configError = computed(() => configurationError(settings))
  const configReady = computed(() => !configError.value)
  const paymentRefreshVersion = ref(0)
  const active = computed(() => orders.value.find(order => order.id === selectedOrderId.value))
  const batchOrders = computed(() => batch.value ? orders.value.filter(order => order.batchId === batch.value!.id) : [])
  const batchCompleted = computed(() => batchOrders.value.filter(isComplete).length)
  const batchRunning = computed(() => batch.value?.status === 'running')
  const batchPending = computed(() => !!batch.value && ['running', 'paused'].includes(batch.value.status))
  const workflowLocked = computed(() => busy.value || batchRunning.value)
  const target = computed({
    get: () => settings.targets[targetKey(plan.value, kind.value)] || '',
    set: value => { settings.targets[targetKey(plan.value, kind.value)] = value },
  })
  const selectedPlan = computed(() => plans.value.find(item => item.plan_id === `gametools_${plan.value}`))
  const selectedCard = computed(() => cards.value.find(card => card.id === Number(target.value)))
  const localOnly = computed(() => !settings.xianyuUrl.trim() || !connected.value || !selectedCard.value)
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pollingStarted = 0
  let disposed = false
  let connectionAttempt = 0
  let connectionPending: Promise<void> | undefined
  let stockTimer: ReturnType<typeof setTimeout> | undefined
  let stockController: AbortController | undefined
  const sortingStock = ref(false)
  const stockRuns = ref<StockRun[]>(readStockRuns(settings.xianyuUrl, true))
  const stockNextAt = ref<number | null>(null)
  const stockProgress = ref('')
  const stockLogError = ref('')
  const stockInterval = 10 * 60 * 1000

  function save() {
    if (storageError.value) throw new Error(storageError.value)
    try { persistSettings(settings); persistOrders(orders.value); persistBatch(batch.value) }
    catch { storageError.value = '浏览器存储失败，请释放空间或退出隐私模式；已停止后续操作'; throw new Error(storageError.value) }
  }

  watch(settings, () => { if (!storageError.value) { try { save() } catch {} } }, { deep: true })
  watch(() => settings.xianyuUrl, () => {
    stockController?.abort()
    connectionAttempt++
    connected.value = false
    cards.value = []
    connectionError.value = ''
    stockRuns.value = readStockRuns(settings.xianyuUrl)
  }, { flush: 'sync' })
  watch(() => [settings.rid, settings.os, settings.arch, settings.channel, JSON.stringify(settings.targets)], () => {
    stockController?.abort()
  }, { flush: 'sync' })

  function scheduleStockSort() {
    clearTimeout(stockTimer)
    stockNextAt.value = null
    if (disposed || !connected.value) return
    stockNextAt.value = Date.now() + stockInterval
    stockTimer = setTimeout(async () => {
      stockNextAt.value = null
      try { await reorderStock() }
      finally { scheduleStockSort() }
    }, stockInterval)
  }

  watch(connected, value => {
    if (!value) stockController?.abort()
    scheduleStockSort()
  }, { flush: 'sync' })

  function saveStockLog() {
    try { persistStockRuns(stockRuns.value); stockLogError.value = '' }
    catch { stockLogError.value = '整理记录未能保存，刷新后可能丢失' }
  }

  function stockSkipReason(): string {
    if (!connected.value) return '闲鱼未连接'
    if (connecting.value) return '正在连接闲鱼'
    if (sortingStock.value) return '上一轮整理仍在执行'
    if (batchRunning.value) return '补货任务运行中'
    if (busy.value) return '其他操作正在执行'
    if (storageError.value) return '本地数据状态异常，请刷新页面'
    if (!configReady.value) return configError.value
    if (!navigator.locks) return '浏览器不支持操作锁'
    if (active.value && ['waiting', 'paid', 'redeeming', 'importing'].includes(active.value.phase)) return '当前订单尚未完成，请先处理或暂停'
    if (!Object.values(settings.targets).some(value => Number.isSafeInteger(Number(value)) && Number(value) > 0)) return '未绑定录入目标卡券'
    return ''
  }

  async function reorderStock(source: 'auto' | 'manual' = 'auto') {
    if (disposed || sortingStock.value) return
    const run = reactive<StockRun>({ id: crypto.randomUUID(), scope: settings.xianyuUrl, source,
      startedAt: new Date().toISOString(), status: 'running', message: '等待操作锁', cards: [] })
    stockRuns.value = [run, ...stockRuns.value].slice(0, 20)
    const finish = (status: StockRun['status'], message: string) => {
      run.status = status; run.message = message; run.finishedAt = new Date().toISOString()
      // Address changes must not write the old system's run into the new scope.
      if (run.scope === settings.xianyuUrl) saveStockLog()
    }
    const reason = stockSkipReason()
    if (reason) { finish('skipped', reason); return }
    saveStockLog()
    // Share the order lock across tabs; a busy tab skips this cycle without queuing.
    await navigator.locks.request('mirror-desk:workflow', { ifAvailable: true }, async lock => {
      if (!lock) { finish('skipped', '另一个标签页正在操作库存'); return }
      if (disposed) return
      const reason = stockSkipReason()
      if (reason) { finish('skipped', reason); return }
      const ids = [...new Set(Object.values(settings.targets).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
      sortingStock.value = true
      busy.value = true
      stockController = new AbortController()
      const signal = stockController.signal
      const resource = { rid: settings.rid.trim(), os: settings.os.trim(), arch: settings.arch.trim(), channel: settings.channel }
      try {
        const client = new XianyuClient(settings)
        for (const id of ids) {
          signal.throwIfAborted()
          const label = `${cards.value.find(card => card.id === id)?.name || '卡券'} #${id}`
          stockProgress.value = `${run.cards.length + 1}/${ids.length} · ${label}`
          const result = await client.reorderCard(id, resource, signal, checked => {
            stockProgress.value = `${run.cards.length + 1}/${ids.length} · ${label} · 已查 ${checked} 个 CDK`
          })
          run.cards.push(result)
          run.message = `已检查 ${run.cards.length}/${ids.length} 张卡券`
          saveStockLog()
        }
        const updated = run.cards.filter(card => card.outcome === 'updated').length
        const limited = run.cards.filter(card => card.quotaKeys > 0).length
        finish('success', `已检查 ${run.cards.length} 张，更新 ${updated} 张，${run.cards.length - updated} 张无需变更；${limited} 张含今日次数耗尽的 CDK`)
      } catch (error) {
        finish(signal.aborted ? 'aborted' : 'error', signal.aborted ? '整理已中止，下轮重新读取库存' : `${stockProgress.value}：${error instanceof Error ? error.message : '请稍后重试'}`)
        if (!disposed && !signal.aborted) {
          notice.value = `卡券自动排序未完成：${error instanceof Error ? error.message : '请稍后重试'}`
          if (error instanceof XianyuUnavailableError) {
            connected.value = false
            connectionError.value = error.message
          }
        }
      } finally { busy.value = false; sortingStock.value = false; stockController = undefined; stockProgress.value = '' }
    }).catch(() => {
      if (!disposed) finish('error', '无法获取浏览器操作锁')
    })
  }

  async function runStockSort(source: 'auto' | 'manual') {
    if (sortingStock.value) return
    clearTimeout(stockTimer)
    stockNextAt.value = null
    try { await reorderStock(source) }
    finally { scheduleStockSort() }
  }
  async function sortStockNow() { await runStockSort('manual') }

  function record(order: Order, text: string) {
    order.events.push({ at: new Date().toISOString(), text })
    save()
  }

  function fail(order: Order | undefined, error: unknown) {
    const message = error instanceof Error ? error.message : '操作失败，请重试'
    notice.value = message
    if (batchRunning.value) batch.value!.status = 'paused'
    if (order && !disposed) { order.phase = 'error'; order.error = message; try { save() } catch {} }
    else if (!disposed && !storageError.value) { try { save() } catch {} }
  }

  async function refreshPlans() {
    plansLoading.value = true
    try { plans.value = await loadPlans(); notice.value = '' }
    catch (error) { notice.value = error instanceof Error ? error.message : '套餐加载失败' }
    finally { plansLoading.value = false }
  }

  function connect(username = '', password = ''): Promise<void> {
    if (sortingStock.value) return Promise.resolve()
    if (connectionPending) return connectionPending
    const attempt = ++connectionAttempt
    connecting.value = true
    connected.value = false
    cards.value = []
    connectionError.value = ''
    connectionPending = Promise.resolve().then(async () => {
      try {
        if (storageError.value) throw new Error(storageError.value)
        const capture = { ...settings, xianyuUrl: normalizeBase(settings.xianyuUrl) }
        const client = new XianyuClient(capture)
        if (username || password) {
          if (!username || !password) throw new Error('请输入完整的闲鱼系统账号和密码')
          await client.login(username, password)
        }
        if (!capture.accessToken && !capture.refreshToken) throw new Error('请登录闲鱼系统或填写访问令牌')
        const result = await client.cards()
        if (disposed || attempt !== connectionAttempt) return
        settings.xianyuUrl = capture.xianyuUrl
        settings.accessToken = capture.accessToken
        settings.refreshToken = capture.refreshToken
        cards.value = result
        connected.value = true
        save()
      } catch (error) {
        if (!disposed && attempt === connectionAttempt) {
          connected.value = false
          cards.value = []
          connectionError.value = error instanceof Error ? error.message : '连接失败'
        }
      } finally { connecting.value = false; connectionPending = undefined }
    })
    return connectionPending
  }

  onMounted(() => { if (settings.xianyuUrl.trim() && !storageError.value) void connect() })

  function disconnect() {
    if (workflowLocked.value) return
    connectionAttempt++
    settings.accessToken = ''
    settings.refreshToken = ''
    connected.value = false
    connectionError.value = ''
    cards.value = []
    save()
  }

  function snapshot(): Snapshot {
    if (configError.value) throw new Error(configError.value)
    const card = selectedCard.value
    if (!/^[\w-]{1,120}$/.test(settings.rid.trim())) throw new Error('请填写有效的核销 RID')
    if (!Number.isInteger(settings.downloadMiB) || settings.downloadMiB < 1 || settings.downloadMiB > 5) throw new Error('首次下载长度必须为 1–5 MiB')
    return {
      localOnly: localOnly.value,
      xianyuUrl: localOnly.value ? '' : normalizeBase(settings.xianyuUrl),
      cardId: localOnly.value ? 0 : card!.id, cardName: localOnly.value ? '' : card!.name,
      rid: settings.rid.trim(), os: settings.os.trim(), arch: settings.arch.trim(),
      channel: settings.channel.trim() || 'stable', downloadMiB: settings.downloadMiB,
      plan: plan.value, kind: kind.value, payment: payment.value,
    }
  }

  async function withLock(action: () => Promise<void>) {
    if (!navigator.locks) throw new Error('浏览器不支持 Web Locks，请使用最新版 Chrome、Edge 或 Firefox')
    await navigator.locks.request('mirror-desk:workflow', { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('另一个标签页正在处理订单，请回到原标签页操作')
      await action()
    })
  }

  async function startOrder() {
    if (busy.value || connecting.value) return
    if (batchPending.value) { notice.value = '请先继续或结束现有订单的补货任务'; return }
    const unfinished = orders.value.find(order => !isComplete(order) && order.phase !== 'paused')
    if (unfinished) { selectedOrderId.value = unfinished.id; notice.value = '请先完成或暂停现有订单，再创建新订单'; return }
    try {
      if (!Number.isInteger(repeatCount.value) || repeatCount.value < 1 || repeatCount.value > 1000) throw new Error('下单次数必须为 1–1000 的整数')
      const capture = snapshot()
      batch.value = { id: crypto.randomUUID(), total: repeatCount.value, snapshot: capture, status: 'running' }
      save()
      await createNextOrder()
    } catch (error) { fail(undefined, error) }
  }

  async function createNextOrder() {
    const task = batch.value
    if (!task || !batchRunning.value || busy.value || disposed || storageError.value) return
    if (batchOrders.value.some(order => !isComplete(order))) return
    if (batchCompleted.value >= task.total) {
      task.status = 'done'
      notice.value = `补货完成：${batchCompleted.value}/${task.total}`
      save()
      return
    }
    busy.value = true
    notice.value = ''
    controller = new AbortController()
    const signal = controller.signal
    let created: Order | undefined
    try {
      await withLock(async () => {
        const capture = { ...task.snapshot }
        if (!capture.localOnly) {
          if (!settings.xianyuUrl.trim() || !settings.accessToken) {
            capture.localOnly = true
            task.snapshot.localOnly = true
          } else {
            if (normalizeBase(settings.xianyuUrl) !== capture.xianyuUrl) throw new Error('请连接补货任务使用的闲鱼系统地址后继续')
            try { await new XianyuClient(settings).card(capture.cardId, signal) }
            catch (error) {
              if (!(error instanceof XianyuUnavailableError) || signal.aborted) throw error
              capture.localOnly = true
              task.snapshot.localOnly = true
              connected.value = false
              connectionError.value = '闲鱼服务不可用，请重新连接'
            }
          }
        }
        save()
        await preflightResource(capture, signal)
        const detail = await loadPlan(`gametools_${capture.plan}`, signal)
        signal.throwIfAborted()
        const result = await createPayment(detail, capture.payment, signal)
        created = reactive<Order>({
          id: result.custom_order_id, batchId: task.id, createdAt: new Date().toISOString(), amount: Number(result.amount),
          title: result.title || detail.title, payUrl: result.pay_url || '',
          phase: task.status === 'running' && !signal.aborted ? 'waiting' : 'paused', snapshot: capture, events: [],
        })
        orders.value.unshift(created)
        selectedOrderId.value = created.id
        if (task.status === 'running' && !signal.aborted) paymentRefreshVersion.value++
        record(created, '订单已创建，付款后自动继续')
        void trackOrder('order_create', created)
        if (!created.payUrl) throw new Error(result.html ? '官方返回支付页面，但未识别到付款码。订单号已保存，请核对支付响应' : '支付接口未返回付款码或支付页面。订单号已保存，请核对支付响应')
      })
      if (created?.phase === 'waiting' && task.status === 'running') {
        pollingStarted = Date.now()
        schedulePoll()
      }
    } catch (error) { if (!disposed && !signal.aborted) fail(created, error) }
    finally { busy.value = false }
  }

  function schedulePoll() {
    clearTimeout(timer)
    timer = setTimeout(() => { void poll() }, 2000)
  }

  async function poll() {
    const order = active.value
    if (!order || order.phase !== 'waiting' || disposed || busy.value) return
    if (Date.now() - pollingStarted > 40 * 60 * 1000) {
      if (batchRunning.value) batch.value!.status = 'paused'
      order.phase = 'paused'
      record(order, '等待付款超过 40 分钟，已暂停；可恢复查询')
      return
    }
    busy.value = true
    controller = new AbortController()
    const signal = controller.signal
    try {
      const paid = await queryPayment(order.id, signal)
      if (!signal.aborted && batchRunning.value && order.phase === 'waiting') paymentRefreshVersion.value++
      if (paid) {
        const firstConfirmation = !order.paidAt
        order.cdk = paid.cdk
        order.expiresAt = paid.expiresAt
        order.paidAt = new Date().toISOString()
        order.phase = signal.aborted ? 'paused' : 'paid'
        record(order, '官方已确认付款并返回 CDK')
        if (firstConfirmation) void trackOrder('pay_success', order)
      }
    } catch (error) {
      if (!signal.aborted) notice.value = error instanceof Error ? error.message : '付款查询失败，将继续查询'
    } finally { busy.value = false }
    if (order.phase === 'paid') await processOrder(order)
    else if (order.phase === 'waiting' && !disposed) schedulePoll()
  }

  async function processOrder(order: Order) {
    if (busy.value || isComplete(order)) return
    busy.value = true
    notice.value = ''
    controller = new AbortController()
    const signal = controller.signal
    try {
      await withLock(async () => {
        save()
        if (!order.cdk) throw new Error('订单尚未返回 CDK')
        if (!order.rewardAcknowledged) {
          order.rewardAcknowledged = true
          record(order, '已自动完成时长展示步骤：官方当前已含 1 天，无额外抽奖请求')
        }
        if (!order.redeemedAt) {
          order.phase = 'redeeming'
          record(order, `开始对 ${order.snapshot.rid} 首次下载，目标 ${order.snapshot.downloadMiB} MiB`)
          order.downloadedBytes = await redeem(order, signal, (bytes, total) => { progress.value = bytes / total })
          order.redeemedAt = new Date().toISOString()
          record(order, '资源数据下载完成，首次下载请求已触发')
        }
        signal.throwIfAborted()
        let skipImport = order.snapshot.localOnly || !settings.xianyuUrl.trim() || !settings.accessToken
        if (!skipImport) {
          order.phase = 'importing'
          record(order, '正在核对并写入闲鱼卡券库存')
          try {
            const result = await new XianyuClient(settings).importCdk(order, signal)
            order.importedAt = new Date().toISOString()
            record(order, result === 'existing' ? '已核对现有录入凭据，未重复写入' : `录入完成：${order.snapshot.kind === 'temporary' ? '5 行' : '1 行'}，优先可下载，再按剩余有效时间排序`)
          } catch (error) {
            if (!(error instanceof XianyuUnavailableError) || signal.aborted) throw error
            skipImport = true
            order.importIssue = error.uncertain ? 'uncertain' : 'unavailable'
            connected.value = false
            connectionError.value = '闲鱼服务不可用，请重新连接'
          }
        }
        if (skipImport) {
          if (batch.value?.id === order.batchId) batch.value!.snapshot.localOnly = true
          record(order, order.importIssue === 'uncertain'
            ? 'CDK 已保存本地；闲鱼录入响应中断，结果未确认'
            : '已跳过闲鱼录入，CDK 已保存本地')
        }
        order.completedAt = new Date().toISOString()
        order.phase = 'done'
        order.error = undefined
        save()
      })
    } catch (error) {
      if (!disposed && !signal.aborted) fail(order, error)
    } finally { busy.value = false; progress.value = 0 }
    if (!disposed && batchRunning.value && order.batchId === batch.value?.id && isComplete(order)) await createNextOrder()
  }

  function pause() {
    const order = active.value
    if (batchRunning.value) batch.value!.status = 'paused'
    controller?.abort()
    clearTimeout(timer)
    if (order && !isComplete(order)) { order.phase = 'paused'; record(order, '已暂停；不会取消官方支付订单') }
    else save()
  }

  function stopBatch() {
    pause()
    if (batch.value) { batch.value.status = 'stopped'; save() }
  }

  async function resumeBatch() {
    if (!batch.value || !batchPending.value || busy.value || connecting.value || storageError.value) return
    batch.value.status = 'running'
    save()
    const pending = batchOrders.value.find(order => !isComplete(order))
    if (pending) await resume(pending)
    else await createNextOrder()
  }

  async function resume(order = active.value) {
    if (!order || busy.value || connecting.value || isComplete(order)) return
    if (storageError.value) { notice.value = storageError.value; return }
    if (batchRunning.value && order.batchId !== batch.value?.id) return
    if (batchPending.value && order.batchId === batch.value?.id) batch.value!.status = 'running'
    selectedOrderId.value = order.id
    order.error = undefined
    if (order.cdk) await processOrder(order)
    else {
      order.phase = 'waiting'
      pollingStarted = Date.now()
      save()
      await poll()
    }
  }

  function selectOrder(order: Order) {
    if (workflowLocked.value) return
    clearTimeout(timer)
    selectedOrderId.value = order.id
    if (order.phase === 'waiting') { pollingStarted = Date.now(); schedulePoll() }
  }

  onBeforeUnmount(() => { disposed = true; controller?.abort(); stockController?.abort(); clearTimeout(timer); clearTimeout(stockTimer) })
  const onStorage = (event: StorageEvent) => {
    if (event.key === STOCK_LOG_KEY) {
      if (!sortingStock.value) stockRuns.value = readStockRuns(settings.xianyuUrl)
      return
    }
    if (event.key?.startsWith('mirror-desk:')) {
      clearTimeout(timer)
      controller?.abort()
      stockController?.abort()
      if (batchRunning.value) batch.value!.status = 'paused'
      notice.value = '其他标签页更新了本地数据。请刷新当前页面后继续，避免使用旧订单状态'
      storageError.value = notice.value
    }
  }
  window.addEventListener('storage', onStorage)
  const onVisible = () => {
    if (document.visibilityState === 'visible' && stockNextAt.value && Date.now() >= stockNextAt.value && !sortingStock.value) void runStockSort('auto')
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
  onBeforeUnmount(() => {
    window.removeEventListener('storage', onStorage)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
  })

  return {
    settings, orders, cards, plans, plan, kind, payment, active, target, selectedPlan, selectedCard,
    repeatCount, batch, batchCompleted, batchRunning, batchPending, workflowLocked, localOnly,
    configError, configReady, paymentRefreshVersion,
    busy, connecting, connected, connectionError, connectionLabel, plansLoading, progress, notice, storageError,
    refreshPlans, connect, disconnect, startOrder, pause, resume, selectOrder, resumeBatch, stopBatch,
    sortingStock, stockRuns, stockNextAt, stockProgress, stockLogError, sortStockNow,
  }
}
