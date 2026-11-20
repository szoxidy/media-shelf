<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { useTheme } from '../composables/useTheme.ts'
import { useShelfQuery } from '../composables/useShelfQuery.ts'
import {
  Library, BookOpen, Clapperboard, Tv, NotebookPen, PanelLeft, PanelLeftClose,
  Search, LayoutGrid, List, Sun, Moon, Download, Upload, Ellipsis, Check,
  Brain, Users, Orbit, Info,
  ArrowUpRight, ArrowDownWideNarrow, RotateCcw, FlaskConical, UserRound,
} from 'lucide-vue-next'
import MediaCard from '../components/MediaCard.vue'
import ShelfSpotlight from '../components/ShelfSpotlight.vue'
import SelectMenu from '../components/SelectMenu.vue'
import BaseDialog from '../components/BaseDialog.vue'
import MediaDetail from '../components/MediaDetail.vue'
import { isMediaKind, normalizeMedia, shelfStatuses, statusLabel } from '../domain/library.ts'
import { belongsToSection, clearedFilters, filterMedia, sectionLabels, sortOptions } from '../domain/shelf-query.ts'
import type { ShelfSection } from '../domain/shelf-query.ts'
import { statusIcons } from '../components/status-icons.ts'
import { publicItems } from '../catalog.ts'
import { dailySpotlight, nextSpotlightDelay, spotlightDate } from '../domain/spotlight.ts'
import type { MediaItem, PersonalRecord, ShelfStatus } from '../domain/library.ts'
import { listPersonalRecords, savePersonalRecord } from '../domain/private-books.ts'
import rawExamples from '../../data/examples.json'

const router = useRouter()
const { dark, toggleTheme } = useTheme()
const exampleItems = normalizeMedia({ items: rawExamples })
const { filters, update } = useShelfQuery(router)
const searchText = computed({ get: () => filters.value.query, set: query => { void update({ query }) } })
const records = ref<Record<string, PersonalRecord>>({})
const selectedId = ref<string | null>(null)
const aboutOpen = ref(false)
const sidebarOpen = ref(false)
const toolsPanel = ref<HTMLElement>()
const toast = ref('')
const saveError = ref('')
const exportHref = ref('')
let toastTimer: ReturnType<typeof setTimeout>
let spotlightTimer: ReturnType<typeof setTimeout>
const spotlightDay = ref(spotlightDate())
function refreshSpotlight() {
  const now = new Date()
  spotlightDay.value = spotlightDate(now)
  clearTimeout(spotlightTimer)
  spotlightTimer = setTimeout(refreshSpotlight, nextSpotlightDelay(now))
}

const items = computed(() => (filters.value.demo ? exampleItems : publicItems).map(item =>
  records.value[item.id] ? { ...item, ...records.value[item.id] } : item,
))
const selected = computed(() => items.value.find(item => item.id === selectedId.value) || null)
const filtered = computed(() => filterMedia(items.value, filters.value))
const spotlightBooks = computed(() => dailySpotlight(items.value, spotlightDay.value))
const topics = computed(() => [
  { name: '认知与决策', label: '认知', icon: Brain },
  { name: '关系与沟通', label: '关系', icon: Users },
  { name: '自然与科学', label: '科学', icon: Orbit },
].map(collection => ({ ...collection, count: items.value.filter(item => item.tags.includes(collection.name)).length })))
const hasFilters = computed(() => !!filters.value.query || !!filters.value.topic || filters.value.status !== 'all')
const headline = computed(() => filters.value.kind === 'all' ? '全部收藏' : sectionLabels[filters.value.kind])
const sectionIcons = { all: Library, book: BookOpen, movie: Clapperboard, tv: Tv, notes: NotebookPen }
const nav = (Object.keys(sectionLabels) as ShelfSection[]).map(value => ({ value, title: sectionLabels[value], icon: sectionIcons[value] }))
const activeNav = computed(() => nav.findIndex(entry => entry.value === filters.value.kind))
const filterStatuses: ShelfStatus[] = [...shelfStatuses.filter(status => status !== 'unmarked'), 'unmarked']
const states = computed(() => {
  const kind = isMediaKind(filters.value.kind) ? filters.value.kind : 'book'
  return [
    { value: 'all' as const, title: '全部', icon: Library },
    ...filterStatuses.map(value => ({ value, title: statusLabel({ kind, status: value }), icon: statusIcons[value] })),
  ]
})

