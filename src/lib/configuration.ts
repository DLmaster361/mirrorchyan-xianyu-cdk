import type { Settings } from '../types'
import { normalizeBase } from './storage'

export function configurationError(settings: Settings): string {
  if (!/^[\w-]{1,120}$/.test(settings.rid.trim())) return '请填写有效的资源 RID'
  for (const [label, value] of [['OS', settings.os], ['Arch', settings.arch]] as const) {
    if (value.trim() && !/^[\w-]{1,40}$/.test(value.trim())) return `${label} 格式无效`
  }
  if (!['stable', 'beta', 'alpha'].includes(settings.channel)) return '请选择更新通道'
  if (!Number.isInteger(settings.downloadMiB) || settings.downloadMiB < 1 || settings.downloadMiB > 5) return '首次下载长度必须为 1–5 MiB'
  if (settings.xianyuUrl.trim()) {
    try { normalizeBase(settings.xianyuUrl) } catch { return '请填写有效的闲鱼系统 HTTP(S) 根地址，或留空仅保存 CDK' }
  }
  return ''
}
