<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, ExternalLink, PencilLine, RefreshCw, Save, Star, Trash2 } from '@lucide/vue'
import BaseDialog from './BaseDialog.vue'
import CoverImage from './CoverImage.vue'
import ReviewText from './ReviewText.vue'
import SelectMenu from './SelectMenu.vue'
import RatingInput from './RatingInput.vue'
import { isScore, safeCoverUrl, safePublicUrl, shelfStatuses, statusLabel } from '../domain/library.ts'
import { localDay } from '../domain/reading.ts'
import { compressImageFile } from '../infrastructure/image-compression.ts'
import type { PrivateBook } from '../domain/ebook-file.ts'
import type { MediaItem, PersonalRecord, ShelfStatus } from '../domain/library.ts'
const props = defineProps<{ item: MediaItem | null; local?: boolean; userCreated?: boolean; privateBook?: PrivateBook; demo?: boolean; saveError?: string; infoSaveError?: string; reextracting?: boolean }>()
const emit = defineEmits<{ close: []; private: [item: MediaItem]; save: [record: PersonalRecord]; reset: [id: string]; removeEntry: [id: string]; updateInfo: [patch: Partial<MediaItem>]; reextract: [] }>()
const editing = ref(false)
const infoEditing = ref(false)
const infoError = ref('')
const draft = ref({ status: 'unmarked' as ShelfStatus, review: '', score: '', spoiler: false })
const infoDraft = ref({ title: '', subtitle: '', creator: '', publisher: '', year: '', tags: '', cover: '', summary: '' })
type InfoDraft = typeof infoDraft.value
type NormalizedInfo = {
  title: string
  subtitle?: string
  creator?: string
  publisher?: string
  year?: string
  tags: string[]
  cover?: string
  summary?: string
}
let initialInfo: NormalizedInfo | null = null

function normalizeInfoDraft(source: InfoDraft): NormalizedInfo {
  return {
    title: source.title.trim(),
    subtitle: source.subtitle.trim() || undefined,
    creator: source.creator.trim() || undefined,
    publisher: source.publisher.trim() || undefined,
    year: source.year.trim() || undefined,
    tags: source.tags.split(/[、,，/\s]+/).map(tag => tag.trim()).filter(Boolean),
    cover: source.cover.trim() || undefined,
    summary: source.summary.trim() || undefined,
  }
}

