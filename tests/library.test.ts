import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createUserEntry, mergeShelfCollection, normalizeMedia, privateBookEntryId } from '../src/domain/library.ts'
import { filterMedia } from '../src/domain/shelf-query.ts'
import { validateFileHeader } from '../src/domain/ebook-file.ts'
import type { PrivateBook } from '../src/domain/ebook-file.ts'
import { createBookCatalog, filterBookEditions, preferredCopy } from '../src/domain/book-display.ts'
import { dailySpotlight, nextSpotlightDelay, spotlightDate } from '../src/domain/spotlight.ts'
import {
  assertNoPrivateOutput,
  countReleaseCovers,
  isAllowedDistFile,
  resolveSiteOrigin,
  validateCatalogs,
  validateDistDirectory,
  validatePublicDirectory,
  validateReleaseCatalog,
} from '../tools/build-safety.ts'
const root = fileURLToPath(new URL('../', import.meta.url))
const entry = { id: 'a-book', title: '一本书', kind: 'book', status: 'unmarked', tags: [] }
const normalize = (items: unknown[]) => normalizeMedia({ items })

test('daily spotlight is stable for a whole UTC+8 day and input order does not change the draw', () => {
  const { items } = validateCatalogs(root)
  const before = items.map(item => item.id)
  const morning = new Date('2026-11-17T00:10:00+08:00')
  const evening = new Date('2026-11-17T23:59:59+08:00')
  const ids = (day: string, source = items) => dailySpotlight(source, day).map(item => item.id)
  assert.deepEqual(ids(spotlightDate(morning)), ids(spotlightDate(evening), [...items].reverse()))
  assert.notDeepEqual(ids('2026-11-17'), ids('2026-11-18'))
  assert.equal(new Set(ids('2026-11-17')).size, 5)
  assert.ok(dailySpotlight(items, '2026-11-17').every(item => item.kind === 'book' && item.cover))
  assert.deepEqual(items.map(item => item.id), before)
})

test('daily spotlight changes at site midnight and handles a small or empty library', () => {
  assert.equal(spotlightDate(new Date('2026-11-16T15:59:59Z')), '2026-11-16')
  assert.equal(spotlightDate(new Date('2026-11-16T16:00:00Z')), '2026-11-17')
  assert.equal(nextSpotlightDelay(new Date('2026-11-16T15:59:59Z')), 1000)
  assert.equal(nextSpotlightDelay(new Date('2026-11-16T16:00:00Z')), 86_400_000)
  const items = normalize([{ ...entry, id: 'one', cover: '/covers/one.webp' }, { ...entry, id: 'two', cover: '/covers/two.webp' }, { ...entry, id: 'no-cover' }, { ...entry, id: 'film', kind: 'movie', cover: '/covers/film.webp' }])
  assert.equal(dailySpotlight(items, '2026-11-17').length, 2)
  assert.deepEqual(dailySpotlight([], '2026-11-17'), [])
})

test('private book identity stays consistent across library, journal and reader', () => {
  const items = normalize([
    { ...entry, id: 'first', title: '思考，快与慢', subtitle: '第一版' },
    { ...entry, id: 'second', title: '思考，快与慢', subtitle: '第二版' },
    { ...entry, id: 'art', title: '爱的艺术' },
  ])
  const book: PrivateBook = { id: 'file-id', filename: '思考，快与慢.epub', format: 'epub', size: 1, blob: new Blob(), addedAt: '2026-11-16', entryId: null, trashed: false }
  const { describe } = createBookCatalog(items)
  assert.equal(describe(book).item, undefined)
  assert.equal(describe(book).title, '思考，快与慢')
  assert.equal(describe({ ...book, filename: '思考，快与慢（第二版）.epub' }).item?.id, 'second')
  assert.equal(describe({ ...book, entryId: 'first' }).item?.id, 'first')
  assert.equal(describe({ ...book, filename: '爱的艺术 (弗洛姆).epub' }).item?.id, 'art')
})

