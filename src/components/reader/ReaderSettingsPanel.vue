<script setup lang="ts">
import { Check, ChevronRight, Columns2, MoveHorizontal, MoveVertical, Palette, RotateCcw, ScrollText, Type, WandSparkles, X } from '@lucide/vue'
import { isFoliateFormat } from '../../domain/ebook-file.ts'
import type { EbookFormat } from '../../domain/ebook-file.ts'
import { readerThemes } from '../../domain/reader-appearance.ts'
import type { PageLayout } from '../../domain/reader-layout.ts'
import { readerRanges } from '../../domain/reader-preferences.ts'
import type { ReaderPreferences } from '../../domain/reader-preferences.ts'
import ReaderFontPicker from './ReaderFontPicker.vue'
import ReaderSlider from './ReaderSlider.vue'

defineProps<{
  open: boolean
  format?: EbookFormat
  stageWidth: number
  preferences: ReaderPreferences
  lineHeightPercent: number
  weightChoices: ReadonlyArray<{ value: number; label: string }>
}>()

const tab = defineModel<'type' | 'theme'>('tab', { required: true })
const emit = defineEmits<{
  close: []
  reset: []
  comfortable: []
  'update-preferences': [patch: Partial<ReaderPreferences>]
  'follow-system': [enabled: boolean]
  'set-pages': [pages: PageLayout]
}>()

function patch(update: Partial<ReaderPreferences>) {
  emit('update-preferences', update)
}
</script>

<template>
  <Transition name="reader-panel">
    <section v-if="open" class="reader-settings" aria-label="阅读设置">
      <div class="reader-panel-heading">
        <div class="reader-settings-tabs" role="tablist" aria-label="阅读设置分类">
          <button v-if="isFoliateFormat(format)" id="reader-type-tab" role="tab" :aria-selected="tab === 'type'" aria-controls="reader-type-panel" @click="tab = 'type'"><Type :size="17" />排版</button>
          <button id="reader-theme-tab" role="tab" :aria-selected="tab === 'theme'" aria-controls="reader-theme-panel" @click="tab = 'theme'"><Palette :size="16" />外观</button>
        </div>
        <button class="icon-button" aria-label="重置阅读设置" title="重置" @click="emit('reset')"><RotateCcw :size="17" /></button>
        <button class="icon-button" aria-label="收起阅读设置" @click="emit('close')"><X :size="18" /></button>
      </div>
      <div class="reader-settings-scroll">
        <div v-if="tab === 'type' && isFoliateFormat(format)" id="reader-type-panel" class="reader-type-panel" role="tabpanel" aria-labelledby="reader-type-tab">
          <button class="reader-comfort" type="button" @click="emit('comfortable')"><WandSparkles :size="15" />舒适排版</button>
          <ReaderSlider :model-value="preferences.fontSize" class="reader-slider--full" label="字号" v-bind="readerRanges.fontSize" @update:model-value="patch({ fontSize: $event })">
            <template #start><span class="reader-size-small">A</span></template>
            <template #end><span class="reader-size-large">A</span></template>
          </ReaderSlider>
          <ReaderSlider :model-value="preferences.margin" label="边距" v-bind="readerRanges.margin" @update:model-value="patch({ margin: $event })">
            <template #icon><MoveHorizontal :size="14" /></template>
          </ReaderSlider>
          <ReaderSlider :model-value="lineHeightPercent" label="行距" v-bind="readerRanges.lineHeightPercent" :format="value => `${value}%`" @update:model-value="patch({ lineHeight: $event / 100 })">
            <template #icon><MoveVertical :size="14" /></template>
          </ReaderSlider>
          <div class="reader-setting-row">
            <span>字体</span>
            <ReaderFontPicker :model-value="preferences.font" @update:model-value="patch({ font: $event })" />
          </div>
          <div class="reader-setting-row">
            <span>字重</span>
            <div class="reader-segments" role="group" aria-label="字重">
              <button v-for="weight in weightChoices" :key="weight.value" :aria-pressed="preferences.fontWeight === weight.value" :style="{ fontWeight: weight.value }" @click="patch({ fontWeight: weight.value })">{{ weight.label }}</button>
            </div>
          </div>
          <label class="reader-setting-row">
            <span>首行缩进</span>
            <input :checked="preferences.indent" type="checkbox" class="reader-switch" role="switch" aria-label="首行缩进" @change="patch({ indent: ($event.target as HTMLInputElement).checked })">
          </label>
          <details class="reader-text-options">
            <summary>文字整理<ChevronRight :size="14" /></summary>
            <label class="reader-setting-row">
              <span>英文标点</span>
              <input :checked="preferences.punctuation" type="checkbox" class="reader-switch" role="switch" aria-label="英文标点" @change="patch({ punctuation: ($event.target as HTMLInputElement).checked })">
            </label>
            <label class="reader-setting-row">
              <span>中西文间距</span>
              <input :checked="preferences.spacing" type="checkbox" class="reader-switch" role="switch" aria-label="中西文间距" @change="patch({ spacing: ($event.target as HTMLInputElement).checked })">
            </label>
            <p>中文, English 1 ~ 5</p>
          </details>
          <div class="reader-setting-row">
            <span>翻页</span>
            <div class="reader-segments" role="group" aria-label="翻页方式">
              <button :aria-pressed="preferences.flow === 'paginated'" @click="patch({ flow: 'paginated' })"><Columns2 :size="15" />左右</button>
              <button :aria-pressed="preferences.flow === 'scrolled-doc'" @click="patch({ flow: 'scrolled-doc' })"><ScrollText :size="15" />滚动</button>
            </div>
          </div>
        </div>
        <div v-if="tab === 'theme'" id="reader-theme-panel" class="reader-theme-panel" role="tabpanel" aria-labelledby="reader-theme-tab">
          <div class="reader-theme-options" role="group" aria-label="阅读主题">
            <button v-for="(theme, key) in readerThemes" :key="key" :aria-label="`使用${theme.label}主题`" :aria-pressed="preferences.theme === key" :style="{ '--swatch-paper': theme.paper, '--swatch-ink': theme.ink }" @click="patch({ theme: key })">
              <span class="reader-theme-sample">Aa<Check v-if="preferences.theme === key" :size="13" /></span>
              <span>{{ theme.label }}</span>
            </button>
          </div>
          <label class="reader-setting-row">
            <span>跟随系统</span>
            <input type="checkbox" class="reader-switch" role="switch" aria-label="跟随系统外观" :checked="preferences.theme === 'system'" @change="emit('follow-system', ($event.target as HTMLInputElement).checked)">
          </label>
        </div>
        <div v-if="stageWidth >= 640" class="reader-setting-row reader-layout-setting">
          <span>页面</span>
          <div class="reader-segments" role="group" aria-label="页面布局">
            <button :aria-pressed="preferences.pages === 'auto'" @click="emit('set-pages', 'auto')">自动</button>
            <button :aria-pressed="preferences.pages === 'single'" @click="emit('set-pages', 'single')">单页</button>
            <button :aria-pressed="preferences.pages === 'double'" :disabled="stageWidth < 640 || (isFoliateFormat(format) && preferences.flow !== 'paginated')" @click="emit('set-pages', 'double')">双页</button>
          </div>
        </div>
      </div>
    </section>
  </Transition>
</template>