function syncInfoDraft(item: MediaItem | null) {
  infoError.value = ''
  infoDraft.value = {
    title: item?.title || '',
    subtitle: item?.subtitle || '',
    creator: item?.creator || '',
    publisher: item?.publisher || '',
    year: item?.year || '',
    tags: item?.tags.join(' ') || '',
    cover: item?.cover || '',
    summary: item?.summary || '',
  }
  initialInfo = item ? normalizeInfoDraft(infoDraft.value) : null
}
watch(() => props.item, (item, previous) => {
  if (item?.id !== previous?.id) {
    editing.value = false
    infoEditing.value = false
  }
  draft.value = { status: item?.status || 'unmarked', review: item?.review || '', score: item?.score === undefined ? '' : String(item.score), spoiler: item?.spoiler || false }
  syncInfoDraft(item)
}, { immediate: true })
const statuses = computed(() => shelfStatuses.map(value => ({ value, label: statusLabel({ kind: props.item?.kind || 'book', status: value }) })))
const canEditInfo = computed(() => !props.demo && (!!props.userCreated || !!props.privateBook))
const readingUrl = computed(() => props.privateBook ? undefined : safePublicUrl(props.item?.readingUrl))
const metaLine = computed(() => {
  if (!props.item) return ''
  return [props.item.creator, props.item.publisher, props.item.year].filter(Boolean).join(' · ')
})
const hasStateLine = computed(() => Boolean(
  props.item
  && (props.item.status !== 'unmarked' || props.item.score !== undefined || props.demo || props.userCreated || props.local),
))
function toggleInfoEditing() {
  infoEditing.value = !infoEditing.value
  if (infoEditing.value) syncInfoDraft(props.item)
}
function save() {
  if (!props.item) return
  const score = draft.value.score === '' ? undefined : Number(draft.value.score)
  if (score !== undefined && !isScore(score)) return
  const date = localDay(Date.now())
  emit('save', { id: props.item.id, status: draft.value.status, review: draft.value.review.trim(), score, spoiler: draft.value.spoiler, date })
}
async function pickInfoCover(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  infoError.value = ''
  try { infoDraft.value.cover = await compressImageFile(file) }
  catch (cause) { infoError.value = cause instanceof Error ? cause.message : '图片处理失败，请重试。' }
}
function saveInfo() {
  if (!props.item) return
  const next = normalizeInfoDraft(infoDraft.value)
  if (!next.title) return
  infoError.value = ''
  const base = initialInfo ?? normalizeInfoDraft({
    title: props.item.title || '',
    subtitle: props.item.subtitle || '',
    creator: props.item.creator || '',
    publisher: props.item.publisher || '',
    year: props.item.year || '',
    tags: props.item.tags.join(' ') || '',
    cover: props.item.cover || '',
    summary: props.item.summary || '',
  })
  const patch: Partial<MediaItem> = {}
  for (const field of ['title', 'subtitle', 'creator', 'publisher', 'year', 'cover', 'summary'] as const) {
    if (next[field] !== base[field]) patch[field] = next[field]
  }
  if (next.tags.length !== base.tags.length || next.tags.some((tag, i) => tag !== base.tags[i])) {
    patch.tags = next.tags
  }
  if (!Object.keys(patch).length) {
    infoEditing.value = false
    return
  }
  if (patch.cover && !safeCoverUrl(patch.cover)) {
    infoError.value = '封面地址无效，仅支持 HTTPS 链接或图片文件。'
    return
  }
  emit('updateInfo', patch)
  infoEditing.value = false
}
</script>
<template>
  <BaseDialog :open="!!item" :title="item?.title || '作品详情'" wide @close="emit('close')">
    <div v-if="item" class="detail-layout">
      <div class="detail-aside">
        <CoverImage :item="item" eager />
      </div>
      <div class="detail-copy">
        <header class="detail-heading">
        <h2>{{ item.title }}</h2><p v-if="item.subtitle" class="detail-subtitle">{{ item.subtitle }}</p>
        <p v-if="metaLine" class="detail-meta">{{ metaLine }}</p>
        <div v-if="hasStateLine" class="detail-state"><span v-if="item.status !== 'unmarked'" class="status-label" :class="`status-label--${item.status}`">{{ statusLabel(item) }}</span><span v-if="item.score !== undefined" class="detail-rating"><Star :size="15" fill="currentColor" />{{ item.score.toFixed(1) }}<small>/ 10</small></span><span v-if="demo" class="example-pill">示例</span><span v-else-if="userCreated" class="example-pill">自建</span><span v-if="local" class="example-pill">本地</span></div>
        <div v-if="item.tags.length" class="detail-tags"><span v-for="tag in item.tags" :key="tag">{{ tag }}</span></div>
        <div v-if="canEditInfo" class="detail-info-actions">
          <button class="text-button" type="button" @click="toggleInfoEditing"><PencilLine :size="14" />{{ infoEditing ? '收起编辑' : '编辑信息' }}</button>
          <button v-if="privateBook" class="text-button" type="button" :disabled="reextracting" @click="emit('reextract')"><RefreshCw :size="14" :class="{ spin: reextracting }" />{{ reextracting ? '识别中…' : '重新识别' }}</button>
        </div>
        </header>
        <div v-if="readingUrl || item.kind === 'book'" class="detail-actions">
          <a v-if="readingUrl" class="detail-read button button--primary" :href="readingUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="17" />读原文</a>
          <button v-else-if="item.kind === 'book'" class="detail-read button button--primary" @click="emit('private', item)"><BookOpen :size="17" />阅读</button>
        </div>
        <div class="detail-body">
        <p v-if="infoSaveError" class="form-error" role="alert">{{ infoSaveError }}</p>
        <Transition name="record-editor">
          <form v-if="infoEditing" class="record-form detail-info-form" @submit.prevent="saveInfo">
            <label class="record-form__full"><span>名称</span><input v-model="infoDraft.title" type="text" required maxlength="160"></label>
            <label><span>副标题</span><input v-model="infoDraft.subtitle" type="text" maxlength="160"></label>
            <label><span>{{ item.kind === 'book' ? '作者' : '导演' }}</span><input v-model="infoDraft.creator" type="text" maxlength="120"></label>
            <label><span>出版社</span><input v-model="infoDraft.publisher" type="text" maxlength="120"></label>
            <label><span>年份</span><input v-model="infoDraft.year" type="text" maxlength="20"></label>
            <label class="record-form__full"><span>标签</span><input v-model="infoDraft.tags" type="text" maxlength="180" placeholder="空格或顿号分隔"></label>
            <div class="record-field record-form__full"><span>封面</span><div class="cover-input-row"><input v-model="infoDraft.cover" type="text" placeholder="粘贴 HTTPS 链接，或右侧选图"><label class="button button--small cover-upload-btn">选图<input type="file" accept="image/png,image/jpeg,image/webp" class="file-input" @change="pickInfoCover"></label><button class="button button--small" type="button" @click="infoDraft.cover = ''">清除</button></div></div>
            <label class="record-form__full"><span>简介</span><textarea v-model="infoDraft.summary" rows="4" maxlength="1200"></textarea></label>
            <p v-if="infoError" class="form-error record-form__full" role="alert">{{ infoError }}</p>
            <div class="record-form__footer"><small>信息仅保存于本机浏览器</small><button class="button button--primary" type="submit"><Save :size="15" />保存信息</button></div>
          </form>
        </Transition>
        <section v-if="item.summary" class="detail-section"><h3>简介</h3><p>{{ item.summary }}</p></section>
        <section class="detail-section detail-review"><div class="section-heading"><h3>{{ item.kind === 'book' ? '札记' : '感想' }}</h3><button class="text-button" @click="editing = !editing"><PencilLine :size="14" />{{ editing ? '收起' : '写感想' }}</button></div>
          <Transition name="record-editor" mode="out-in">
            <div v-if="!editing">
              <ReviewText v-if="item.review" :key="item.id" :text="item.review" :spoiler="item.spoiler" />
              <div v-else class="review-empty"><PencilLine :size="21" /><p>暂无札记</p></div>
            </div>
            <form v-else class="record-form" @submit.prevent="save">
              <div class="record-field"><span>状态</span><SelectMenu v-model="draft.status" label="阅读 / 观看状态" :options="statuses" /></div>
              <div class="record-field"><span>评分</span><RatingInput v-model="draft.score" /></div>
              <label class="record-form__full">感想<textarea v-model="draft.review" rows="5" placeholder="留下一点想法。" maxlength="20000"></textarea></label>
              <label class="checkbox-label record-form__full"><input v-model="draft.spoiler" type="checkbox">包含剧透</label>
              <p v-if="saveError" class="form-error record-form__full" role="alert">{{ saveError }}</p>
              <div class="record-form__footer"><button v-if="local && !demo" class="text-button record-reset" type="button" @click="emit('reset', item.id)"><Trash2 :size="14" />清除记录</button><small v-else>{{ demo ? '示例修改仅在当前页面保留' : '仅保存于本机' }}</small><button class="button button--primary" type="submit"><Save :size="15" />保存</button></div>
            </form>
          </Transition>
        </section>
        <div v-if="safePublicUrl(item.sourceUrl) || safePublicUrl(item.reviewUrl) || (userCreated && !demo)" class="detail-links"><a v-if="safePublicUrl(item.sourceUrl)" :href="safePublicUrl(item.sourceUrl)" target="_blank" rel="noopener noreferrer">作品来源<ExternalLink :size="13" /></a><a v-if="safePublicUrl(item.reviewUrl)" :href="safePublicUrl(item.reviewUrl)" target="_blank" rel="noopener noreferrer">完整感想<ExternalLink :size="13" /></a><button v-if="userCreated && !demo" class="text-button record-reset" type="button" @click="emit('removeEntry', item.id)"><Trash2 :size="14" />移出收藏</button></div>
        </div>
      </div>
    </div>
  </BaseDialog>
</template>
