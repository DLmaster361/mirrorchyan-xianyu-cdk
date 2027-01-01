import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { Card, CardKind, Order, Payment, Plan, PlanKey, Snapshot } from '../types'
import { targetKey } from '../types'
import { defaultSettings, normalizeBase, persistOrders, persistSettings, readOrders, readSettings } from '../lib/storage'
import { BulkMismatch, validQuantity, usableIndexes } from '../lib/bulk'
import { checkInBulk, preflightProject, createPayment, loadPlan, loadPlans, preflightResource, queryPayment, redeem } from '../lib/mirror'
import { XianyuClient, XianyuUnavailableError } from '../lib/xianyu'
import { isComplete } from '../lib/cdks'
import { configurationError } from '../lib/configuration'
import { trackOrder } from '../lib/telemetry'

export function useDesk() {
  const notice = ref('')
  const storageError = ref('')
  const settings = reactive(defaultSettings())
  const orders = ref<Order[]>([])
  try {
    Object.assign(settings, readSettings())
    orders.value = readOrders()
  }
  catch (error) { storageError.value = error instanceof Error ? error.message : '无法读取浏览器本地数据' }
  const cards = ref<Card[]>([])
  const plans = ref<Plan[]>([])
  const plan = ref<PlanKey>('monthly')
  const kind = ref<CardKind>('temporary')
  const payment = ref<Payment>('alipay')
  const quantity = ref(1)
  const selectedOrderId = ref('')
  const running = ref(false)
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
  const workflowLocked = computed(() => busy.value || running.value)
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
  function save() {
    if (storageError.value) throw new Error(storageError.value)
    try { persistSettings(settings); persistOrders(orders.value) }
    catch { storageError.value = '浏览器存储失败，请释放空间或退出隐私模式；已停止后续操作'; throw new Error(storageError.value) }
  }

  watch(settings, () => { if (!storageError.value) { try { save() } catch {} } }, { deep: true })
  watch(() => settings.xianyuUrl, () => {
    connectionAttempt++
    connected.value = false
    cards.value = []
    connectionError.value = ''
  }, { flush: 'sync' })
  function record(order: Order, text: string) {
    order.events.push({ at: new Date().toISOString(), text })
    save()
  }

  function fail(order: Order | undefined, error: unknown) {
    const message = error instanceof Error ? error.message : '操作失败，请重试'
    notice.value = message
    running.value = false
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
    if (!/^[\w-]{1,120}$/.test(settings.rid.trim())) throw new Error('请填写有效的资源 RID')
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
    if (workflowLocked.value || connecting.value || disposed || storageError.value) return
    const count = quantity.value
    if (!validQuantity(count)) { notice.value = '购买数量必须为 1–200 的整数'; return }
    selectedOrderId.value = ''
    running.value = true
    busy.value = true
    notice.value = ''
    controller = new AbortController()
    const signal = controller.signal
    let created: Order | undefined
    try {
      const capture = snapshot()
      await withLock(async () => {
        signal.throwIfAborted()
        if (!capture.localOnly) {
          if (!settings.xianyuUrl.trim() || !settings.accessToken) {
            capture.localOnly = true
          } else {
            if (normalizeBase(settings.xianyuUrl) !== capture.xianyuUrl) throw new Error('请连接补货任务使用的闲鱼系统地址后继续')
            try { await new XianyuClient(settings).card(capture.cardId, signal) }
            catch (error) {
              if (!(error instanceof XianyuUnavailableError) || signal.aborted) throw error
              capture.localOnly = true
              connected.value = false
              connectionError.value = '闲鱼服务不可用，请重新连接'
            }
          }
        }
        signal.throwIfAborted()
        save()
        if (count > 1) await preflightProject(capture.rid, signal)
        else await preflightResource(capture, signal)
        signal.throwIfAborted()
        const detail = await loadPlan(`gametools_${capture.plan}`, signal)
        signal.throwIfAborted()
        const result = await createPayment(detail, capture.payment, signal, count)
        if (orders.value.some(o => o.id === result.custom_order_id)) throw new Error('官方返回了已有订单号，已停止以避免重复付款')
        created = reactive<Order>({
          id: result.custom_order_id, createdAt: new Date().toISOString(), amount: Number(result.amount),
          bulk: count > 1 ? { count, items: [] } : undefined,
          title: result.title || detail.title, payUrl: result.pay_url || '',
          phase: signal.aborted ? 'interrupted' : 'waiting', snapshot: capture, events: [],
        })
        orders.value.unshift(created)
        selectedOrderId.value = created.id
        if (!signal.aborted) paymentRefreshVersion.value++
        record(created, signal.aborted ? '订单已创建，处理已中断' : '订单已创建，等待付款')
        void trackOrder(created.bulk ? 'bulk_order_create' : 'order_create', created)
        if (!created.payUrl) throw new Error(result.html ? '官方返回支付页面，但未识别到付款码。订单号已保存，请核对支付响应' : '支付接口未返回付款码或支付页面。订单号已保存，请核对支付响应')
      })
      if (created?.phase === 'waiting' && !signal.aborted) {
        pollingStarted = Date.now()
        schedulePoll()
      }
    } catch (error) { if (!disposed && !signal.aborted) fail(created, error) }
    finally { busy.value = false }
  }

  function schedulePoll() {
    clearTimeout(timer)
    timer = setTimeout(() => { void poll() }, active.value?.phase === 'issuing' ? 2500 : 2000)
  }

  async function poll() {
    const order = active.value
    if (!running.value || !order || !['waiting', 'issuing'].includes(order.phase) || disposed || busy.value) return
    if (Date.now() - pollingStarted > (order.paidAt ? 2 : 40) * 60 * 1000) {
      fail(order, new Error(order.paidAt ? '已付款，发码尚未完成，请稍后在本地订单中重试' : '等待付款超过 40 分钟，已停止查询'))
      return
    }
    busy.value = true
    controller = new AbortController()
    const signal = controller.signal
    try {
      const bulk = order.bulk
      const paid = bulk ? await queryPayment(order.id, signal, bulk.count) : await queryPayment(order.id, signal)
      if (signal.aborted || disposed) return
      notice.value = ''
      if (paid) {
        const firstConfirmation = !order.paidAt
        if (bulk) {
          if (!paid.items) throw new BulkMismatch('未收到批量发码结果')
          const keys = new Set(paid.items.map(item => item.cdk))
          if (bulk.items.some(item => !keys.has(item.cdk))) throw new BulkMismatch('官方发码列表发生变化，已保留原记录，请核对订单')
          const progressed = paid.items.length > bulk.items.length
          bulk.items = paid.items
          order.payUrl = ''
          order.phase = bulk.items.length < bulk.count ? 'issuing' : 'paid'
          if (firstConfirmation) pollingStarted = Date.now()
          order.paidAt ??= new Date().toISOString()
          if (firstConfirmation || progressed) record(order, `已付款，已发码 ${bulk.items.length}/${bulk.count}`)
          else save()
        } else {
          order.cdk = paid.cdk
          order.expiresAt = paid.expiresAt
          order.paidAt = new Date().toISOString()
          order.phase = 'paid'
          record(order, '官方已确认付款并返回 CDK')
        }
        if (firstConfirmation) void trackOrder(bulk ? 'bulk_pay_success' : 'pay_success', order)
      } else if (order.phase === 'waiting') paymentRefreshVersion.value++
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof BulkMismatch || storageError.value) { fail(order, error); return }
        notice.value = error instanceof Error ? error.message : '付款查询失败，将继续查询'
      }
    } finally { busy.value = false }
    if (order.phase === 'paid' && !signal.aborted && !disposed) await processOrder(order)
    else if (['waiting', 'issuing'].includes(order.phase) && !disposed && !signal.aborted) schedulePoll()
  }

  async function attributeBulk(order: Order, signal: AbortSignal) {
    const bulk = order.bulk!
    if (bulk.items.length !== bulk.count || !order.paidAt) {
      throw new Error('批量订单尚未付款或发码未完成')
    }
    if (!usableIndexes(order).length) throw new Error('本批没有可用的 CDK，请核对官方订单')
    if (bulk.attributedAt) return
    if (bulk.submittedAt !== undefined) {
      const seconds = Math.ceil((bulk.submittedAt + 20_000 - Date.now()) / 1000)
      if (seconds > 0) throw new Error(`请在 ${seconds} 秒后继续确认原订单的分成`)
    }
    order.phase = 'attributing'
    bulk.submittedAt = Date.now()
    record(order, `提交本批分成归属至 ${order.snapshot.rid}`)
    await checkInBulk(order, signal)
    bulk.attributedAt = new Date().toISOString()
    record(order, '官方已确认分成处理完成')
  }

  async function processOrder(order: Order) {
    if (!running.value || busy.value || isComplete(order)) return
    busy.value = true
    notice.value = ''
    controller = new AbortController()
    const signal = controller.signal
    try {
      await withLock(async () => {
        save()
        signal.throwIfAborted()
        if (order.bulk) await attributeBulk(order, signal)
        else {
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
        }
        signal.throwIfAborted()
        const indexes = usableIndexes(order)
        if (order.bulk) {
          if (!indexes.length) throw new Error('本批没有可用的 CDK，请核对官方订单')
          order.bulk.skipped = order.bulk.count - indexes.length
        }
        let skipImport = order.snapshot.localOnly || !settings.xianyuUrl.trim() || !settings.accessToken
        if (!skipImport) {
          order.phase = 'importing'
          record(order, '正在核对并写入闲鱼卡券库存')
          try {
            const result = await new XianyuClient(settings).importCdk(order, signal, indexes)
            if (order.bulk) order.bulk.importedIndexes = indexes
            order.importIssue = undefined
            order.importedAt = new Date().toISOString()
            const completion = order.bulk
              ? `已确认录入 ${indexes.length} 张，跳过 ${order.bulk.count - indexes.length} 张不可用 CDK`
              : `录入完成：${order.snapshot.kind === 'temporary' ? 5 : 1} 行，已追加到末尾`
            record(order, result === 'existing' ? '已核对现有录入凭据，未重复写入' : completion)
          } catch (error) {
            if (!(error instanceof XianyuUnavailableError) || signal.aborted) throw error
            skipImport = true
            if (order.importIssue !== 'uncertain') order.importIssue = error.uncertain ? 'uncertain' : 'unavailable'
            connected.value = false
            connectionError.value = '闲鱼服务不可用，请重新连接'
          }
        }
        if (skipImport) {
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
    } finally { busy.value = false; running.value = false; progress.value = 0 }
  }

  function interrupt() {
    if (!running.value) return
    running.value = false
    clearTimeout(timer)
    controller?.abort()
    notice.value = ''
    const order = active.value
    if (order && !isComplete(order)) {
      if (order.phase === 'importing') order.importIssue = 'uncertain'
      order.phase = 'interrupted'
      try { record(order, '已中断本地处理，官方订单仍保留') }
      catch (error) { fail(order, error) }
    }
  }

  // Only an explicit action in order history can start processing an existing order.
  // This path never calls the checkout endpoint.
  async function openOrder(order: Order) {
    if (workflowLocked.value || connecting.value || storageError.value || disposed) return
    selectedOrderId.value = order.id
    notice.value = ''
    if (isComplete(order)) return
    plan.value = order.snapshot.plan
    kind.value = order.snapshot.kind
    payment.value = order.snapshot.payment
    quantity.value = order.bulk?.count ?? 1
    running.value = true
    order.error = undefined
    if (!order.bulk && order.cdk) {
      order.phase = 'paid'
      await processOrder(order)
      return
    }
    order.phase = order.bulk && order.paidAt ? 'issuing' : 'waiting'
    pollingStarted = Date.now()
    try { save(); await poll() }
    catch (error) { fail(order, error) }
  }

  onBeforeUnmount(() => { disposed = true; controller?.abort(); clearTimeout(timer) })
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith('mirror-desk:')) {
      clearTimeout(timer)
      controller?.abort()
      running.value = false
      if (active.value && !isComplete(active.value)) active.value.phase = 'interrupted'
      notice.value = '其他标签页更新了本地数据。请刷新当前页面后继续，避免使用旧订单状态'
      storageError.value = notice.value
    }
  }
  window.addEventListener('storage', onStorage)
  onBeforeUnmount(() => window.removeEventListener('storage', onStorage))

  return {
    settings, orders, cards, plans, plan, kind, payment, active, target, selectedPlan, selectedCard,
    quantity, running, workflowLocked, localOnly,
    configError, configReady, paymentRefreshVersion,
    busy, connecting, connected, connectionError, connectionLabel, plansLoading, progress, notice, storageError,
    refreshPlans, connect, disconnect, startOrder, interrupt, openOrder,
  }
}