test('an ambiguous subtitle cannot silently associate a file with the first edition', () => {
  const items = normalize([
    { ...entry, id: 'edition-a', subtitle: '修订版' },
    { ...entry, id: 'edition-b', subtitle: '修订版' },
  ])
  const book: PrivateBook = { id: 'file-id', filename: '一本书（修订版）.pdf', format: 'pdf', size: 1, blob: new Blob(), addedAt: '2026-11-18', entryId: null, trashed: false }
  assert.equal(createBookCatalog(items).describe(book).item, undefined)
})

test('同名书优先显示独有的副标题，重复或缺失时用已知年份和原文件名区分', () => {
  const items = normalize([
    { ...entry, id: 'one', subtitle: '同一条导语', year: '2013' },
    { ...entry, id: 'two', subtitle: '同一条导语', year: '2018' },
    { ...entry, id: 'three', subtitle: '第二版', year: '2018' },
    { ...entry, id: 'four' },
    { ...entry, id: 'only', title: '另一本书', subtitle: '副标题' },
  ])
  const catalog = createBookCatalog(items)
  const file: PrivateBook = { id: 'file', entryId: null, format: 'epub', filename: '本机副本.epub', size: 1, addedAt: '2026-11-19', trashed: false, blob: new Blob() }
  const edition = (entryId: string) => catalog.describe({ ...file, entryId }).edition
  assert.deepEqual(edition('one'), { label: '书目年份 2013', detail: file.filename })
  assert.deepEqual(edition('two'), { label: file.filename, detail: file.filename })
  assert.deepEqual(edition('three'), { label: '第二版', detail: '第二版' })
  assert.deepEqual(edition('four'), { label: file.filename, detail: file.filename })
  assert.equal(edition('only'), undefined)
})

