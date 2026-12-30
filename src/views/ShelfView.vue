<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useTheme } from '../composables/useTheme.ts'
import { useShelfQuery } from '../composables/useShelfQuery.ts'
import { useDailySpotlight } from '../composables/useDailySpotlight.ts'
import { useShelfLibrary } from '../composables/useShelfLibrary.ts'
import { useToast } from '../composables/useToast.ts'
import {
  Compass, BookMarked, BookText, ChartNoAxesColumn, Clapperboard, Tv, NotebookPen, PanelLeft, PanelLeftClose,
  Search, LayoutGrid, List, Sun, Moon, Upload, Ellipsis, LibraryBig, Cloud,
  Brain, Users, Orbit, Info, Plus,
  ArrowUpRight, ArrowDownWideNarrow, ArrowLeft, ChevronRight, RotateCcw, FlaskConical,
} from '@lucide/vue'
import AppToast from '../components/AppToast.vue'
import MediaCard from '../components/MediaCard.vue'
import ShelfSpotlight from '../components/ShelfSpotlight.vue'
import SelectMenu from '../components/SelectMenu.vue'
import BaseDialog from '../components/BaseDialog.vue'
import MediaDetail from '../components/MediaDetail.vue'
import FileDropOverlay from '../components/FileDropOverlay.vue'
import ReviewText from '../components/ReviewText.vue'
import SyncDialog from '../components/SyncDialog.vue'
import { isMediaKind, kindLabels, shelfStatuses, statusLabel } from '../domain/library.ts'
import type { MediaItem, MediaKind, ShelfStatus } from '../domain/library.ts'
import {
  belongsToSection, clearedFilters, featuredTopics, filterMedia, hasShelfFilters,
  mediaKinds, sectionLabels, shelfGroups, sortOptions,
} from '../domain/shelf-query.ts'
import type { FeaturedTopicName, ShelfSection } from '../domain/shelf-query.ts'
import { statusIcons } from '../components/status-icons.ts'
import { dailySpotlight } from '../domain/spotlight.ts'
import { siteConfig } from '../config/site.ts'
import { filterEbookFiles, useFileDrop } from '../composables/useFileDrop.ts'

const router = useRouter()
const { dark, toggleTheme } = useTheme()
const { filters, update } = useShelfQuery(router)
const { message: toast, tone: toastTone, nonce: toastNonce, notify } = useToast()
const { day: spotlightDay } = useDailySpotlight()
const demoMode = computed(() => filters.value.demo)
const libraryTitle = ref<HTMLHeadingElement>()
const archiveOpen = ref(false)
const {
  items, records, archivedRecords, userEntryIds, privateBookIdFor, privateBookFor,
  saveError, importing, importStatus, saveRecord, removeRecord, addEntry, removeEntry,
  importEbooks, clearSaveError, updateItemInfo, reextractBook,
} = useShelfLibrary(demoMode, notify)
const searchText = computed({ get: () => filters.value.query, set: query => { void update({ query }) } })
const selectedId = ref<string | null>(null)
const aboutOpen = ref(false)
const syncOpen = ref(false)
const addOpen = ref(false)
const addError = ref('')
const entryDraft = ref({
  kind: 'book' as MediaKind,
  title: '',
  subtitle: '',
  creator: '',
  publisher: '',
  year: '',
  status: 'unmarked' as ShelfStatus,
  tags: '',
  cover: '',
  summary: '',
})
const kindOptions = mediaKinds.map(value => ({ value, label: kindLabels[value] }))
const draftStatuses = computed(() =>
  shelfStatuses.map(value => ({ value, label: statusLabel({ kind: entryDraft.value.kind, status: value }) })),
)
const sidebarOpen = ref(false)
const sidebarToggle = ref<HTMLButtonElement>()
const sidebarClose = ref<HTMLButtonElement>()
const toolsPanel = ref<HTMLElement>()
const reextracting = ref(false)

