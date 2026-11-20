import { computed } from 'vue'
import type { Router } from 'vue-router'
import { readShelfQuery, writeShelfQuery } from '../domain/shelf-query.ts'
import type { ShelfQuery } from '../domain/shelf-query.ts'

export function useShelfQuery(router: Router) {
  const route = router.currentRoute
  const filters = computed(() => readShelfQuery(route.value.query))
  let pending: { from: typeof route.value; next: ShelfQuery } | undefined

  async function update(changes: Partial<ShelfQuery>) {
    const from = route.value
    // Two controls can change before the first router.replace has settled.
    const next = { ...(pending?.from === from ? pending.next : filters.value), ...changes }
    pending = { from, next }
    try {
      await router.replace({ name: 'shelf', query: writeShelfQuery(next) })
    } finally {
      if (pending?.next === next) pending = undefined
    }
  }
  return { filters, update }
}
