import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useShelfQuery } from '../src/composables/useShelfQuery.ts'
import { belongsToSection, defaultShelfQuery, filterMedia, readShelfQuery, writeShelfQuery } from '../src/domain/shelf-query.ts'
import { normalizeMedia, shelfStatuses, statusLabel } from '../src/domain/library.ts'

test('链接仅省略对应字段的默认值，保留搜索词和主题原文', () => {
  assert.deepEqual(writeShelfQuery(defaultShelfQuery), {})
  for (const text of ['all', 'grid', 'curated', '认知 & 决策']) {
    const filters = { ...defaultShelfQuery, query: text, topic: text, view: 'list' as const }
    assert.deepEqual(readShelfQuery(writeShelfQuery(filters)), filters)
  }
  assert.deepEqual(readShelfQuery({ q: ['a', 'b'], kind: 'other', status: 'constructor', sort: 'toString', view: null, demo: 'false' }), defaultShelfQuery)
})

test('每个可保存的状态均可解析为筛选链接，札记计数和列表采用同一条件', () => {
  const items = normalizeMedia({ items: shelfStatuses.map(status => ({
    id: status, kind: 'movie', title: status, status, review: status === 'done' ? '有感想' : '',
  })) })
  for (const item of items) {
    const filters = readShelfQuery({ status: item.status, kind: item.kind })
    assert.equal(filters.status, item.status)
    assert.deepEqual(filterMedia(items, filters), [item])
    assert.ok(statusLabel(item))
  }
  const notes = filterMedia(items, { ...defaultShelfQuery, kind: 'notes' })
  assert.deepEqual(notes, items.filter(item => belongsToSection(item, 'notes')))
  assert.deepEqual(notes.map(item => item.id), ['done'])
})

test('同时更新控件、同页跳转和历史返回均从已生效的路由读取筛选', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ name: 'shelf', path: '/', component: {} }] })
  await router.push('/?q=grid')
  const { filters, update } = useShelfQuery(router)
  await Promise.all([update({ view: 'list' }), update({ status: 'current' })])
  assert.deepEqual(router.currentRoute.value.query, { q: 'grid', view: 'list', status: 'current' })
  await router.push('/?kind=movie&demo=1')
  assert.deepEqual(filters.value, { ...defaultShelfQuery, kind: 'movie', demo: true })
  const back = new Promise<void>(resolve => {
    const stop = router.afterEach(() => { stop(); resolve() })
  })
  router.back()
  await back
  assert.deepEqual(filters.value, { ...defaultShelfQuery, query: 'grid', view: 'list', status: 'current' })
})

test('来回切换示例时只改模式，不清空当前分类、视图和筛选', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ name: 'shelf', path: '/', component: {} }] })
  const query = { kind: 'notes', q: '山月记', sort: 'title', status: 'done', view: 'list' }
  await router.push({ name: 'shelf', query })
  const { update } = useShelfQuery(router)
  await update({ demo: true })
  assert.deepEqual(router.currentRoute.value.query, { ...query, demo: '1' })
  await update({ demo: false })
  assert.deepEqual(router.currentRoute.value.query, query)
})
