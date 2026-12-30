import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'
import { bookCatalog, exampleItems, publicItems } from '../catalog.ts'
import { editableBookMetadataFields } from '../domain/ebook-file.ts'
import type { PrivateBook, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { createUserEntry, mergeShelfCollection, safeCoverUrl } from '../domain/library.ts'
import type { MediaItem, PersonalRecord, UserEntryDraft } from '../domain/library.ts'
import { deletePersonalRecord, listPersonalRecords, savePersonalRecord } from '../storage/personal-records.ts'
import { backfillPrivateBookMetadata, importPrivateBooks, listPrivateBookMetadata, reextractPrivateBookMetadata, updatePrivateBookMetadata } from '../storage/private-books.ts'
import { deleteUserEntry, listUserEntries, saveUserEntry } from '../storage/user-entries.ts'
import { SHELF_SYNCED_EVENT } from './useShelfSync.ts'
import type { ToastTone } from './useToast.ts'

export function useShelfLibrary(demo: Ref<boolean>, onNotice: (message: string, tone?: ToastTone) => void) {
  const loaded = ref(false)
  const records = ref<Record<string, PersonalRecord>>({})
  const demoRecords = ref<Record<string, PersonalRecord>>({})
  const userEntries = ref<MediaItem[]>([])
  const privateBooks = shallowRef<PrivateBook[]>([])
  const saveError = ref('')
  const importing = ref(false)
  const importStatus = ref('')
  let active = true

  const merged = computed(() =>
    mergeShelfCollection(
      publicItems,
      userEntries.value,
      privateBooks.value,
      records.value,
      book => bookCatalog.describe(book as PrivateBook),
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
    const books = await listPrivateBookMetadata()
    if (!active) return
    privateBooks.value = books
    loaded.value = true
  }

  function privateBookFor(itemId: string) {
    const id = merged.value.privateBookFiles.get(itemId)
    return id ? privateBooks.value.find(book => book.id === id) : undefined
  }

  async function updateItemInfo(id: string, patch: Partial<MediaItem>, explicitBookId?: string) {
    saveError.value = ''
    const metadataPatch: Partial<PrivateBookMetadata> = {}
    for (const field of editableBookMetadataFields) {
      if (Object.hasOwn(patch, field)) metadataPatch[field] = patch[field] as never
    }
    if (!Object.keys(metadataPatch).length) return
    if (metadataPatch.cover && !safeCoverUrl(metadataPatch.cover)) {
      throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
    }
    const privateId = explicitBookId ?? privateBookIdFor(id)
    const entry = userEntries.value.find(value => value.id === id)
    if (!privateId && !entry) throw Error('这条作品已不在本机书架，请刷新后重试。')
    if (privateId) {
      await updatePrivateBookMetadata(privateId, metadataPatch)
      await refreshPrivateBooks()
    }
    if (entry) {
      const updated: MediaItem = {
        ...entry,
        ...metadataPatch,
        title: metadataPatch.title?.trim() || entry.title,
        tags: [...(Object.hasOwn(metadataPatch, 'tags') ? (metadataPatch.tags ?? []) : entry.tags)],
      }
      await saveUserEntry(updated)
      if (active) userEntries.value = userEntries.value.map(value => value.id === id ? updated : value)
    }
    if (active) onNotice('已更新作品信息')
  }

  async function importEbooks(files: File[], options?: { entryId?: string; rejected?: File[] }) {
    const rejected = options?.rejected ?? []
    const errors: string[] = rejected.length
      ? [`不支持 ${rejected.map(file => file.name).join('、')}（仅支持 EPUB / PDF）`]
      : []
    if (!files.length) {
      if (errors.length) onNotice(errors[0], 'error')
      return { imported: 0, errors }
    }
    if (importing.value) return { imported: 0, errors: [] }
    importing.value = true
    importStatus.value = `正在导入 0 / ${files.length}`
    let imported = 0
    let duplicates = 0
    let repaired = 0
    try {
      await importPrivateBooks(files, options?.entryId, progress => {
        importStatus.value = `正在导入 ${progress.completed} / ${progress.total}`
        if (progress.result) {
          imported++
          duplicates += Number(progress.result.duplicate)
          repaired += Number(progress.result.repaired)
        } else {
          errors.push(`${progress.file.name}：${progress.error instanceof Error ? progress.error.message : '导入失败'}`)
        }
      })
      if (imported > 0) {
        try { await refreshPrivateBooks() }
        catch (cause) { errors.push(cause instanceof Error ? cause.message : '无法刷新本机书架') }
      }
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : '批量导入失败')
    } finally {
      importing.value = false
      importStatus.value = ''
    }
    const parts: string[] = []
    if (imported > 0) {
      const extras = [
        duplicates ? `${duplicates} 本已在书架` : '',
        repaired ? `${repaired} 本已补回原件` : '',
      ].filter(Boolean).join('，')
      parts.push(`已导入 ${imported} 本电子书${extras ? `（${extras}）` : ''}`)
    }
    if (errors.length) parts.push(errors.join('；'))
    const tone: ToastTone = errors.length ? (imported > 0 ? 'warning' : 'error') : 'success'
    if (parts.length) onNotice(parts.join('。'), tone)
    return { imported, errors }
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

  async function reloadLibrary(runBackfill: boolean) {
    const [recordsResult, entriesResult, booksResult] = await Promise.allSettled([
      listPersonalRecords(),
      listUserEntries(),
      listPrivateBookMetadata(),
    ])
    if (!active) return
    const errors: string[] = []
    if (recordsResult.status === 'fulfilled') {
      const loadedRecords = recordsResult.value
      const historicalExamples = loadedRecords.filter(record => record.id.startsWith('example-'))
      demoRecords.value = { ...Object.fromEntries(historicalExamples.map(record => [record.id, record])), ...demoRecords.value }
      records.value = Object.fromEntries(loadedRecords.filter(record => !record.id.startsWith('example-')).map(record => [record.id, record]))
    } else {
      errors.push(recordsResult.reason instanceof Error ? recordsResult.reason.message : '个人记录读取失败')
    }
    if (entriesResult.status === 'fulfilled') {
      userEntries.value = entriesResult.value
    } else {
      errors.push(entriesResult.reason instanceof Error ? entriesResult.reason.message : '自建书目读取失败')
    }
    if (booksResult.status === 'fulfilled') {
      privateBooks.value = booksResult.value
      if (runBackfill) {
        void backfillPrivateBookMetadata(booksResult.value, updated => {
          if (!active) return
          privateBooks.value = privateBooks.value.map(book => book.id === updated.id ? updated : book)
        })
      }
    } else {
      errors.push(booksResult.reason instanceof Error ? booksResult.reason.message : '本机电子书读取失败')
    }
    loaded.value = true
    if (errors.length) onNotice(errors[0], 'error')
  }

  function handleSynced() {
    void reloadLibrary(false)
  }

  onMounted(async () => {
    if (typeof window !== 'undefined') window.addEventListener(SHELF_SYNCED_EVENT, handleSynced)
    await reloadLibrary(true)
  })

  onBeforeUnmount(() => {
    active = false
    if (typeof window !== 'undefined') window.removeEventListener(SHELF_SYNCED_EVENT, handleSynced)
  })

  return {
    loaded,
    privateBooks,
    userEntries,
    items,
    records,
    archivedRecords,
    userEntryIds,
    privateBookIdFor,
    privateBookFor,
    saveError,
    importing,
    importStatus,
    saveRecord,
    removeRecord,
    addEntry,
    removeEntry,
    refreshPrivateBooks,
    importEbooks,
    clearSaveError,
    updateItemInfo,
    reextractBook,
  }
}
