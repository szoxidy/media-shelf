<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { Upload, BookPlus, Check, Download, ArchiveRestore, Archive, FileText, LibraryBig, LockKeyhole, LoaderCircle, Search, PencilLine } from '@lucide/vue'
import PageHeader from '../components/PageHeader.vue'
import CoverImage from '../components/CoverImage.vue'
import MediaDetail from '../components/MediaDetail.vue'
import FileDropOverlay from '../components/FileDropOverlay.vue'
import { usePrivateLibrary } from '../composables/usePrivateLibrary.ts'
import { filterEbookFiles, useFileDrop } from '../composables/useFileDrop.ts'
import { filterBookEditions, preferredCopy } from '../domain/book-display.ts'
import type { BookEdition } from '../domain/book-display.ts'
import type { MediaItem } from '../domain/library.ts'
import { bookCatalog } from '../catalog.ts'
import { downloadBlob } from '../infrastructure/download.ts'

const route = useRoute()
const router = useRouter()
const association = computed(() => bookCatalog.find(route.query.entry))
const { books, loaded, busy, error, message, importFiles, downloadBook, toggleTrashed, updateMetadata, reextract } = usePrivateLibrary()
const trashed = ref(false)
const query = ref('')
const editions = computed(() => books.value.map(bookCatalog.describe))
const associatedBook = computed(() => association.value && preferredCopy(editions.value, association.value.id))
const visible = computed(() => filterBookEditions(editions.value, { query: query.value, trashed: trashed.value }))
const editingBookId = ref<string | null>(null)
const editingBook = computed(() => editions.value.find(edition => edition.book.id === editingBookId.value) || null)
const dropError = ref('')
const editingItem = computed<MediaItem | null>(() => {
  const edition = editingBook.value
  if (!edition) return null
  return edition.item || { id: `private-book-${edition.book.id.slice(0, 14)}`, kind: 'book', status: 'unmarked', title: edition.title, tags: [] }
})

// Resolve once on entry (including query-only navigation). Importing files leaves the import receipt visible.
watch([association, loaded], () => {
  const copy = associatedBook.value
  if (route.name === 'library' && loaded.value && copy) void router.replace({ name: 'reader', params: { bookId: copy.id } })
})

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...(input.files || [])]
  await importFiles(files, association.value?.id)
  dropError.value = ''
  input.value = ''
}
async function handleDrop(files: File[]) {
  const result = filterEbookFiles(files)
  dropError.value = result.rejected.length ? `已忽略 ${result.rejected.map(file => file.name).join('、')}，仅支持 EPUB / PDF。` : ''
  if (result.accepted.length) await importFiles(result.accepted, association.value?.id)
}
const { isDragging, dragEnter, dragOver, dragLeave, drop } = useFileDrop(handleDrop)
async function download(book: typeof books.value[number]) {
  const stored = await downloadBook(book)
  if (stored) downloadBlob(stored.blob, stored.filename)
}
function editBook(edition: BookEdition) { editingBookId.value = edition.book.id }
function openEditingReader() {
  const edition = editingBook.value
  if (!edition) return
  editingBookId.value = null
  void router.push({ name: 'reader', params: { bookId: edition.book.id } })
}
async function saveBookInfo(patch: Partial<MediaItem>) {
  const edition = editingBook.value
  if (!edition) return
  await updateMetadata(edition.book, { ...patch, tags: patch.tags || [] })
  editingBookId.value = null
}
async function reextractBook() {
  const edition = editingBook.value
  if (!edition) return
  await reextract(edition.book)
}
</script>

<template>
  <div class="standalone-page" @dragenter="dragEnter" @dragover="dragOver" @dragleave="dragLeave" @drop="drop"><PageHeader /><main class="private-library-page" aria-labelledby="private-title">
    <input id="library-file-input" type="file" accept=".epub,.pdf,application/epub+zip,application/pdf" multiple :disabled="busy" aria-label="选择电子书" class="sr-only" @change="upload">
    <header class="private-header"><LibraryBig :size="21" /><div class="private-title-row"><h1 id="private-title">我的电子书</h1><span>{{ books.filter(book => !book.trashed).length }}</span></div><label for="library-file-input" class="private-import icon-button" :class="{ 'is-disabled': busy }" title="导入电子书" aria-label="导入电子书"><LoaderCircle v-if="busy" :size="20" class="spin" /><Upload v-else :size="20" /></label></header>
    <div v-if="loaded && association && !associatedBook" class="private-association" role="status">
      <div class="private-association__info"><LibraryBig :size="16" /><span>当前浏览器尚未导入《{{ association.title }}》，请选择本机 EPUB 或 PDF 文件</span></div>
      <label for="library-file-input" class="button button--primary private-association__action" :class="{ 'is-disabled': busy }"><Upload :size="15" />选择文件</label>
    </div>
    <div v-if="books.length" class="private-search-row"><label class="search-field"><Search :size="17" /><input v-model="query" type="search" aria-label="搜索电子书" placeholder="搜索电子书"></label><label class="checkbox-label"><input v-model="trashed" type="checkbox">已移出</label></div>
    <p v-if="error && message" class="private-message form-error" role="alert">{{ message }}</p>
    <p v-if="dropError" class="private-message form-error" role="alert">{{ dropError }}</p>
    <div v-if="!loaded && !error" class="private-empty" role="status"><LoaderCircle :size="24" class="spin" /><p>正在读取书架…</p></div>
    <div v-else-if="loaded && !visible.length" class="private-empty">
      <BookPlus :size="30" />
      <p>{{ query ? '没有找到' : trashed ? '没有已移出的电子书' : '导入 EPUB 或 PDF' }}</p>
      <label v-if="!query && !trashed" for="library-file-input" class="button" :class="{ 'is-disabled': busy }"><Upload :size="16" />选择电子书</label>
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
    <p class="private-footnote"><LockKeyhole :size="13" />文件仅存本机，请保留原件</p>
  </main></div>
  <MediaDetail v-if="editingBook" :item="editingItem" :private-book="editingBook.book" @close="editingBookId = null" @private="openEditingReader" @update-info="saveBookInfo" @reextract="reextractBook" />
  <Transition name="toast"><div v-if="message && !error" class="toast" role="status" aria-live="polite"><Check :size="17" />{{ message }}</div></Transition>
  <FileDropOverlay :open="isDragging" />
</template>
