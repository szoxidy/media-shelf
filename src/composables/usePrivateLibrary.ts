import { computed, onBeforeUnmount, ref } from 'vue'
import type { PrivateBook, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { privateBookEntryId } from '../domain/library.ts'
import { getPrivateBook, reextractPrivateBookMetadata, setTrashed } from '../storage/private-books.ts'
import { useShelfLibrary } from './useShelfLibrary.ts'
import type { ToastTone } from './useToast.ts'

export function usePrivateLibrary() {
  const tone = ref<ToastTone>('success')
  const error = computed(() => tone.value === 'error')
  const message = ref('')
  let active = true
  let messageTimer: ReturnType<typeof setTimeout> | undefined

  function setStatus(text: string, nextTone: ToastTone = 'success') {
    if (!active) return
    clearTimeout(messageTimer)
    messageTimer = undefined
    tone.value = nextTone
    message.value = text
    if (nextTone !== 'error' && text) {
      messageTimer = setTimeout(() => {
        if (active && message.value === text) message.value = ''
      }, nextTone === 'warning' ? 5000 : 3200)
    }
  }

  const {
    privateBooks: books, loaded, userEntries, records, saveRecord, removeRecord, saveError, clearSaveError,
    refreshPrivateBooks: refresh, importing: busy, importStatus, importEbooks, updateItemInfo,
  } = useShelfLibrary(ref(false), setStatus)

  async function updateMetadata(book: PrivateBook, patch: Partial<PrivateBookMetadata>) {
    await updateItemInfo(book.entryId ?? privateBookEntryId(book.id), patch, book.id)
  }

  async function reextract(book: PrivateBook) {
    await reextractPrivateBookMetadata(book.id)
    await refresh()
    setStatus('已重新识别电子书信息')
  }

  async function importFiles(files: File[], associatedEntryId?: string) {
    if (!files.length || busy.value) return
    setStatus('')
    await importEbooks(files, { entryId: files.length === 1 ? associatedEntryId : undefined })
  }

  async function downloadBook(book: PrivateBook) {
    try {
      const stored = await getPrivateBook(book.id)
      if (!stored) throw Error('这本书已不在本机书架，请刷新后重试。')
      return stored
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : '文件无法读取', 'error')
      return undefined
    }
  }

  async function toggleTrashed(book: PrivateBook) {
    try {
      await setTrashed(book.id, !book.trashed)
      await refresh()
      setStatus(book.trashed ? '已恢复' : '已移出，可在“已移出”中恢复')
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : '操作失败', 'error')
    }
  }

  onBeforeUnmount(() => {
    active = false
    clearTimeout(messageTimer)
  })

  return {
    books, loaded, busy, importStatus, tone, error, message, importFiles, downloadBook, toggleTrashed, updateMetadata, reextract,
    userEntries, records, saveRecord, removeRecord, saveError, clearSaveError,
  }
}
