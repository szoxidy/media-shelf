import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { PrivateBook } from '../domain/ebook-file.ts'
import { backfillPrivateBookMetadata, getPrivateBook, importPrivateBooks, listPrivateBookMetadata, reextractPrivateBookMetadata, setTrashed, updatePrivateBookMetadata } from '../storage/private-books.ts'
import type { PrivateBookMetadata } from '../domain/ebook-file.ts'

export function usePrivateLibrary() {
  const books = shallowRef<PrivateBook[]>([])
  const loaded = ref(false)
  const busy = ref(false)
  const error = ref(false)
  const message = ref('')
  let active = true
  let messageTimer: ReturnType<typeof setTimeout> | undefined

  function setStatus(text: string, isError = false, autoClear = !isError) {
    clearTimeout(messageTimer)
    messageTimer = undefined
    error.value = isError
    message.value = text
    if (autoClear && text) {
      messageTimer = setTimeout(() => {
        if (active && message.value === text) message.value = ''
      }, 3200)
    }
  }

  async function refresh() {
    const list = await listPrivateBookMetadata()
    if (!active) return
    books.value = list
    loaded.value = true
  }

  async function updateMetadata(book: PrivateBook, patch: Partial<PrivateBookMetadata>) {
    await updatePrivateBookMetadata(book.id, patch)
    await refresh()
    setStatus('已更新作品信息')
  }

  async function reextract(book: PrivateBook) {
    await reextractPrivateBookMetadata(book.id)
    await refresh()
    setStatus('已重新识别电子书信息')
  }

  async function importFiles(files: File[], associatedEntryId?: string) {
    if (!files.length) return
    busy.value = true
    error.value = false
    let saved = 0
    let duplicates = 0
    const errors: string[] = []
    const entryId = files.length === 1 ? associatedEntryId : undefined
    try {
      const results = await importPrivateBooks(files, entryId, async progress => {
        message.value = `正在导入 ${progress.completed} / ${progress.total}`
        if (progress.result) {
          saved++
          duplicates += Number(progress.result.duplicate)
          try { await refresh() } catch (cause) { errors.push(cause instanceof Error ? cause.message : '无法刷新本机书架') }
        } else {
          errors.push(`${progress.file.name}：${progress.error instanceof Error ? progress.error.message : '导入失败'}`)
        }
      })
      for (const progress of results) {
        if (progress.error && !errors.some(error => error.startsWith(`${progress.file.name}：`))) {
          errors.push(`${progress.file.name}：${progress.error instanceof Error ? progress.error.message : '导入失败'}`)
        }
      }
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : '批量导入失败')
    }
    if (saved) {
      try { await refresh() }
      catch (cause) { errors.push(cause instanceof Error ? cause.message : '无法刷新本机书架') }
    }
    setStatus(
      `已导入 ${saved} 本${duplicates ? `，${duplicates} 本已在书架` : ''}${errors.length ? `。${errors.join('；')}` : ''}`,
      errors.length > 0,
    )
    busy.value = false
  }

  async function downloadBook(book: PrivateBook) {
    try {
      const stored = await getPrivateBook(book.id)
      if (!stored) throw Error('这本书已不在本机书架，请刷新后重试。')
      return stored
    } catch (cause) {
      error.value = true
      message.value = cause instanceof Error ? cause.message : '文件无法读取'
      return undefined
    }
  }

  async function toggleTrashed(book: PrivateBook) {
    try {
      await setTrashed(book.id, !book.trashed)
      await refresh()
      setStatus(book.trashed ? '已恢复' : '已移出，可在“已移出”中恢复')
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : '操作失败', true)
    }
  }

  onMounted(async () => {
    try {
      const current = await listPrivateBookMetadata()
      if (!active) return
      books.value = current
      loaded.value = true
      void backfillPrivateBookMetadata(current, updated => {
        books.value = books.value.map(book => book.id === updated.id ? updated : book)
      })
    } catch (cause) {
      if (!active) return
      message.value = cause instanceof Error ? cause.message : '无法读取本机书架'
      error.value = true
    }
  })

  onBeforeUnmount(() => {
    active = false
    clearTimeout(messageTimer)
  })

  return { books, loaded, busy, error, message, importFiles, downloadBook, toggleTrashed, updateMetadata, reextract }
}
