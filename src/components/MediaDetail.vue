<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, ExternalLink, PencilLine, Save, Star, Trash2 } from 'lucide-vue-next'
import BaseDialog from './BaseDialog.vue'
import CoverImage from './CoverImage.vue'
import ReviewText from './ReviewText.vue'
import SelectMenu from './SelectMenu.vue'
import RatingInput from './RatingInput.vue'
import { isScore, kindLabels, safePublicUrl, shelfStatuses, statusLabel } from '../domain/library.ts'
import { localDay } from '../domain/reading.ts'
import type { MediaItem, PersonalRecord, ShelfStatus } from '../domain/library.ts'
const props = defineProps<{ item: MediaItem | null; local?: boolean; userCreated?: boolean; demo?: boolean; saveError?: string }>()
const emit = defineEmits<{ close: []; private: [item: MediaItem]; save: [record: PersonalRecord]; reset: [id: string]; removeEntry: [id: string] }>()
const editing = ref(false)
const draft = ref({ status: 'unmarked' as ShelfStatus, review: '', score: '', spoiler: false })
watch(() => props.item, item => { editing.value = false; draft.value = { status: item?.status || 'unmarked', review: item?.review || '', score: item?.score === undefined ? '' : String(item.score), spoiler: item?.spoiler || false } })
const statuses = computed(() => shelfStatuses.map(value => ({ value, label: statusLabel({ kind: props.item?.kind || 'book', status: value }) })))
function save() {
  if (!props.item) return
  const score = draft.value.score === '' ? undefined : Number(draft.value.score)
  if (score !== undefined && !isScore(score)) return
  const date = localDay(Date.now())
  emit('save', { id: props.item.id, status: draft.value.status, review: draft.value.review.trim(), score, spoiler: draft.value.spoiler, date })
}
</script>
<template>
  <BaseDialog :open="!!item" :title="item?.title || '作品详情'" wide @close="emit('close')">
    <div v-if="item" class="detail-layout">
      <div class="detail-aside">
        <CoverImage :item="item" eager />
        <a v-if="safePublicUrl(item.readingUrl)" class="detail-read button button--primary" :href="safePublicUrl(item.readingUrl)" target="_blank" rel="noopener noreferrer"><ExternalLink :size="17" />读原文</a>
        <button v-else-if="item.kind === 'book'" class="detail-read button button--primary" @click="emit('private', item)"><BookOpen :size="17" />阅读</button>
      </div>
      <div class="detail-copy">
        <header class="detail-heading">
        <div class="detail-kicker"><span>{{ kindLabels[item.kind] }}</span><span v-if="demo" class="example-pill">示例</span><span v-else-if="userCreated" class="example-pill">自建条目</span><span v-if="local" class="example-pill">本地记录</span></div>
        <h2>{{ item.title }}</h2><p v-if="item.subtitle" class="detail-subtitle">{{ item.subtitle }}</p>
        <p v-if="item.creator" class="detail-author">{{ item.creator }}</p>
        <p v-if="item.publisher || item.year" class="detail-publication">{{ [item.publisher, item.year].filter(Boolean).join(' / ') }}</p>
        <div class="detail-state"><span class="status-label" :class="`status-label--${item.status}`"><span></span>{{ statusLabel(item) }}</span><span v-if="item.score !== undefined" class="detail-rating"><Star :size="15" fill="currentColor" />{{ item.score.toFixed(1) }}<small>/ 10</small></span></div>
        <div v-if="item.tags.length" class="detail-tags"><span v-for="tag in item.tags" :key="tag">{{ tag }}</span></div>
        </header>
        <div class="detail-body">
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