test('opens the newest explicitly linked active copy before a filename match, independent of storage order', () => {
  const catalog = createBookCatalog(normalize([entry, { ...entry, id: 'screen', kind: 'movie' }]))
  const automatic: PrivateBook = { id: 'a', filename: '一本书.pdf', format: 'pdf', size: 1, blob: new Blob(), addedAt: '2026-11-18', entryId: null, trashed: false }
  const older = { ...automatic, id: 'b', filename: 'scan.pdf', entryId: entry.id, addedAt: '2026-09-01' }
  const newer = { ...older, id: 'c', addedAt: '2026-11-10' }
  const choose = (...files: PrivateBook[]) => preferredCopy(files.map(catalog.describe), entry.id)?.id
  assert.equal(choose(automatic, older, newer), newer.id)
  assert.equal(choose(newer, older, automatic), newer.id)
  assert.equal(choose({ ...newer, trashed: true }, older, automatic), older.id)
  assert.equal(choose({ ...older, trashed: true }, automatic), automatic.id)
  assert.equal(choose({ ...automatic, trashed: true }), undefined)
  for (const id of ['missing-link', 'screen']) {
    assert.equal(catalog.find(id), undefined)
    assert.equal(choose({ ...automatic, entryId: id }), undefined)
  }
})
test('private files and credentials cannot be included in public metadata', () => {
  for (const field of ['file', 'blob', 'filename', 'downloadUrl', 'privateUrl', 'token']) assert.throws(() => normalize([{ ...entry, [field]: 'private' }]), /unexpected public field/)
  for (const value of ['javascript:alert(1)', 'data:text/html,test', 'file:///C:/private.pdf', '//outside.example/file', 'https://name:example@outside.example/file', '/\\outside.example/file']) for (const field of ['cover', 'sourceUrl', 'reviewUrl']) assert.throws(() => normalize([{ ...entry, [field]: value }]), /invalid/)
})
test('identity, status, score and date errors stop the catalog instead of creating plausible facts', () => {
  assert.throws(() => normalize([entry, entry]), /duplicate id/)
  for (const change of [{ id: '../private' }, { kind: 'unknown' }, { status: 'unknown' }, { score: 11 }, { score: -1 }, { score: NaN }, { score: '8' }, { date: '2026-02-30' }, { date: '2026-13-01' }]) assert.throws(() => normalize([{ ...entry, ...change }]), /media\.json/)
  assert.equal(normalize([{ ...entry, date: '2024-02-29', score: 0 }])[0].score, 0)
})
test('unmarked local materials remain truthful and their covers exist', () => {
  const { items, examples } = validateCatalogs(root)
  assert.ok(items.length >= 1)
  assert.ok(items.every(item => item.status === 'unmarked' && item.score === undefined && !item.review))
  assert.ok(items.every(item => !item.id.startsWith('example-')))
  assert.ok(examples.every(item => item.id.startsWith('example-') && (!item.review || item.review.startsWith('示例'))))
  assert.ok(items.filter(item => item.cover).length > 0)
})
test('release catalog keeps public books and screen entries with verified covers and sources', () => {
  const { items: local } = validateCatalogs(root)
  const release = validateReleaseCatalog(root)
  assert.ok(release.every(item => !local.some(localItem => localItem.id === item.id)))
  assert.equal(release.length, 36)
  assert.equal(release.filter(item => item.kind === 'book').length, 5)
  assert.equal(release.filter(item => item.kind === 'movie').length, 20)
  assert.equal(release.filter(item => item.kind === 'tv').length, 11)
  assert.ok(release.filter(item => item.kind !== 'book').every(item => item.sourceUrl?.startsWith('https://')))
  assert.equal(dailySpotlight(release, '2026-11-27').length, 5)
})
test('release catalog rejects extra root fields, missing covers and id overlap', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-release-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.mkdirSync(path.join(directory, 'data'))
  fs.mkdirSync(path.join(directory, 'src/assets/public-covers'), { recursive: true })
  const item = { id: 'public-test', kind: 'book', status: 'unmarked', title: '公开书', tags: ['文学'], sourceUrl: 'https://book.douban.com/subject/4913064/' }
  const file = path.join(directory, 'data/public-catalog.json')
  fs.writeFileSync(file, JSON.stringify({ items: [item] }))
  assert.throws(() => validateReleaseCatalog(directory, []), /Missing public cover/)
  const covers = path.join(directory, 'src/assets/public-covers')
  fs.writeFileSync(path.join(covers, 'public-test.webp'), 'cover')
  assert.deepEqual(validateReleaseCatalog(directory, []), [item])
  fs.writeFileSync(path.join(covers, 'draft.webp'), 'undeclared')
  assert.throws(() => validateReleaseCatalog(directory, []), /Undeclared public cover/)
  fs.unlinkSync(path.join(covers, 'draft.webp'))
  const film = { ...item, id: 'public-film', kind: 'movie', title: '公开电影', creator: '导演', year: '2012–2019', tags: ['剧情'], summary: '简介', sourceUrl: 'https://movie.douban.com/subject/123/' }
  fs.writeFileSync(path.join(covers, 'public-film.webp'), 'film-cover')
  for (const changes of [{ cover: '/covers/book-0123456789abcd.webp' }, { score: 8 }, { sourceUrl: 'https://evil.example/private.pdf' }]) {
    fs.writeFileSync(file, JSON.stringify({ items: [item, { ...film, ...changes }] }))
    assert.throws(() => validateReleaseCatalog(directory, []), /verified sources/)
  }
  const coverPath = 'assets/public-covers/public-test-Abc123xy.webp'
  const filmCoverPath = 'assets/public-covers/public-film-Abc123xy.webp'
  assert.equal(countReleaseCovers([coverPath, filmCoverPath], normalize([item, film])), 2)
  assert.throws(() => countReleaseCovers([coverPath], normalize([item, film])), /Missing built release cover/)
  assert.throws(() => countReleaseCovers([coverPath, filmCoverPath, 'assets/public-covers/public-extra-Abc123xy.webp'], normalize([item, film])), /Unexpected or duplicate release cover/)
  fs.unlinkSync(path.join(covers, 'public-film.webp'))
  fs.writeFileSync(file, JSON.stringify({ items: [item], private: true }))
  assert.throws(() => validateReleaseCatalog(directory, []), /Unexpected release catalog field/)
  fs.writeFileSync(file, JSON.stringify({ items: [item] }))
  assert.throws(() => validateReleaseCatalog(directory, normalize([{ ...entry, id: item.id }])), /overlap/)
})
test('按分类隐藏公开示意：任一分类导入至少 1 条后仅隐藏该分类示意，移出后恢复', () => {
  const starters = normalize([
    { id: 'public-book-1', kind: 'book', status: 'unmarked', title: '示意书', tags: [] },
    { id: 'public-movie-1', kind: 'movie', status: 'unmarked', title: '示意电影', tags: [] },
    { id: 'public-tv-1', kind: 'tv', status: 'unmarked', title: '示意剧集', tags: [] },
  ])
  const userMovie = createUserEntry({ kind: 'movie', title: '我的电影', status: 'done' })
  const withMovie = mergeShelfCollection(starters, [userMovie], [], {})
  assert.deepEqual([...withMovie.hiddenStarterKinds], ['movie'])
  assert.deepEqual(withMovie.items.map(item => item.id), [userMovie.id, 'public-book-1', 'public-tv-1'])

  const privateBook: PrivateBook = { id: 'abcdef1234567890', filename: '自导电子书.epub', format: 'epub', size: 12, blob: new Blob(), addedAt: '2026-12-15', entryId: null, trashed: false }
  const withEbook = mergeShelfCollection(starters, [], [privateBook], {})
  assert.deepEqual([...withEbook.hiddenStarterKinds], ['book'])
  assert.ok(withEbook.items.every(item => item.id !== 'public-book-1'))
  assert.ok(withEbook.items.some(item => item.title === '自导电子书'))
  assert.ok(withEbook.items.some(item => item.id === 'public-movie-1'))
  assert.ok(withEbook.items.some(item => item.id === 'public-tv-1'))

  const trashedEbook = mergeShelfCollection(starters, [], [{ ...privateBook, trashed: true }], {})
  assert.equal(trashedEbook.hiddenStarterKinds.size, 0)
  assert.deepEqual(trashedEbook.items.map(item => item.id), ['public-book-1', 'public-movie-1', 'public-tv-1'])

  const series = createUserEntry({ kind: 'tv', title: '我的剧集', status: 'current', tags: ['悬疑'] })
  assert.ok(series.id.startsWith('user-'))
  const withTv = mergeShelfCollection(starters, [series], [], {})
  assert.deepEqual([...withTv.hiddenStarterKinds], ['tv'])
  assert.ok(withTv.items.every(item => item.id !== 'public-tv-1'))
  assert.throws(() => createUserEntry({ kind: 'movie', title: '坏封面', cover: 'javascript:alert(1)' }), /封面地址无效/)
})