function count(section: ShelfSection) {
  return items.value.filter(item => belongsToSection(item, section)).length
}
function selectKind(kind: ShelfSection, demo = filters.value.demo) {
  void update({ ...clearedFilters, kind, demo })
  sidebarOpen.value = false
}
function reset() { void update(clearedFilters) }
function openItem(item: MediaItem) { selectedId.value = item.id; saveError.value = '' }
function openPrivate(item?: MediaItem) {
  toolsPanel.value?.hidePopover()
  sidebarOpen.value = false
  selectedId.value = null
  void router.push({ name: 'library', query: item ? { entry: item.id } : {} })
}
function selectTopic(name: string) {
  void update({ kind: 'book', topic: filters.value.topic === name ? '' : name })
  sidebarOpen.value = false
}
function notify(message: string) {
  toast.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 3500)
}
async function save(record: PersonalRecord) {
  try {
    await savePersonalRecord(record)
    records.value = { ...records.value, [record.id]: record }
    notify('已保存')
  } catch (cause) { saveError.value = cause instanceof Error ? cause.message : '保存失败，请重试。' }
}
function escapeSidebar(event: KeyboardEvent) {
  if (event.key === 'Escape') sidebarOpen.value = false
}

watch(items, value => {
  if (exportHref.value) URL.revokeObjectURL(exportHref.value)
  exportHref.value = URL.createObjectURL(new Blob([JSON.stringify({ items: value }, null, 2)], { type: 'application/json' }))
}, { immediate: true })
onMounted(async () => {
  window.addEventListener('keydown', escapeSidebar)
  window.addEventListener('focus', refreshSpotlight)
  refreshSpotlight()
  try { records.value = Object.fromEntries((await listPersonalRecords()).map(record => [record.id, record])) }
  catch { notify('本机存储暂时不可用') }
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', escapeSidebar)
  window.removeEventListener('focus', refreshSpotlight)
  if (exportHref.value) URL.revokeObjectURL(exportHref.value)
  clearTimeout(toastTimer)
  clearTimeout(spotlightTimer)
})
</script>

