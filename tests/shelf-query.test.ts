import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useShelfQuery } from '../src/composables/useShelfQuery.ts'
import { belongsToSection, defaultShelfQuery, filterMedia, readShelfQuery, shelfGroups, writeShelfQuery } from '../src/domain/shelf-query.ts'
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

test('全部封面按分类顺序跳过空组，保留总数并按当前排序取前六项', () => {
  const items = normalizeMedia({ items: [
    ...Array.from({ length: 7 }, (_, index) => ({
      id: 'movie-' + index, kind: 'movie', title: '电影', year: String(2000 + index), status: 'done',
    })),
    { id: 'book', kind: 'book', title: '书籍', status: 'unmarked' },
  ] })
  for (const sort of ['yearDesc', 'yearAsc'] as const) {
    const filters = { ...defaultShelfQuery, sort }
    const groups = shelfGroups(filterMedia(items, filters), filters)
    assert.deepEqual(groups.map(group => [group.kind, group.total, group.items.length]), [['book', 1, 1], ['movie', 7, 6]])
    assert.deepEqual(groups[1].items, filterMedia(items, { ...filters, kind: 'movie' }).slice(0, 6))
  }
})

test('搜索、状态、主题、图文视图和单独分类均回退到完整的扁平结果', () => {
  const items = normalizeMedia({ items: Array.from({ length: 7 }, (_, index) => ({
    id: 'tv-' + index, kind: 'tv', title: '剧集', status: 'done', tags: ['科学'],
  })) })
  for (const params of [{ q: '剧' }, { status: 'done' }, { topic: '科学' }, { view: 'list' }, { kind: 'tv' }]) {
    const filters = readShelfQuery(params)
    const filtered = filterMedia(items, filters)
    assert.deepEqual(shelfGroups(filtered, filters), [])
    assert.equal(filtered.length, 7)
  }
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

test('默认按年份从新到旧排序，支持区间年份与旧到新切换，缺年份条目沉底', () => {
  const items = normalizeMedia({
    items: [
      { id: 'old', kind: 'book', title: '活着', status: 'unmarked', year: '1993', tags: [] },
      { id: 'series', kind: 'movie', title: '《复仇者联盟》系列', status: 'unmarked', year: '2012–2019', tags: [] },
      { id: 'mid', kind: 'movie', title: '爱乐之城', status: 'unmarked', year: '2016', tags: [] },
      { id: 'newest', kind: 'movie', title: '蜘蛛侠4：崭新之日', status: 'unmarked', year: '2026', tags: [] },
      { id: 'noyear', kind: 'book', title: '无年份本机书', status: 'unmarked', tags: [] },
    ],
  })
  assert.equal(defaultShelfQuery.sort, 'yearDesc')
  assert.deepEqual(
    filterMedia(items, defaultShelfQuery).map(item => item.id),
    ['newest', 'series', 'mid', 'old', 'noyear'],
  )
  assert.deepEqual(
    filterMedia(items, { ...defaultShelfQuery, sort: 'yearAsc' }).map(item => item.id),
    ['old', 'series', 'mid', 'newest', 'noyear'],
  )
})