test('书架合并优先展示本机电子书的元数据，关联自建书目时不覆盖用户已填资料', () => {
  const book: PrivateBook = { id: 'metadata-book-123456', filename: '脏文件名.epub', format: 'epub', size: 12, blob: new Blob(), addedAt: '2026-12-15', entryId: null, trashed: false, metadata: {
    title: '合成元数据标题', subtitle: '合成副标题', creator: '合成作者', publisher: '合成出版社', year: '2024', cover: 'data:image/jpeg;base64,AA==', summary: '合成简介', tags: ['合成'], extractedVersion: 1,
  } }
  const merged = mergeShelfCollection([], [], [book], {})
  assert.equal(merged.items[0].kind, 'book')
  assert.equal(merged.items[0].title, '合成元数据标题')
  assert.equal(merged.items[0].subtitle, '合成副标题')
  assert.equal(merged.items[0].creator, '合成作者')
  assert.equal(merged.items[0].publisher, '合成出版社')
  assert.equal(merged.items[0].year, '2024')
  assert.equal(merged.items[0].cover, 'data:image/jpeg;base64,AA==')
  assert.deepEqual(merged.items[0].tags, ['合成'])

  const userBook = createUserEntry({ kind: 'book', title: '自建书名', creator: '自建作者', tags: ['精读'] })
  const linked = mergeShelfCollection([], [userBook], [{ ...book, entryId: userBook.id, metadata: { ...book.metadata, manualFields: [] } }], {})
  assert.equal(linked.items[0].title, '自建书名')
  assert.equal(linked.items[0].creator, '自建作者')
  assert.deepEqual(linked.items[0].tags, ['精读'])
  assert.equal(linked.items[0].summary, '合成简介')

  // 公开书目关联电子书：首页书架、电子书页与阅读器解析一致，保留原 private-book ID 与个人记录，显式手改优先
  const publicBook = normalize([{
    id: 'public-courage-to-be-disliked',
    kind: 'book',
    status: 'unmarked',
    title: '被讨厌的勇气',
    creator: '岸见一郎、古贺史健',
    year: '2015',
    cover: '/assets/public-covers/courage.webp',
    summary: '公开目录简介',
    tags: ['心理学', '自我成长'],
  }])[0]
  const catalog = createBookCatalog([publicBook])
  const linkedPublic: PrivateBook = {
    ...book,
    id: 'courage-file-123456',
    entryId: publicBook.id,
    metadata: { title: 'Embedded', creator: 'EmbeddedAuthor', publisher: '内置出版社', summary: 'EmbeddedSummary', manualFields: [] },
  }
  const recordId = privateBookEntryId(linkedPublic.id)
  const records = { [recordId]: { id: recordId, status: 'done' as const, score: 9, review: '保留感想', spoiler: false } }
  for (const shelf of [
    mergeShelfCollection([publicBook], [], [linkedPublic], records, b => catalog.describe(b as PrivateBook)),
    mergeShelfCollection([publicBook], [], [linkedPublic], records),
  ]) {
    const item = shelf.items[0]
    const desc = catalog.describe(linkedPublic)
    assert.equal(item.id, recordId)
    assert.equal(item.title, '被讨厌的勇气')
    assert.equal(desc.title, '被讨厌的勇气')
    assert.equal(item.creator, '岸见一郎、古贺史健')
    assert.equal(item.publisher, '内置出版社')
    assert.equal(item.year, '2015')
    assert.equal(item.cover, publicBook.cover)
    assert.equal(item.summary, publicBook.summary)
    assert.deepEqual(item.tags, ['心理学', '自我成长'])
    assert.equal(item.review, '保留感想')
    assert.equal(item.score, 9)
  }

  const manuallyEdited: PrivateBook = {
    ...linkedPublic,
    metadata: { ...linkedPublic.metadata, title: '被讨厌的勇气（精读版）', manualFields: ['title'] },
  }
  assert.equal(
    mergeShelfCollection([publicBook], [], [manuallyEdited], {}, b => catalog.describe(b as PrivateBook)).items[0].title,
    '被讨厌的勇气（精读版）',
  )
  assert.equal(catalog.describe(manuallyEdited).title, '被讨厌的勇气（精读版）')
})
test('only declared example covers are eligible for the release build', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-example-assets-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const covers = path.join(directory, 'src/assets/example-covers')
  fs.mkdirSync(covers, { recursive: true })
  fs.mkdirSync(path.join(directory, 'data'))
  fs.writeFileSync(path.join(directory, 'data/media.json'), JSON.stringify({ items: [] }))
  fs.writeFileSync(path.join(directory, 'data/examples.json'), JSON.stringify([{ ...entry, id: 'example-a' }]))
  assert.throws(() => validateCatalogs(directory), /Missing example cover/)
  fs.writeFileSync(path.join(covers, 'example-a.svg'), '<svg/>')
  fs.writeFileSync(path.join(covers, 'draft.svg'), '<svg/>')
  assert.throws(() => validateCatalogs(directory), /Undeclared example cover/)
})
test('私架按当前归档状态筛选，并在该状态内搜索', () => {
  const catalog = createBookCatalog([])
  const editions = [
    catalog.describe({ filename: '同名书 EPUB.epub', trashed: false } as PrivateBook),
    catalog.describe({ filename: '同名书 PDF.pdf', trashed: true } as PrivateBook),
  ]
  assert.deepEqual(filterBookEditions(editions, { query: '同名书', trashed: false }), [editions[0]])
  assert.deepEqual(filterBookEditions(editions, { query: '同名书', trashed: true }), [editions[1]])
  assert.deepEqual(filterBookEditions(editions, { query: 'EPUB', trashed: true }), [])
})
test('combined type, status, topic, search and score ordering never leak other entries', () => {
  const items = normalize([{ ...entry, id: 'book-1', title: '认知', creator: '作者甲', status: 'done', tags: ['心理学'], score: 9 }, { ...entry, id: 'book-2', title: '电影', kind: 'movie', status: 'done', tags: ['心理学'], score: 10 }, { ...entry, id: 'book-3', title: '成长', creator: '作者乙', status: 'wish', tags: ['自我成长'], score: 8 }])
  assert.deepEqual(filterMedia(items, { kind: 'book', status: 'done', topic: '心理学', query: '作者甲', sort: 'score' }).map(item => item.id), ['book-1'])
  assert.equal(filterMedia(items, { kind: 'all', status: 'all', topic: '', query: '', sort: 'score' })[0].id, 'book-2')
  assert.equal(filterMedia(items, { kind: 'all', status: 'all', topic: '', query: '不存在', sort: 'curated' }).length, 0)
})
test('ebook signatures are checked before storage; wrong formats do not claim success', () => {
  const bytes = (value: string) => new TextEncoder().encode(value).buffer
  const mobiHeader = new Uint8Array(78)
  mobiHeader.set(new TextEncoder().encode('BOOKMOBI'), 60)
  assert.equal(validateFileHeader('book.pdf', bytes('%PDF-1.7\n')), 'pdf')
  assert.equal(validateFileHeader('book.epub', new Uint8Array([80, 75, 3, 4]).buffer), 'epub')
  assert.equal(validateFileHeader('book.mobi', mobiHeader.buffer), 'mobi')
  assert.equal(validateFileHeader('book.azw3', mobiHeader.buffer), 'mobi')
  assert.throws(() => validateFileHeader('book.pdf', bytes('not a PDF')), /不符/)
  assert.throws(() => validateFileHeader('book.mobi', bytes('not MOBI')), /不符/)
  assert.throws(() => validateFileHeader('book.txt', bytes('plain')), /EPUB、MOBI、AZW3 或 PDF/)
})
test('public directory refuses an ebook or an undeclared image and preserves it for inspection', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-assets-test-'))
  t.after(() => { fs.unlinkSync(path.join(directory, 'private.epub')); fs.rmdirSync(directory) })
  fs.writeFileSync(path.join(directory, 'private.epub'), 'test fixture')
  assert.throws(() => validatePublicDirectory(directory, new Set()), /Unexpected public asset/)
  assert.equal(fs.readFileSync(path.join(directory, 'private.epub'), 'utf8'), 'test fixture')
})
test('build safety validates site origin, dist whitelist and private output guard', t => {
  assert.equal(resolveSiteOrigin('https://shelf.szoxidy.com/').href, 'https://shelf.szoxidy.com/')
  for (const invalid of ['http://shelf.szoxidy.com/', 'https://shelf.szoxidy.com/sub/', 'https://user@shelf.szoxidy.com/', 'https://shelf.szoxidy.com/?a=1']) {
    assert.throws(() => resolveSiteOrigin(invalid), /bare HTTPS origin/)
  }
  assert.equal(isAllowedDistFile('assets/index-Abc123.js'), true)
  assert.equal(isAllowedDistFile('assets/pdf/wasm/jbig2_nowasm_fallback.js'), true)
  assert.equal(isAllowedDistFile('assets/reader-serif-RkdLuyfy.woff2'), true)
  assert.equal(isAllowedDistFile('assets/public-covers/public-analects-Abc123xy.webp'), true)
  assert.equal(isAllowedDistFile('assets/public-analects-Abc123xy.webp'), false)
  assert.equal(isAllowedDistFile('assets/public-covers/public-analects-Abc123xy.png'), false)
  assert.equal(isAllowedDistFile('covers/book-0123456789abcd.webp'), false)
  assert.equal(isAllowedDistFile('assets/index.js.map'), false)
  assert.equal(isAllowedDistFile('private.epub'), false)
  assert.throws(() => assertNoPrivateOutput(['index.html', 'assets/book.epub']), /private file/)

  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-dist-test-'))
  t.after(() => { fs.rmSync(distDir, { recursive: true, force: true }) })
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html>')
  validateDistDirectory(distDir)
  fs.writeFileSync(path.join(distDir, 'unexpected.txt'), 'keep me')
  assert.throws(() => validateDistDirectory(distDir), /Unexpected build file/)
  assert.equal(fs.readFileSync(path.join(distDir, 'unexpected.txt'), 'utf8'), 'keep me')
})
