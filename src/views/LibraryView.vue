<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { Upload, BookPlus, Download, ArchiveRestore, Archive, FileText, LibraryBig, LockKeyhole, LoaderCircle, Search, PencilLine } from '@lucide/vue'
import AppToast from '../components/AppToast.vue'
import PageHeader from '../components/PageHeader.vue'
import CoverImage from '../components/CoverImage.vue'
import MediaDetail from '../components/MediaDetail.vue'
import FileDropOverlay from '../components/FileDropOverlay.vue'
import { usePrivateLibrary } from '../composables/usePrivateLibrary.ts'
import { filterEbookFiles, useFileDrop } from '../composables/useFileDrop.ts'
import { createBookCatalog, filterBookEditions, preferredCopy } from '../domain/book-display.ts'
import type { BookEdition } from '../domain/book-display.ts'
import type { MediaItem } from '../domain/library.ts'
import { privateBookEntryId } from '../domain/library.ts'
import { exampleItems, publicItems } from '../catalog.ts'
import { downloadBlob } from '../infrastructure/download.ts'

const route = useRoute()
const router = useRouter()
const {
  books, loaded, busy, importStatus, tone, error, message, importFiles, downloadBook, toggleTrashed, updateMetadata, reextract,
  userEntries, records, saveRecord, removeRecord, saveError, clearSaveError,
} = usePrivateLibrary()
const userEntryIds = computed(() => new Set(userEntries.value.map(entry => entry.id)))
const catalog = computed(() => createBookCatalog(publicItems, userEntries.value))
const association = computed(() => catalog.value.find(route.query.entry))
const example = computed(() => exampleItems.find(item => item.kind === 'book' && item.id === route.query.entry))
const trashed = ref(false)
const query = ref('')
const editions = computed(() => books.value.map(book => catalog.value.describe(book)))
const associatedBook = computed(() => association.value && preferredCopy(editions.value, association.value.id))
const pendingBook = computed(() => loaded.value && !associatedBook.value ? association.value ?? example.value : undefined)
const importDisabled = computed(() => busy.value || !loaded.value)
const visible = computed(() => filterBookEditions(editions.value, { query: query.value, trashed: trashed.value }))
const editingBookId = ref<string | null>(null)
const editingBook = computed(() => editions.value.find(edition => edition.book.id === editingBookId.value) || null)
const dropError = ref('')
const reextracting = ref(false)
const infoError = ref('')
const editingItem = computed<MediaItem | null>(() => {
  const edition = editingBook.value
  if (!edition) return null
  // Use the same record key as mergeShelfCollection, including explicitly linked user entries.
  const id = edition.book.entryId && userEntryIds.value.has(edition.book.entryId)
    ? edition.book.entryId
    : privateBookEntryId(edition.book.id)
  const item: MediaItem = edition.item ?? { id, kind: 'book', status: 'unmarked', title: edition.title, tags: [] }
  return { ...item, ...records.value[id], id }
})

// Resolve once on entry (including query-only navigation). Importing files leaves the import receipt visible.
watch([association, loaded], () => {
  const copy = associatedBook.value
  if (route.name === 'library' && loaded.value && copy) void router.replace({ name: 'reader', params: { bookId: copy.id } })
})

async function importBooks(files: File[]) {
  if (!files.length || importDisabled.value) return
  const entry = route.query.entry
  await importFiles(files, pendingBook.value && association.value?.id)
  if (route.name === 'library' && entry === route.query.entry && (associatedBook.value || (example.value && !error.value))) {
    await router.replace({ name: 'library', query: { ...route.query, entry: undefined } })
  }
}
async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  dropError.value = ''
  try {
    await importBooks(Array.from(input.files || []))
  } finally {
    input.value = ''
  }
}
async function handleDrop(files: File[]) {
  const result = filterEbookFiles(files)
  dropError.value = result.rejected.length ? `已忽略 ${result.rejected.map(file => file.name).join('、')}，仅支持 EPUB / MOBI / AZW3 / PDF。` : ''
  await importBooks(result.accepted)
}
const { isDragging, dragEnter, dragOver, dragLeave, drop } = useFileDrop(handleDrop)
async function download(book: typeof books.value[number]) {
  const stored = await downloadBook(book)
  if (stored) downloadBlob(stored.blob, stored.filename)
}
function editBook(edition: BookEdition) {
  clearSaveError()
  infoError.value = ''
  editingBookId.value = edition.book.id
}
function openEditingReader() {
  const edition = editingBook.value
  if (!edition) return
  editingBookId.value = null
  void router.push({ name: 'reader', params: { bookId: edition.book.id } })
}
async function saveBookInfo(patch: Partial<MediaItem>) {
  const edition = editingBook.value
  if (!edition) return
  infoError.value = ''
  try {
    await updateMetadata(edition.book, patch)
    if (editingBookId.value === edition.book.id) editingBookId.value = null
  } catch (cause) {
    infoError.value = cause instanceof Error ? cause.message : '信息保存失败，请重试。'
  }
}
async function reextractBook() {
  const edition = editingBook.value
  if (!edition || reextracting.value) return
  reextracting.value = true
  infoError.value = ''
  try { await reextract(edition.book) }
  catch (cause) { infoError.value = cause instanceof Error ? cause.message : '重新识别失败，请重试。' }
  finally { reextracting.value = false }
}
</script>

