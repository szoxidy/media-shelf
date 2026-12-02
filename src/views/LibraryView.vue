<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { Upload, BookOpen, Download, ArchiveRestore, Archive, FileText, LockKeyhole, LoaderCircle, Search } from 'lucide-vue-next'
import PageHeader from '../components/PageHeader.vue'
import CoverImage from '../components/CoverImage.vue'
import { usePrivateLibrary } from '../composables/usePrivateLibrary.ts'
import { filterBookEditions, preferredCopy } from '../domain/book-display.ts'
import { bookCatalog } from '../catalog.ts'
import { downloadBlob } from '../infrastructure/download.ts'

const route = useRoute()
const router = useRouter()
const association = computed(() => bookCatalog.find(route.query.entry))
const { books, loaded, busy, error, message, importFiles, downloadBook, toggleTrashed } = usePrivateLibrary()
const trashed = ref(false)
const query = ref('')
const fileInput = ref<HTMLInputElement>()
const editions = computed(() => books.value.map(bookCatalog.describe))
const associatedBook = computed(() => association.value && preferredCopy(editions.value, association.value.id))
const visible = computed(() => filterBookEditions(editions.value, { query: query.value, trashed: trashed.value }))

// Resolve once on entry (including query-only navigation). Importing files leaves the import receipt visible.
watch([association, loaded], () => {
  const copy = associatedBook.value
  if (route.name === 'library' && loaded.value && copy) void router.replace({ name: 'reader', params: { bookId: copy.id } })
})

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...(input.files || [])]
  await importFiles(files, association.value?.id)
  input.value = ''
}
async function download(book: typeof books.value[number]) {
  const stored = await downloadBook(book)
  if (stored) downloadBlob(stored.blob, stored.filename)
}
</script>

<template>
  <div class="standalone-page"><PageHeader /><main class="private-library-page" aria-labelledby="private-title">
    <header class="private-header"><LockKeyhole :size="21" /><h1 id="private-title">我的电子书</h1><span>{{ books.filter(book => !book.trashed).length }}</span><label class="private-import icon-button" :class="{ 'is-disabled': busy }" title="导入电子书"><LoaderCircle v-if="busy" :size="20" class="spin" /><Upload v-else :size="20" /><input ref="fileInput" type="file" accept=".epub,.pdf" multiple :disabled="busy" aria-label="选择电子书" class="file-input" @change="upload"></label></header>
    <p v-if="loaded && association && !associatedBook" class="private-association"><BookOpen :size="16" /><span>{{ association.title }}</span><small>待导入 EPUB / PDF</small></p>
    <div v-if="books.length" class="private-search-row"><label class="search-field"><Search :size="17" /><input v-model="query" type="search" aria-label="搜索电子书" placeholder="搜索电子书"></label><label class="checkbox-label"><input v-model="trashed" type="checkbox">已移出</label></div>
    <p v-if="message" class="private-message" :class="{ 'form-error': error }" role="status" aria-live="polite">{{ message }}</p>
    <div v-if="!loaded && !error" class="private-empty" role="status"><LoaderCircle :size="24" class="spin" /><p>正在读取书架…</p></div>
    <div v-else-if="loaded && !visible.length" class="private-empty">
      <BookOpen :size="32" />
      <p>{{ query ? '没有找到' : trashed ? '没有已移出的电子书' : '导入 EPUB 或 PDF' }}</p>
      <button v-if="!query && !trashed" class="button" :disabled="busy" @click="fileInput?.click()"><Upload :size="16" />选择电子书</button>
      <small v-if="!query && !trashed && !books.length">每个文件不超过 100 MB</small>
    </div>
    <div class="private-books-grid">
      <article v-for="entry in visible" :key="entry.book.id" class="private-book">
        <RouterLink class="private-cover" :class="{ 'private-book--trashed': entry.book.trashed }" :to="entry.book.trashed ? { name: 'library' } : { name: 'reader', params: { bookId: entry.book.id } }" :aria-disabled="entry.book.trashed" :tabindex="entry.book.trashed ? -1 : undefined" :aria-label="`阅读《${entry.title}》`" @click="entry.book.trashed && $event.preventDefault()"><CoverImage v-if="entry.item" :item="entry.item" /><span v-else class="private-file-cover"><FileText :size="28" /><small>{{ entry.book.format.toUpperCase() }}</small></span></RouterLink>
        <RouterLink class="private-title" :to="entry.book.trashed ? { name: 'library' } : { name: 'reader', params: { bookId: entry.book.id } }" :aria-disabled="entry.book.trashed" :tabindex="entry.book.trashed ? -1 : undefined" :title="entry.book.filename" @click="entry.book.trashed && $event.preventDefault()">{{ entry.title }}</RouterLink>
        <small v-if="entry.edition" class="private-edition" :title="entry.edition.detail">{{ entry.edition.label }}</small>
        <div class="private-book-meta"><span>{{ entry.book.format.toUpperCase() }}</span><span>{{ (entry.book.size / 1048576).toFixed(1) }} MB</span></div>
        <div class="private-book-actions"><template v-if="!entry.book.trashed"><button class="icon-button" :aria-label="`下载 ${entry.title}`" title="下载" @click="download(entry.book)"><Download :size="16" /></button></template><button class="icon-button" :aria-label="`${entry.book.trashed ? '恢复' : '移出'} ${entry.title}`" :title="entry.book.trashed ? '恢复' : '移出'" @click="toggleTrashed(entry.book)"><ArchiveRestore v-if="entry.book.trashed" :size="16" /><Archive v-else :size="16" /></button></div>
      </article>
    </div>
    <p class="private-footnote"><LockKeyhole :size="13" />文件仅存本机，请保留原件</p>
  </main></div>
</template>
