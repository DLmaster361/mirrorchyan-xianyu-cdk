export type PlanKey = 'monthly' | 'quarterly' | 'annual'
export type CardKind = 'temporary' | 'exclusive'
export type Payment = 'alipay' | 'weixin'
export type Phase = 'waiting' | 'issuing' | 'paid' | 'redeeming' | 'attributing' | 'importing' | 'done' | 'error' | 'paused'

export interface Settings {
  xianyuUrl: string
  accessToken: string
  refreshToken: string
  rid: string
  os: string
  arch: string
  channel: string
  downloadMiB: number
  targets: Record<string, string>
}

export interface Plan {
  plan_id: string
  title: string
  price: string
  original_price: string
}

export interface PlanDetail {
  title: string
  price: string
  alipay_id: string
  weixin_id: string
}

export interface Card {
  id: number
  name: string
  type: string
  enabled: boolean
  data_content?: string
  mirrorchyan_imports?: Record<string, ImportReceipt>
}

export interface ImportReceipt {
  orderId: string
  rows: number
  kind: CardKind
  at: string
}

export interface Snapshot {
  localOnly?: boolean
  xianyuUrl: string
  cardId: number
  cardName: string
  rid: string
  os: string
  arch: string
  channel: string
  downloadMiB: number
  plan: PlanKey
  kind: CardKind
  payment: Payment
}

export interface Batch {
  id: string
  // Absent for older tasks that must continue one order at a time.
  confirmedRid?: string
  total: number
  snapshot: Snapshot
  status: 'running' | 'paused' | 'done' | 'stopped'
}

export interface BulkItem {
  cdk: string
  expiresAt: string
  blocked: boolean
  transferred: boolean
}

export interface Order {
  id: string
  batchId?: string
  createdAt: string
  amount: number // Official order amount, in fen (100 fen = 1 yuan).
  title: string
  payUrl: string
  phase: Phase
  snapshot: Snapshot
  bulk?: {
    count: number
    confirmedRid: string
    items: BulkItem[]
    submittedAt?: number
    attributedAt?: string
    importedIndexes?: number[]
    skipped?: number
  }
  cdk?: string
  expiresAt?: string
  paidAt?: string
  rewardAcknowledged?: boolean
  redeemedAt?: string
  downloadedBytes?: number
  importedAt?: string
  completedAt?: string
  importIssue?: 'unavailable' | 'uncertain'
  error?: string
  events: { at: string; text: string }[]
}

export const PLAN_LABELS: Record<PlanKey, string> = { monthly: '月卡', quarterly: '季卡', annual: '年卡' }
export const KIND_LABELS: Record<CardKind, string> = { temporary: '临时', exclusive: '独享' }
export const PHASE_LABELS: Record<Phase, string> = {
  waiting: '等待付款', issuing: '发码中', paid: '已付款', redeeming: '首次下载中', attributing: '确认分成中', importing: '录入卡券中',
  done: '已完成', error: '需要处理', paused: '已暂停',
}
export const MIB = 1024 * 1024
export const targetKey = (plan: PlanKey, kind: CardKind) => `${plan}:${kind}`