const selected = computed(() => items.value.find(item => item.id === selectedId.value) || null)
const filtered = computed(() => filterMedia(items.value, filters.value))
const groups = computed(() => shelfGroups(filtered.value, filters.value))
const spotlightBooks = computed(() => dailySpotlight(items.value, spotlightDay.value))
const topicIcons: Record<FeaturedTopicName, typeof Brain> = {
  '认知与决策': Brain,
  '关系与沟通': Users,
  '自然与科学': Orbit,
}
const topics = computed(() => featuredTopics.map(collection => ({
  ...collection,
  icon: topicIcons[collection.name],
  count: items.value.filter(item => item.tags.includes(collection.name)).length,
})).filter(collection => collection.count > 0))
const hasFilters = computed(() => hasShelfFilters(filters.value))
const headline = computed(() => filters.value.kind === 'all' ? '全部收藏' : sectionLabels[filters.value.kind])
function kindUnit(kind: MediaKind | ShelfSection) {
  if (kind === 'book') return '本'
  if (kind === 'movie' || kind === 'tv') return '部'
  if (kind === 'notes') return '篇'
  return '项'
}
const sectionIcons = { all: Compass, book: BookText, movie: Clapperboard, tv: Tv, notes: NotebookPen }
const nav = (Object.keys(sectionLabels) as ShelfSection[]).map(value => ({ value, title: sectionLabels[value], icon: sectionIcons[value] }))
const activeNav = computed(() => nav.findIndex(entry => entry.value === filters.value.kind))
const filterStatuses: ShelfStatus[] = [...shelfStatuses.filter(status => status !== 'unmarked'), 'unmarked']
const states = computed(() => {
  const kind = isMediaKind(filters.value.kind) ? filters.value.kind : 'book'
  return [
    { value: 'all' as const, title: '全部', icon: Compass },
    ...filterStatuses.map(value => ({ value, title: statusLabel({ kind, status: value }), icon: statusIcons[value] })),
  ]
})

function count(section: ShelfSection) {
  return items.value.filter(item => belongsToSection(item, section)).length
}
function selectKind(kind: ShelfSection) {
  if (groups.value.length && isMediaKind(kind)) window.scrollTo(0, 0)
  void update({ ...clearedFilters, kind })
  sidebarOpen.value = false
}
async function toggleDemo(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement
  const restoreFocus = document.activeElement === trigger
  await update({ demo: !demoMode.value })
  await nextTick()
  if (restoreFocus && !trigger.isConnected && document.activeElement === document.body) {
    libraryTitle.value?.focus({ preventScroll: true })
  }
}
function reset() { void update(clearedFilters) }
function openItem(item: MediaItem) { selectedId.value = item.id; clearSaveError() }
function openPrivate(item?: MediaItem) {
  toolsPanel.value?.hidePopover?.()
  sidebarOpen.value = false
  selectedId.value = null
  const bookId = item ? privateBookIdFor(item.id) : undefined
  if (bookId) {
    void router.push({ name: 'reader', params: { bookId } })
    return
  }
  void router.push({ name: 'library', query: item ? { entry: item.id } : {} })
}
async function saveItemInfo(patch: Partial<MediaItem>) {
  if (!selected.value) return
  try { await updateItemInfo(selected.value.id, patch) }
  catch (cause) { notify(cause instanceof Error ? cause.message : '信息保存失败，请重试。', 'error') }
}
async function reextractSelectedBook() {
  if (!selected.value || reextracting.value) return
  reextracting.value = true
  try { await reextractBook(selected.value.id) }
  catch (cause) { notify(cause instanceof Error ? cause.message : '重新识别失败，请重试。', 'error') }
  finally { reextracting.value = false }
}
function openAddDialog() {
  toolsPanel.value?.hidePopover?.()
  addError.value = ''
  const defaultKind = isMediaKind(filters.value.kind) ? filters.value.kind : 'book'
  entryDraft.value = { kind: defaultKind, title: '', subtitle: '', creator: '', publisher: '', year: '', status: 'unmarked', tags: '', cover: '', summary: '' }
  addOpen.value = true
}
function openSyncDialog() {
  toolsPanel.value?.hidePopover?.()
  syncOpen.value = true
}
function pickCoverFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!/^image\/(?:webp|png|jpeg)$/.test(file.type)) {
    addError.value = '封面仅支持 PNG、JPG 或 WebP 图片。'
    return
  }
  if (file.size > 2 * 1024 * 1024) {
    addError.value = '封面图片请小于 2 MB。'
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      entryDraft.value.cover = reader.result
      addError.value = ''
    }
  }
  reader.onerror = () => { addError.value = '图片读取失败，请重试。' }
  reader.readAsDataURL(file)
}
async function submitEntry() {
  addError.value = ''
  try {
    await addEntry({
      kind: entryDraft.value.kind,
      title: entryDraft.value.title,
      subtitle: entryDraft.value.subtitle,
      creator: entryDraft.value.creator,
      publisher: entryDraft.value.publisher,
      year: entryDraft.value.year,
      status: entryDraft.value.status,
      tags: entryDraft.value.tags.split(/[、,，/\s]+/).filter(Boolean),
      cover: entryDraft.value.cover,
      summary: entryDraft.value.summary,
    })
    addOpen.value = false
  } catch (cause) {
    addError.value = cause instanceof Error ? cause.message : '添加失败，请重试。'
  }
}
async function handleEbookDrop(files: File[]) {
  if (demoMode.value) return
  const { accepted, rejected } = filterEbookFiles(files)
  await importEbooks(accepted, { rejected })
}
const { isDragging, dragEnter, dragOver, dragLeave, drop } = useFileDrop(handleEbookDrop)
async function handleRemoveEntry(id: string) {
  await removeEntry(id)
  if (selectedId.value === id) selectedId.value = null
}
function selectTopic(name: string) {
  void update({ kind: 'book', topic: filters.value.topic === name ? '' : name })
  sidebarOpen.value = false
}
function escapeSidebar(event: KeyboardEvent) {
  if (event.key === 'Escape') sidebarOpen.value = false
}