<template>
  <div class="app-shell" :class="{ 'app-shell--expanded': sidebarOpen }">
    <Transition name="scrim">
      <button v-if="sidebarOpen" class="sidebar-scrim" aria-label="关闭导航" @click="sidebarOpen = false"></button>
    </Transition>
    <aside id="shelf-sidebar" class="sidebar" :inert="!sidebarOpen" :aria-hidden="!sidebarOpen" aria-label="书架导航">
      <div class="sidebar-heading">
        <RouterLink class="brand" to="/" aria-label="书页与光影首页"><BookOpen :size="23" /><span>书页与光影</span></RouterLink>
        <button class="icon-button" aria-label="收起导航" @click="sidebarOpen = false"><PanelLeftClose :size="19" /></button>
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
      <RouterLink class="private-nav" to="/library"><BookOpen :size="19" />我的电子书<ArrowUpRight :size="15" /></RouterLink>
      <div class="sidebar-bottom">
        <a href="https://blog.szoxidy.com/" target="_blank" rel="noopener noreferrer"><ArrowUpRight :size="17" />博客</a>
        <span>Szoxidy</span>
      </div>
    </aside>

    <main class="main-content">
      <header class="page-topbar">
        <div class="topbar-identity">
          <button class="icon-button sidebar-toggle" :aria-label="sidebarOpen ? '收起导航' : '展开导航'" :aria-expanded="sidebarOpen" aria-controls="shelf-sidebar" @click="sidebarOpen = !sidebarOpen">
            <PanelLeftClose v-if="sidebarOpen" :size="21" /><PanelLeft v-else :size="21" />
          </button>
          <RouterLink to="/" class="wordmark">书页与光影<span class="wordmark-dot"></span></RouterLink>
        </div>
        <div class="topbar-actions">
          <RouterLink class="icon-button" to="/reading" aria-label="我的阅读" title="我的阅读"><UserRound :size="20" /></RouterLink>
          <RouterLink class="icon-button" aria-label="我的电子书" title="我的电子书" to="/library"><BookOpen :size="20" /></RouterLink>
          <button class="icon-button theme-toggle" :aria-label="dark ? '切换到浅色模式' : '切换到深色模式'" :title="dark ? '浅色模式' : '深色模式'" @click="toggleTheme">
            <Transition name="theme-icon" mode="out-in"><Sun v-if="dark" :size="19" /><Moon v-else :size="19" /></Transition>
          </button>
          <button class="icon-button" popovertarget="shelf-tools" aria-label="书架工具" title="书架工具"><Ellipsis :size="22" /></button>
          <div id="shelf-tools" ref="toolsPanel" popover class="tools-menu">
            <a :href="exportHref" :download="filters.demo ? 'shelf-examples.json' : 'shelf-collection.json'" @click="toolsPanel?.hidePopover()"><Download :size="18" /><span>导出清单</span></a>
            <button @click="openPrivate()"><Upload :size="18" /><span>导入电子书</span></button>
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

        <ShelfSpotlight v-if="filters.kind === 'all' && !hasFilters && !filters.demo" :key="spotlightDay" :items="spotlightBooks" @open="openItem" @read="openPrivate" />

        <div v-if="filters.demo" class="demo-notice"><FlaskConical :size="16" /><span>示例</span><button class="text-button" @click="selectKind('all', false)">回到收藏</button></div>

        <section class="library-section" aria-labelledby="library-title">
          <div class="library-heading">
            <div class="library-title-row"><h1 id="library-title">{{ filters.topic || headline }}</h1><span>{{ filtered.length }}</span></div>
            <div class="library-view">
              <button class="icon-button" :class="{ active: filters.view === 'grid' }" aria-label="封面视图" title="封面" :aria-pressed="filters.view === 'grid'" @click="update({ view: 'grid' })"><LayoutGrid :size="18" /></button>
              <button class="icon-button" :class="{ active: filters.view === 'list' }" aria-label="图文视图" title="图文" :aria-pressed="filters.view === 'list'" @click="update({ view: 'list' })"><List :size="20" /></button>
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
          <div v-if="filters.kind === 'all' || filters.kind === 'book'" class="topic-chips" aria-label="主题书单">
            <button v-for="collection in topics" :key="collection.name" :class="{ active: filters.topic === collection.name }" :aria-pressed="filters.topic === collection.name" @click="selectTopic(collection.name)"><component :is="collection.icon" :size="15" />{{ collection.label }}<small>{{ collection.count }}</small></button>
            <button v-if="hasFilters" class="clear-filters" aria-label="清除筛选" title="清除筛选" @click="reset"><RotateCcw :size="15" /></button>
          </div>
          <TransitionGroup v-if="filtered.length" name="shelf" tag="div" class="media-grid" :class="{ 'media-grid--list': filters.view === 'list' || filters.kind === 'notes' }">
            <MediaCard v-for="item in filtered" :key="item.id" :item="item" :view="filters.kind === 'notes' ? 'list' : filters.view" @open="openItem" />
          </TransitionGroup>
          <div v-else class="empty-state">
            <component :is="filters.kind === 'notes' ? NotebookPen : filters.kind === 'movie' ? Clapperboard : Tv" :size="34" />
            <h2>{{ hasFilters ? '没有找到' : filters.kind === 'notes' ? '还没有札记' : `还没有${headline}` }}</h2>
            <button v-if="hasFilters" class="button" @click="reset">清除筛选</button>
            <button v-else class="text-button" @click="update({ demo: true })">查看示例</button>
          </div>
        </section>
        <footer class="page-footer"><span>Szoxidy</span><button class="icon-button" aria-label="关于书架" title="关于" @click="aboutOpen = true"><Info :size="16" /></button><button class="icon-button" :aria-label="filters.demo ? '回到真实收藏' : '体验示例书影音'" title="示例" @click="selectKind('all', !filters.demo)"><FlaskConical :size="16" /></button></footer>
      </div>
    </main>

    <MediaDetail :item="selected" :local="!!(selected && records[selected.id])" :demo="filters.demo" :save-error="saveError" @close="selectedId = null" @private="openPrivate" @save="save" />
    <BaseDialog :open="aboutOpen" title="关于书架" @close="aboutOpen = false">
      <div class="about-copy">
        <BookOpen :size="30" />
        <h2>书页与光影</h2>
        <p>Szoxidy 的藏书、片单与随手写下的感想。</p>
        <p>电子书与新标记仅存于当前浏览器，请保留原文件。清除网站数据或更换设备后，需要重新导入。</p>
        <p>代码采用 MIT 许可，作品与封面保留各自权利。</p>
        <a class="text-button" href="https://blog.szoxidy.com/" target="_blank" rel="noopener noreferrer">
          Szoxidy 的博客<ArrowUpRight :size="15" />
        </a>
      </div>
    </BaseDialog>
    <Transition name="toast"><div v-if="toast" class="toast" role="status"><Check :size="17" />{{ toast }}</div></Transition>
  </div>
</template>
