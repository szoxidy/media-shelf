import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import { bookCatalog, exampleItems, publicItems } from '../catalog.ts'
import type { PrivateBook } from '../domain/ebook-file.ts'
import { createUserEntry, mergeShelfCollection, parseImportedCollection, safeCoverUrl } from '../domain/library.ts'
import type { MediaItem, PersonalRecord, UserEntryDraft } from '../domain/library.ts'
import { deletePersonalRecord, listPersonalRecords, savePersonalRecord } from '../storage/personal-records.ts'
import { backfillPrivateBookMetadata, listPrivateBookMetadata, reextractPrivateBookMetadata, updatePrivateBookMetadata } from '../storage/private-books.ts'
import { deleteUserEntry, listUserEntries, saveUserEntries, saveUserEntry } from '../storage/user-entries.ts'

export function useShelfLibrary(demo: Ref<boolean>, onNotice: (message: string) => void) {
  const records = ref<Record<string, PersonalRecord>>({})
  const demoRecords = ref<Record<string, PersonalRecord>>({})
  const userEntries = ref<MediaItem[]>([])
  const privateBooks = shallowRef<PrivateBook[]>([])
  const saveError = ref('')
  const exportHref = ref('')
  let active = true

  const merged = computed(() =>
    mergeShelfCollection(
      publicItems,
      userEntries.value,
      privateBooks.value,
      records.value,
      book => bookCatalog.describe(book as PrivateBook).title,
    ),
  )

  const items = computed(() => {
    if (demo.value) {
      return exampleItems.map(item => {
        const record = demoRecords.value[item.id]
        return record ? { ...item, ...record } : item
      })
    }
    return merged.value.items
  })

  const userEntryIds = computed(() => (demo.value ? new Set<string>() : merged.value.userEntryIds))
  const hiddenStarterKinds = computed(() => (demo.value ? new Set() : merged.value.hiddenStarterKinds))
  const catalogIds = new Set(publicItems.map(item => item.id))

  const archivedRecords = computed(() => {
    if (demo.value) return []
    const activeIds = new Set<string>([
      ...catalogIds,
      ...merged.value.userEntryIds,
      ...merged.value.privateBookFiles.keys(),
    ])
    return Object.values(records.value).filter(record => !activeIds.has(record.id))
  })

  function privateBookIdFor(itemId: string) {
    return merged.value.privateBookFiles.get(itemId)
  }

  function clearSaveError() {
    saveError.value = ''
  }

  async function refreshPrivateBooks() {
    try {
      const books = await listPrivateBookMetadata()
      if (active) privateBooks.value = books
    } catch {
      // Keep existing list if storage is transiently unavailable.
    }
  }

  function privateBookFor(itemId: string) {
    const id = merged.value.privateBookFiles.get(itemId)
    return id ? privateBooks.value.find(book => book.id === id) : undefined
  }

  async function updateItemInfo(id: string, patch: Partial<MediaItem>) {
    saveError.value = ''
    if (patch.cover && !safeCoverUrl(patch.cover)) throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
    const privateId = privateBookIdFor(id)
    if (privateId) {
      await updatePrivateBookMetadata(privateId, {
        title: patch.title,
        subtitle: patch.subtitle,
        creator: patch.creator,
        publisher: patch.publisher,
        year: patch.year,
        summary: patch.summary,
        cover: patch.cover,
        tags: patch.tags,
      })
      await refreshPrivateBooks()
      onNotice('已更新作品信息')
      return
    }
    const entry = userEntries.value.find(value => value.id === id)
    if (!entry) throw Error('这条作品已不在本机书架，请刷新后重试。')
    const updated = { ...entry, ...patch, title: patch.title?.trim() || entry.title, tags: patch.tags || entry.tags }
    await saveUserEntry(updated)
    if (active) {
      userEntries.value = userEntries.value.map(value => value.id === id ? updated : value)
      onNotice('已更新作品信息')
    }
  }

  async function reextractBook(id: string) {
    const privateId = privateBookIdFor(id)
    if (!privateId) throw Error('只有本机导入电子书可以重新识别。')
    await reextractPrivateBookMetadata(privateId)
    await refreshPrivateBooks()
    onNotice('已重新识别电子书信息')
  }

  async function removeRecord(id: string) {
    saveError.value = ''
    try {
      if (demo.value) {
        const next = { ...demoRecords.value }
        delete next[id]
        demoRecords.value = next
      } else {
        await deletePersonalRecord(id)
        const next = { ...records.value }
        delete next[id]
        records.value = next
      }
      onNotice('已清除记录')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '记录未能清除，请重试。'
    }
  }

  async function saveRecord(record: PersonalRecord) {
    saveError.value = ''
    try {
      if (demo.value) demoRecords.value = { ...demoRecords.value, [record.id]: record }
      else {
        await savePersonalRecord(record)
        records.value = { ...records.value, [record.id]: record }
      }
      onNotice(demo.value ? '已更新示例，离开页面后还原' : '已保存')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '保存失败，请重试。'
    }
  }

  async function addEntry(draft: UserEntryDraft) {
    saveError.value = ''
    const taken = new Set<string>([...catalogIds, ...userEntries.value.map(item => item.id)])
    const created = createUserEntry(draft, taken)
    await saveUserEntry(created)
    if (!active) return created
    userEntries.value = [created, ...userEntries.value]
    onNotice(`已添加《${created.title}》`)
    return created
  }

  async function importEntries(raw: unknown) {
    saveError.value = ''
    const taken = new Set<string>([...catalogIds, ...userEntries.value.map(item => item.id)])
    const parsed = parseImportedCollection(raw, taken)
    await saveUserEntries(parsed)
    if (!active) return parsed.length
    userEntries.value = [...parsed, ...userEntries.value]
    onNotice(`已导入 ${parsed.length} 条记录`)
    return parsed.length
  }

  async function removeEntry(id: string) {
    saveError.value = ''
    try {
      await deleteUserEntry(id)
      await deletePersonalRecord(id)
      if (!active) return
      userEntries.value = userEntries.value.filter(entry => entry.id !== id)
      const next = { ...records.value }
      delete next[id]
      records.value = next
      onNotice('已移出收藏')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '移出失败，请重试。'
    }
  }

  watch([items, archivedRecords], ([value, archived]) => {
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
    const data = archived.length ? { items: value, archivedRecords: archived } : { items: value }
    exportHref.value = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  }, { immediate: true })

  onMounted(async () => {
    try {
      const [loadedRecords, loadedEntries, loadedBooks] = await Promise.all([
        listPersonalRecords(),
        listUserEntries(),
        listPrivateBookMetadata(),
      ])
      if (!active) return
      const historicalExamples = loadedRecords.filter(record => record.id.startsWith('example-'))
      demoRecords.value = { ...Object.fromEntries(historicalExamples.map(record => [record.id, record])), ...demoRecords.value }
      records.value = Object.fromEntries(loadedRecords.filter(record => !record.id.startsWith('example-')).map(record => [record.id, record]))
      userEntries.value = loadedEntries
      privateBooks.value = loadedBooks
      void backfillPrivateBookMetadata(loadedBooks, updated => {
        privateBooks.value = privateBooks.value.map(book => book.id === updated.id ? updated : book)
      })
    } catch {
      if (active) onNotice('本机存储暂时不可用')
    }
  })

  onBeforeUnmount(() => {
    active = false
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
  })

  return {
    items,
    records,
    archivedRecords,
    userEntryIds,
    hiddenStarterKinds,
    privateBookIdFor,
    privateBookFor,
    saveError,
    exportHref,
    saveRecord,
    removeRecord,
    addEntry,
    importEntries,
    removeEntry,
    refreshPrivateBooks,
    clearSaveError,
    updateItemInfo,
    reextractBook,
  }
}