let drawerSwipe: { id: number; x: number; y: number; closing: boolean } | null = null
function cancelDrawerSwipe() { drawerSwipe = null }

function onShellTouchStart(event: TouchEvent) {
  cancelDrawerSwipe()
  if (!drawerViewport?.matches || event.touches.length !== 1) return
  const target = event.target as Element | null
  if (target?.closest('dialog, [popover], input, textarea, select, [contenteditable], .spotlight-stage')) return
  const touch = event.touches[0]
  if (touch.clientX < 24 || (!sidebarOpen.value && touch.clientX > 120)) return
  drawerSwipe = { id: touch.identifier, x: touch.clientX, y: touch.clientY, closing: sidebarOpen.value }
}
function onShellTouchMove(event: TouchEvent) {
  if (!drawerSwipe) return
  const touch = event.touches[0]
  if (event.touches.length !== 1 || touch.identifier !== drawerSwipe.id) return cancelDrawerSwipe()
  const dx = touch.clientX - drawerSwipe.x
  const dy = Math.abs(touch.clientY - drawerSwipe.y)
  if ((dy > 8 && dy > Math.abs(dx)) || (drawerSwipe.closing ? dx > 8 : dx < -8)) cancelDrawerSwipe()
}
function onShellTouchEnd(event: TouchEvent) {
  const swipe = drawerSwipe
  cancelDrawerSwipe()
  if (!swipe || !drawerViewport?.matches || swipe.closing !== sidebarOpen.value || event.touches.length) return
  const touch = event.changedTouches[0]
  if (touch?.identifier !== swipe.id) return
  const dx = swipe.closing ? swipe.x - touch.clientX : touch.clientX - swipe.x
  const dy = Math.abs(touch.clientY - swipe.y)
  if (dx < 48 || dx <= dy * 1.5) return
  if (event.cancelable) event.preventDefault()
  sidebarOpen.value = !swipe.closing
}

watch(sidebarOpen, async open => {
  await nextTick()
  if (open) {
    sidebarClose.value?.focus({ preventScroll: true })
  } else {
    sidebarToggle.value?.focus({ preventScroll: true })
  }
})

