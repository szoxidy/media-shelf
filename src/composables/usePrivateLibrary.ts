import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { PrivateBook } from '../domain/ebook-file.ts'
import { backfillPrivateBookMetadata, getPrivateBook, importPrivateBook, listPrivateBookMetadata, reextractPrivateBookMetadata, setTrashed, updatePrivateBookMetadata } from '../storage/private-books.ts'
import type { PrivateBookMetadata } from '../domain/ebook-file.ts'

export function usePrivateLibrary() {
  const books = shallowRef<PrivateBook[]>([])
  const loaded = ref(false)
  const busy = ref(false)
  const error = ref(false)
  const message = ref('')
  let active = true

  async function refresh() {
    const list = await listPrivateBookMetadata()
    if (!active) return
    books.value = list
    loaded.value = true
  }

  async function updateMetadata(book: PrivateBook, patch: Partial<PrivateBookMetadata>) {
    await updatePrivateBookMetadata(book.id, patch)
    await refresh()
    message.value = '已更新作品信息'
    error.value = false
  }

  async function reextract(book: PrivateBook) {
    await reextractPrivateBookMetadata(book.id)
    await refresh()
    message.value = '已重新识别电子书信息'
    error.value = false
  }

  async function importFiles(files: File[], associatedEntryId?: string) {
    if (!files.length) return
    busy.value = true
    error.value = false
    let saved = 0
    let duplicates = 0
    const errors: string[] = []
    const entryId = files.length === 1 ? associatedEntryId : undefined
    for (const [index, file] of files.entries()) {
      message.value = `正在导入 ${index + 1} / ${files.length}`
      try {
        const result = await importPrivateBook(file, entryId)
        saved++
        duplicates += Number(result.duplicate)
      } catch (cause) {
        errors.push(`${file.name}：${cause instanceof Error ? cause.message : '导入失败'}`)
      }
    }
    if (saved) {
      try { await refresh() }
      catch (cause) { errors.push(cause instanceof Error ? cause.message : '无法刷新本机书架') }
    }
    error.value = errors.length > 0
    message.value = `已导入 ${saved} 本${duplicates ? `，${duplicates} 本已在书架` : ''}${errors.length ? `。${errors.join('；')}` : ''}`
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
      error.value = false
      message.value = book.trashed ? '已恢复' : '已移出，可在“已移出”中恢复'
    } catch (cause) {
      error.value = true
      message.value = cause instanceof Error ? cause.message : '操作失败'
    }
  }

  onMounted(async () => {
    try { await refresh() }
    catch (cause) {
      if (!active) return
      message.value = cause instanceof Error ? cause.message : '无法读取本机书架'
      error.value = true
    }
  })

  onMounted(async () => {
    try {
      const current = await listPrivateBookMetadata()
      void backfillPrivateBookMetadata(current, updated => {
        books.value = books.value.map(book => book.id === updated.id ? updated : book)
      })
    } catch {
      // The initial refresh already reports storage failures to the user.
    }
  })

  onBeforeUnmount(() => { active = false })

  return { books, loaded, busy, error, message, importFiles, downloadBook, toggleTrashed, updateMetadata, reextract }
}
