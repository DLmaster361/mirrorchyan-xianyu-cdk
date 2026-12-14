import { createHash } from 'node:crypto'
import type { Card } from '../src/types'
import { stockLines } from '../src/lib/stock'
import type { CdkStatus } from './stock'

const period = 5 * 60_000
export type Watch = { next: number; until: number }
export type Monitor = {
  counts: Record<string, number>
  watches: Record<string, Watch>
  retry?: number
}

export function inventory(card: Card) {
  const keys = new Map<string, string>()
  const counts: Record<string, number> = {}
  for (const row of stockLines(card.data_content || '')) {
    const key = row.trim()
    const hash = createHash('sha256').update(key).digest('hex')
    keys.set(hash, key)
    counts[hash] = (counts[hash] || 0) + 1
  }
  return { keys, counts }
}

export function observe(card: Card, state: Monitor, temporary: boolean, now: number) {
  const { keys, counts } = inventory(card)
  let added = false
  for (const [hash, count] of Object.entries(counts)) {
    const previous = state.counts[hash] || 0
    if (count > previous) added = true
    const kind = card.mirrorchyan_imports?.[hash]?.kind
    if (kind ? kind !== 'temporary' : !temporary) {
      delete state.watches[hash]
    } else if (count < previous) {
      const until = now + 3600_000
      const watch = state.watches[hash]
      if (watch && watch.until >= now) watch.until = until
      else state.watches[hash] = { next: now + period, until }
    }
  }
  state.counts = counts
  const due = new Map<string, string>()
  for (const [hash, watch] of Object.entries(state.watches)) {
    const key = keys.get(hash)
    if (!key || now > watch.until + 3000) delete state.watches[hash]
    else if (now >= watch.next) due.set(hash, key)
  }
  return { added, due, keys }
}

// A full sort can satisfy a due probe. Only retire unavailable keys after a successful refresh.
export function finishChecks(state: Monitor, keys: Map<string, string>, checked: Map<string, CdkStatus>, now: number, sorted: boolean) {
  for (const [hash, watch] of Object.entries(state.watches)) {
    const status = checked.get(keys.get(hash)!)
    if (sorted && status && (!status.available || !status.downloadAvailable)) {
      delete state.watches[hash]
    } else if (watch.next <= now) {
      watch.next += period * (1 + Math.floor((now - watch.next) / period))
      if (now >= watch.until) delete state.watches[hash]
    }
  }
}

export async function probe(due: Map<string, string>, checked: Map<string, CdkStatus>, query: (key: string) => Promise<CdkStatus>) {
  let failures = 0
  for (const key of due.values()) {
    try {
      const status = await query(key)
      checked.set(key, status)
      if (!status.available || !status.downloadAvailable) return { alert: true, failures }
    } catch { failures++ }
  }
  return { alert: false, failures }
}
