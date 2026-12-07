import { ref, watch } from 'vue'
import type { Ref } from 'vue'

export type DeskTab = 'purchase' | 'history' | 'cdks' | 'settings'

export function useDeskNavigation(ready: Readonly<Ref<boolean>>) {
  const tab = ref<DeskTab>(ready.value ? 'purchase' : 'settings')
  function navigate(next: DeskTab) {
    if (!ready.value && next !== 'settings') return
    tab.value = next
  }
  watch(ready, value => { if (!value) tab.value = 'settings' }, { flush: 'sync' })
  return { tab, navigate }
}