<template>
  <div class="standalone-page" @dragenter="dragEnter" @dragover="dragOver" @dragleave="dragLeave" @drop="drop"><PageHeader /><main class="private-library-page" aria-labelledby="private-title">
    <input id="library-file-input" type="file" accept=".epub,.mobi,.azw,.azw3,.pdf,application/epub+zip,application/pdf,application/x-mobipocket-ebook" multiple :disabled="importDisabled" aria-label="选择电子书" class="file-input sr-only" @change="upload">
    <header class="private-header"><LibraryBig :size="21" /><h1 id="private-title">我的电子书</h1><label for="library-file-input" class="private-import icon-button" :class="{ 'is-disabled': importDisabled }" title="导入电子书" aria-label="导入电子书"><LoaderCircle v-if="busy" :size="20" class="spin" /><Upload v-else :size="20" /></label></header>
    <div v-if="pendingBook" class="private-association" role="status">
      <div class="private-association__info"><LibraryBig :size="16" /><span>当前浏览器尚未导入《{{ pendingBook.title }}》，请选择本机 EPUB、MOBI、AZW3 或 PDF 文件。</span></div>
      <label for="library-file-input" class="button button--primary private-association__action" :class="{ 'is-disabled': importDisabled }"><Upload :size="15" />选择文件</label>
    </div>
    <div v-if="books.length" class="private-search-row"><label class="search-field"><Search :size="17" /><input v-model="query" type="search" aria-label="搜索电子书" placeholder="搜索电子书"></label><label class="checkbox-label"><input v-model="trashed" type="checkbox">已移出</label></div>
    <p v-if="error && message" class="private-message form-error" role="alert">{{ message }}</p>
    <p v-if="dropError" class="private-message form-error" role="alert">{{ dropError }}</p>
    <div v-if="!loaded && !error" class="private-empty" role="status"><LoaderCircle :size="24" class="spin" /><p>正在读取书架…</p></div>
    <div v-else-if="loaded && !visible.length && (!pendingBook || query || trashed)" class="private-empty">
      <BookPlus :size="30" />
      <p>{{ query ? '没有找到' : trashed ? '没有已移出的电子书' : '导入 EPUB / MOBI / AZW3 / PDF' }}</p>
      <label v-if="!query && !trashed" for="library-file-input" class="button" :class="{ 'is-disabled': importDisabled }"><Upload :size="16" />选择电子书</label>
      <small v-if="!query && !trashed && !books.length">每个文件不超过 100 MB</small>
    </div>
    <div class="private-books-grid">
      <article v-for="entry in visible" :key="entry.book.id" class="private-book">
        <RouterLink class="private-cover" :class="{ 'private-book--trashed': entry.book.trashed }" :to="entry.book.trashed ? { name: 'library' } : { name: 'reader', params: { bookId: entry.book.id } }" :aria-disabled="entry.book.trashed" :tabindex="entry.book.trashed ? -1 : undefined" :aria-label="`阅读《${entry.title}》`" @click="entry.book.trashed && $event.preventDefault()"><CoverImage v-if="entry.item" :item="entry.item" /><span v-else class="private-file-cover"><FileText :size="28" /><small>{{ entry.book.format.toUpperCase() }}</small></span></RouterLink>
        <RouterLink class="private-title" :to="entry.book.trashed ? { name: 'library' } : { name: 'reader', params: { bookId: entry.book.id } }" :aria-disabled="entry.book.trashed" :tabindex="entry.book.trashed ? -1 : undefined" :title="entry.book.filename" @click="entry.book.trashed && $event.preventDefault()">{{ entry.title }}</RouterLink>
        <small v-if="entry.edition" class="private-edition" :title="entry.edition.detail">{{ entry.edition.label }}</small>
        <div class="private-book-meta"><span>{{ entry.book.format.toUpperCase() }}</span><span>{{ (entry.book.size / 1048576).toFixed(1) }} MB</span></div>
        <div class="private-book-actions"><template v-if="!entry.book.trashed"><button class="icon-button" :aria-label="`编辑 ${entry.title}`" title="编辑信息" @click="editBook(entry)"><PencilLine :size="16" /></button><button class="icon-button" :aria-label="`下载 ${entry.title}`" title="下载" @click="download(entry.book)"><Download :size="16" /></button></template><button class="icon-button" :aria-label="`${entry.book.trashed ? '恢复' : '移出'} ${entry.title}`" :title="entry.book.trashed ? '恢复' : '移出'" @click="toggleTrashed(entry.book)"><ArchiveRestore v-if="entry.book.trashed" :size="16" /><Archive v-else :size="16" /></button></div>
      </article>
    </div>
    <div class="private-footnote"><span><LockKeyhole :size="13" />文件仅存本机，请保留原件</span><small v-if="books.filter(book => !book.trashed).length">共 {{ books.filter(book => !book.trashed).length }} 本</small></div>
  </main></div>
  <MediaDetail v-if="editingBook && editingItem" :item="editingItem" :private-book="editingBook.book" :reextracting="reextracting"
    :local="!!records[editingItem.id]" :save-error="saveError" :info-save-error="infoError" @save="saveRecord" @reset="removeRecord"
    @close="editingBookId = null" @private="openEditingReader" @update-info="saveBookInfo" @reextract="reextractBook" />
  <AppToast :message="busy ? importStatus : (message && !error ? message : '')" :busy="busy" :tone="tone" />
  <FileDropOverlay :open="isDragging && !importDisabled" />
</template>