let drawerViewport: MediaQueryList | undefined
function closeSidebarOnWideScreen(event: MediaQueryListEvent) {
  cancelDrawerSwipe()
  if (!event.matches) sidebarOpen.value = false
}
onMounted(() => {
  drawerViewport = window.matchMedia('(max-width: 960px)')
  drawerViewport.addEventListener('change', closeSidebarOnWideScreen)
  window.addEventListener('orientationchange', cancelDrawerSwipe)
  window.addEventListener('blur', cancelDrawerSwipe)
  window.addEventListener('keydown', escapeSidebar)
})
onBeforeUnmount(() => {
  drawerViewport?.removeEventListener('change', closeSidebarOnWideScreen)
  window.removeEventListener('orientationchange', cancelDrawerSwipe)
  window.removeEventListener('blur', cancelDrawerSwipe)
  window.removeEventListener('keydown', escapeSidebar)
})
</script>

<template>
  <div class="app-shell" :class="{ 'app-shell--expanded': sidebarOpen }"
    @dragenter="!demoMode && dragEnter($event)" @dragover="!demoMode && dragOver($event)" @dragleave="!demoMode && dragLeave($event)" @drop="!demoMode && drop($event)"
    @touchstart.passive="onShellTouchStart" @touchmove.passive="onShellTouchMove" @touchcancel="cancelDrawerSwipe" @touchend="onShellTouchEnd">
    <Transition name="scrim">
      <button v-if="sidebarOpen" class="sidebar-scrim" aria-label="关闭导航" @click="sidebarOpen = false"></button>
    </Transition>
    <aside id="shelf-sidebar" class="sidebar" :inert="!sidebarOpen" :aria-hidden="!sidebarOpen" aria-label="书架导航">
      <div class="sidebar-heading">
        <RouterLink class="brand" to="/" aria-label="书页与光影首页"><BookMarked :size="22" /><span>{{ siteConfig.name }}</span></RouterLink>
        <button ref="sidebarClose" class="icon-button" aria-label="收起导航" @click="sidebarOpen = false"><PanelLeftClose :size="19" /></button>
      </div>
      <nav class="side-navigation" aria-label="书影音分类">
        <button v-for="entry in nav" :key="entry.value" :class="{ active: filters.kind === entry.value }" :aria-pressed="filters.kind === entry.value" @click="selectKind(entry.value)">
          <component :is="entry.icon" :size="19" /><span>{{ entry.title }}</span><small>{{ count(entry.value) }}</small>
        </button>
      </nav>
      <div class="side-topics">
        <button v-for="collection in topics" :key="collection.name" :class="{ active: filters.topic === collection.name }" @click="selectTopic(collection.name)">
          <component :is="collection.icon" :size="18" /><span>{{ collection.name }}</span><small>{{ collection.count }}</small>
        </button>
      </div>
      <RouterLink class="private-nav" to="/library"><LibraryBig :size="19" />我的电子书<ChevronRight :size="15" /></RouterLink>
      <div class="sidebar-bottom">
        <a :href="siteConfig.blogUrl" target="_blank" rel="noopener noreferrer">博客<ArrowUpRight :size="15" /></a>
        <span>{{ siteConfig.owner }}</span>
      </div>
    </aside>

    <main class="main-content" :inert="sidebarOpen">
      <header class="page-topbar">
        <div class="topbar-identity">
          <button ref="sidebarToggle" class="icon-button sidebar-toggle" :aria-label="sidebarOpen ? '收起导航' : '展开导航'" :aria-expanded="sidebarOpen" aria-controls="shelf-sidebar" @click="sidebarOpen = !sidebarOpen">
            <PanelLeftClose v-if="sidebarOpen" :size="21" /><PanelLeft v-else :size="21" />
          </button>
          <RouterLink to="/" class="wordmark">{{ siteConfig.name }}</RouterLink>
        </div>
        <div class="topbar-actions">
          <RouterLink class="icon-button" to="/reading" aria-label="我的阅读" title="我的阅读"><ChartNoAxesColumn :size="20" /></RouterLink>
          <RouterLink class="icon-button" aria-label="我的电子书" title="我的电子书" to="/library"><LibraryBig :size="20" /></RouterLink>
          <button class="icon-button theme-toggle" :aria-label="dark ? '切换到浅色模式' : '切换到深色模式'" :title="dark ? '浅色模式' : '深色模式'" @click="toggleTheme">
            <Sun v-if="dark" :size="19" /><Moon v-else :size="19" />
          </button>
          <button class="icon-button" popovertarget="shelf-tools" aria-label="书架工具" title="书架工具"><Ellipsis :size="22" /></button>
          <div id="shelf-tools" ref="toolsPanel" popover class="tools-menu">
            <button v-if="!demoMode" @click="openAddDialog"><Plus :size="18" /><span>添加书影音</span></button>
            <button @click="openPrivate()"><Upload :size="18" /><span>导入电子书</span></button>
            <button @click="openSyncDialog"><Cloud :size="18" /><span>备份与同步</span></button>
            <button v-if="archivedRecords.length" @click="archiveOpen = true; toolsPanel?.hidePopover()"><NotebookPen :size="18" /><span>旧版收藏记录</span></button>
            <button @click="aboutOpen = true; toolsPanel?.hidePopover()"><Info :size="18" /><span>关于</span></button>
          </div>
        </div>
      </header>

      <div class="page-content">
        <nav class="shelf-tabs" aria-label="收藏分类">
          <span class="shelf-tabs-indicator" :style="{ transform: `translateX(${activeNav * 100}%)` }"></span>
          <button v-for="entry in nav" :key="entry.value" :class="{ active: filters.kind === entry.value }" :aria-pressed="filters.kind === entry.value" @click="selectKind(entry.value)">
            <component :is="entry.icon" :size="18" /><span>{{ entry.title }}</span>
          </button>
        </nav>

        <Transition name="spotlight-reveal">
          <div v-if="filters.kind === 'all' && !hasFilters && !demoMode && spotlightBooks.length" class="spotlight-reveal">
            <div class="spotlight-reveal-body">
              <ShelfSpotlight :key="spotlightDay" :items="spotlightBooks" @open="openItem" @read="openPrivate" />
            </div>
          </div>
        </Transition>

        <section class="library-section" aria-labelledby="library-title">
          <div class="library-heading">
            <div class="library-title-row"><h1 id="library-title" ref="libraryTitle" tabindex="-1">{{ filters.topic || headline }}</h1><span>共 {{ filtered.length }} {{ kindUnit(filters.topic ? 'book' : filters.kind) }}</span></div>
            <div class="library-actions">
              <div v-if="demoMode" class="demo-mode">
                <span><FlaskConical :size="14" aria-hidden="true" />示例</span>
                <button class="demo-return" @click="toggleDemo"><ArrowLeft :size="15" aria-hidden="true" />回到收藏</button>
              </div>
              <button v-if="filters.kind === 'notes' && archivedRecords.length" class="text-button" @click="archiveOpen = true"><NotebookPen :size="15" />旧版收藏记录 · {{ archivedRecords.length }}</button>
              <button v-if="!demoMode" class="icon-button" aria-label="添加书影音" title="添加书影音" @click="openAddDialog"><Plus :size="19" /></button>
              <div v-if="filters.kind !== 'notes'" class="library-view">
                <button class="icon-button" :class="{ active: filters.view === 'grid' }" aria-label="封面视图" title="封面" :aria-pressed="filters.view === 'grid'" @click="update({ view: 'grid' })"><LayoutGrid :size="18" /></button>
                <button class="icon-button" :class="{ active: filters.view === 'list' }" aria-label="图文视图" title="图文" :aria-pressed="filters.view === 'list'" @click="update({ view: 'list' })"><List :size="20" /></button>
              </div>
            </div>
          </div>
          <div class="library-toolbar">
            <div class="state-tabs" role="group" aria-label="阅读观看状态">
              <button v-for="entry in states" :key="entry.value" :class="{ active: filters.status === entry.value }" :aria-pressed="filters.status === entry.value" @click="update({ status: entry.value })"><component :is="entry.icon" :size="14" />{{ entry.title }}</button>
            </div>
            <div class="library-search-sort">
              <label class="search-field"><Search :size="17" /><input v-model="searchText" type="search" aria-label="搜索书影音" placeholder="搜索"></label>
              <SelectMenu :model-value="filters.sort" @update:model-value="update({ sort: $event })" label="排序" :options="sortOptions" compact><template #icon><ArrowDownWideNarrow :size="17" /></template></SelectMenu>
            </div>
          </div>
          <div v-if="(filters.kind === 'all' || filters.kind === 'book') && (topics.length || hasFilters)" class="topic-chips" aria-label="主题书单">
            <button v-for="collection in topics" :key="collection.name" :class="{ active: filters.topic === collection.name }" :aria-pressed="filters.topic === collection.name" @click="selectTopic(collection.name)"><component :is="collection.icon" :size="15" />{{ collection.label }}<small>{{ collection.count }}</small></button>
            <button v-if="hasFilters" class="clear-filters" aria-label="清除筛选" title="清除筛选" @click="reset"><RotateCcw :size="15" /></button>
          </div>
          <template v-if="groups.length">
            <section v-for="group in groups" :key="group.kind" class="shelf-group" :aria-labelledby="`group-${group.kind}`">
              <div class="library-title-row">
                <h2 :id="`group-${group.kind}`"><component :is="sectionIcons[group.kind]" :size="17" aria-hidden="true" />{{ kindLabels[group.kind] }}</h2>
                <span>{{ group.total }} {{ kindUnit(group.kind) }}</span>
                <button v-if="group.total > group.items.length" class="text-button" :aria-label="`查看全部${kindLabels[group.kind]}`" @click="selectKind(group.kind)">
                  查看全部<ChevronRight :size="14" aria-hidden="true" />
                </button>
              </div>
              <TransitionGroup :key="demoMode ? 'examples' : 'collection'" name="shelf" tag="div" class="media-grid">
                <MediaCard v-for="item in group.items" :key="item.id" :item="item" view="grid" @open="openItem" />
              </TransitionGroup>
            </section>
          </template>
          <TransitionGroup v-else-if="filtered.length" :key="demoMode ? 'examples' : 'collection'" name="shelf" tag="div" class="media-grid" :class="{ 'media-grid--list': filters.view === 'list' || filters.kind === 'notes' }">
            <MediaCard v-for="item in filtered" :key="item.id" :item="item" :view="filters.kind === 'notes' ? 'list' : filters.view" @open="openItem" />
          </TransitionGroup>
          <div v-else class="empty-state">
            <component :is="sectionIcons[filters.kind]" :size="34" aria-hidden="true" />
            <h2>{{ hasFilters ? '没有找到' : filters.kind === 'notes' ? (archivedRecords.length ? '当前书单还没有札记' : '还没有札记') : `还没有${headline}` }}</h2>
            <button v-if="hasFilters" class="button" @click="reset">清除筛选</button>
            <button v-else-if="!demoMode && !(filters.kind === 'notes' && archivedRecords.length)" class="demo-return" @click="toggleDemo"><FlaskConical :size="15" aria-hidden="true" />查看示例</button>
          </div>
        </section>
        <footer class="page-footer"><span>{{ siteConfig.owner }}</span><button class="icon-button" aria-label="关于书架" title="关于" @click="aboutOpen = true"><Info :size="16" /></button><button class="icon-button" :aria-label="demoMode ? '回到收藏' : '查看示例'" :title="demoMode ? '回到收藏' : '查看示例'" @click="toggleDemo"><FlaskConical :size="16" /></button></footer>
      </div>
    </main>

    <MediaDetail :item="selected" :local="!!(selected && records[selected.id])" :user-created="!!(selected && userEntryIds.has(selected.id))" :private-book="selected ? privateBookFor(selected.id) : undefined" :demo="filters.demo" :save-error="saveError" :reextracting="reextracting" @close="selectedId = null" @private="openPrivate" @save="saveRecord" @reset="removeRecord" @remove-entry="handleRemoveEntry" @update-info="saveItemInfo" @reextract="reextractSelectedBook" />
    <BaseDialog :open="addOpen" title="添加书影音" @close="addOpen = false">
      <div class="add-entry-dialog">
        <h2>添加书影音</h2>
        <form class="record-form" @submit.prevent="submitEntry">
          <div class="record-field"><span>分类</span><SelectMenu v-model="entryDraft.kind" label="作品分类" :options="kindOptions" /></div>
          <div class="record-field"><span>状态</span><SelectMenu v-model="entryDraft.status" label="阅读 / 观看状态" :options="draftStatuses" /></div>
          <label class="record-form__full"><span>名称</span><input v-model="entryDraft.title" type="text" required maxlength="120" placeholder="例如：活着 / 盗梦空间 / 绝命毒师"></label>
          <label><span>作者 / 导演</span><input v-model="entryDraft.creator" type="text" maxlength="80" placeholder="可选"></label>
          <label><span>出版社</span><input v-model="entryDraft.publisher" type="text" maxlength="120" placeholder="可选"></label>
          <label><span>年份</span><input v-model="entryDraft.year" type="text" maxlength="20" placeholder="例如：2023 或 2012–2019"></label>
          <label class="record-form__full"><span>标签</span><input v-model="entryDraft.tags" type="text" maxlength="120" placeholder="空格或顿号分隔，如：科幻 悬疑"></label>
          <div class="record-field record-form__full">
            <span>封面（可选）</span>
            <div class="cover-input-row">
              <input v-model="entryDraft.cover" type="text" aria-label="封面图片链接" placeholder="粘贴 HTTPS 封面链接，或右侧选图">
              <label class="button button--small cover-upload-btn">选图<input type="file" accept="image/png,image/jpeg,image/webp" class="file-input" @change="pickCoverFile"></label>
            </div>
          </div>
          <label class="record-form__full"><span>简介</span><textarea v-model="entryDraft.summary" rows="3" maxlength="1000" placeholder="可选，留一点作品说明。"></textarea></label>
          <p v-if="addError" class="form-error record-form__full" role="alert">{{ addError }}</p>
          <div class="record-form__footer">
            <small>添加后将自动隐藏该分类的初始示意，仅保存在本机浏览器</small>
            <button class="button button--primary" type="submit">添加</button>
          </div>
        </form>
      </div>
    </BaseDialog>
    <BaseDialog :open="archiveOpen" title="旧版收藏记录" @close="archiveOpen = false">
      <div class="archive-records">
        <h2>旧版收藏记录</h2>
        <article v-for="record in archivedRecords" :key="record.id" class="detail-section">
          <h3>{{ record.id }}</h3>
          <p>{{ [statusLabel({ kind: 'book', status: record.status }), record.score === undefined ? '' : `${record.score} / 10`, record.date].filter(Boolean).join(' · ') }}</p>
          <ReviewText v-if="record.review" :text="record.review" :spoiler="record.spoiler" />
        </article>
      </div>
    </BaseDialog>
    <BaseDialog :open="aboutOpen" title="关于书架" compact @close="aboutOpen = false">
      <div class="about-copy">
        <BookMarked :size="30" />
        <h2>{{ siteConfig.name }}</h2>
        <p>{{ siteConfig.owner }} 的个人书影音收藏与本地阅读站。项目代码采用 MIT 协议，全部源码可在 GitHub 查阅。</p>
        <p>网站以纯静态方式运行。导入的电子书、阅读记录和你写下的感想仅保存在当前浏览器，不会上传到服务器。</p>
        <div class="about-links">
          <a class="button button--small" :href="siteConfig.blogUrl" target="_blank" rel="noopener noreferrer">{{ siteConfig.owner }} 的博客<ArrowUpRight :size="15" /></a>
          <a class="button button--small" :href="siteConfig.repoUrl" target="_blank" rel="noopener noreferrer">GitHub 源码<ArrowUpRight :size="15" /></a>
        </div>
      </div>
    </BaseDialog>
    <SyncDialog :open="syncOpen" @close="syncOpen = false" />
    <AppToast :message="importing ? importStatus : toast" :busy="importing" :tone="toastTone" :nonce="toastNonce" />
    <FileDropOverlay :open="isDragging && !demoMode" />
  </div>
</template>
