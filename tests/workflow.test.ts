import { createRenderer, defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesk } from '../src/composables/useDesk'
import { defaultSettings, ORDERS_KEY, SETTINGS_KEY } from '../src/lib/storage'
import { MIB } from '../src/types'

const mocks = vi.hoisted(() => ({
  createPayment: vi.fn(), loadPlan: vi.fn(), loadPlans: vi.fn(), preflightResource: vi.fn(), queryPayment: vi.fn(), redeem: vi.fn(),
  cards: vi.fn(), card: vi.fn(), importCdk: vi.fn(), login: vi.fn(),
}))
vi.mock('../src/lib/mirror', () => mocks)
vi.mock('../src/lib/xianyu', () => ({ XianyuClient: class {
  cards = mocks.cards
  card = mocks.card
  importCdk = mocks.importCdk
  login = mocks.login
} }))

const renderer = createRenderer({
  patchProp() {}, insert() {}, remove() {}, createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null,
})
let unmount: (() => void) | undefined
let stored: Map<string, string>

function mountDesk() {
  let desk!: ReturnType<typeof useDesk>
  const app = renderer.createApp(defineComponent({ setup() { desk = useDesk(); return () => null } }))
  app.mount({})
  unmount = () => app.unmount()
  return desk
}

async function readyDesk() {
  const desk = mountDesk()
  await desk.connect()
  await desk.refreshPlans()
  return desk
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  const settings = { ...defaultSettings(), xianyuUrl: 'https://xianyu.example.com', accessToken: 'jwt', rid: 'Example', targets: { 'monthly:temporary': '7' } }
  stored = new Map([[SETTINGS_KEY, JSON.stringify(settings)]])
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } })
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, callback: (lock: object) => Promise<void>) => callback({}) } })
  mocks.cards.mockResolvedValue([{ id: 7, name: '临时月卡', type: 'data', enabled: true }])
  mocks.card.mockResolvedValue({ id: 7, name: '临时月卡', type: 'data', enabled: true, data_content: '' })
  mocks.loadPlans.mockResolvedValue([{ plan_id: 'gametools_monthly', title: '月卡', price: '6.9' }])
  mocks.loadPlan.mockResolvedValue({ title: '月卡', price: '6.9', alipay_id: 'alipay_monthly', weixin_id: 'weixin_monthly' })
  mocks.createPayment.mockResolvedValue({ custom_order_id: 'order-1', pay_url: 'https://pay.example.com/code', amount: 6.9, title: '月卡' })
  mocks.preflightResource.mockResolvedValue(undefined)
  mocks.queryPayment.mockResolvedValue({ cdk: 'abcdefghijklmnopqrstuvwx', expiresAt: '2027-01-07T00:00:00Z' })
  mocks.redeem.mockResolvedValue(2 * MIB)
  mocks.importCdk.mockResolvedValue('inserted')
})
afterEach(() => { unmount?.(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('购买到入库流程', () => {
  it('只有付款确认、时长步骤与首次下载完成后才录入', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    expect(desk.active.value?.phase).toBe('waiting')
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('done')
    expect(desk.active.value?.rewardAcknowledged).toBe(true)
    expect(desk.active.value?.redeemedAt).toBeTruthy()
    expect(desk.active.value?.importedAt).toBeTruthy()
    expect(mocks.redeem.mock.invocationCallOrder[0]).toBeLessThan(mocks.importCdk.mock.invocationCallOrder[0])
    const persisted = JSON.parse(stored.get(ORDERS_KEY)!)
    expect(persisted[0].phase).toBe('done')
  })
  it('未付款会继续查询，绝不核销或入库', async () => {
    mocks.queryPayment.mockResolvedValue(null)
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(6000)
    expect(mocks.queryPayment).toHaveBeenCalledTimes(3)
    expect(mocks.redeem).not.toHaveBeenCalled()
    expect(mocks.importCdk).not.toHaveBeenCalled()
    desk.pause()
    await vi.advanceTimersByTimeAsync(4000)
    expect(mocks.queryPayment).toHaveBeenCalledTimes(3)
  })
  it('下载失败不入库，保留付款后的 CDK 等待重试', async () => {
    mocks.redeem.mockRejectedValue(new Error('下载中断'))
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('error')
    expect(desk.active.value?.cdk).toBeTruthy()
    expect(desk.active.value?.redeemedAt).toBeUndefined()
    expect(mocks.importCdk).not.toHaveBeenCalled()
  })
  it('入库失败后恢复跳过已经完成的首次下载', async () => {
    mocks.importCdk.mockRejectedValueOnce(new Error('闲鱼连接失败')).mockResolvedValueOnce('inserted')
    const desk = await readyDesk()
    await desk.startOrder()
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.phase).toBe('error')
    expect(desk.active.value?.redeemedAt).toBeTruthy()
    await desk.resume()
    expect(desk.active.value?.phase).toBe('done')
    expect(mocks.redeem).toHaveBeenCalledTimes(1)
    expect(mocks.importCdk).toHaveBeenCalledTimes(2)
  })
  it('创建订单后修改设置不会改变该订单的 RID 和卡券目标', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    desk.settings.rid = 'Other'
    desk.target.value = '99'
    desk.kind.value = 'exclusive'
    await vi.advanceTimersByTimeAsync(2000)
    expect(desk.active.value?.snapshot.rid).toBe('Example')
    expect(desk.active.value?.snapshot.cardId).toBe(7)
    expect(desk.active.value?.snapshot.kind).toBe('temporary')
  })
  it('RID 预检失败不会创建付费订单', async () => {
    mocks.preflightResource.mockRejectedValue(new Error('平台不存在'))
    const desk = await readyDesk()
    await desk.startOrder()
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(desk.orders.value).toHaveLength(0)
    expect(desk.notice.value).toContain('平台不存在')
  })
  it('未完成订单会阻止意外重复创建订单', async () => {
    const desk = await readyDesk()
    await desk.startOrder()
    await desk.startOrder()
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
    expect(desk.notice.value).toContain('现有订单')
  })
})
