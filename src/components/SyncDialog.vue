<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, Cloud, Download, Eye, EyeOff, KeyRound, RefreshCw, Upload } from '@lucide/vue'
import BaseDialog from './BaseDialog.vue'
import { useShelfSync } from '../composables/useShelfSync.ts'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const {
  syncUrl,
  passphrase,
  rememberPassphrase,
  lastSyncAt,
  lastVersion,
  busy,
  error,
  status,
  resetFeedback,
  refreshConfig,
  persistPassphrasePreference,
  exportBackup,
  importBackup,
  syncNow,
} = useShelfSync()

const activeTab = ref<'local' | 'cloud'>(syncUrl.value ? 'cloud' : 'local')
const showPassphrase = ref(false)

watch(() => props.open, isOpen => {
  if (!isOpen) {
    showPassphrase.value = false
    return
  }
  refreshConfig()
  resetFeedback()
  activeTab.value = syncUrl.value ? 'cloud' : 'local'
})

const formattedLastSync = computed(() => {
  if (!lastSyncAt.value) return ''
  const date = new Date(lastSyncAt.value)
  if (!Number.isFinite(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${y}/${m}/${d} ${hh}:${mm}`
})

function switchTab(next: 'local' | 'cloud') {
  if (activeTab.value === next) return
  activeTab.value = next
  resetFeedback()
}

async function onPickBackupFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await importBackup(file)
}

function onRememberChange() {
  persistPassphrasePreference()
}
</script>

<template>
  <BaseDialog :open="open" title="备份与同步" @close="emit('close')">
    <div class="sync-dialog">
      <header class="sync-head">
        <div class="sync-head-title">
          <Cloud :size="20" aria-hidden="true" />
          <h2>备份与同步</h2>
        </div>
        <p class="sync-lead">仅包含书影音条目、札记、阅读统计、阅读位置与排版偏好，不含电子书原件。</p>
      </header>

      <div class="sync-tabs" role="tablist" aria-label="备份与同步方式">
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'local'"
          :class="{ active: activeTab === 'local' }"
          @click="switchTab('local')"
        >
          <Download :size="15" aria-hidden="true" />
          <span>本机备份（JSON）</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'cloud'"
          :class="{ active: activeTab === 'cloud' }"
          @click="switchTab('cloud')"
        >
          <Cloud :size="15" aria-hidden="true" />
          <span>云端加密同步</span>
        </button>
      </div>

      <section v-if="activeTab === 'local'" class="sync-panel" role="tabpanel" aria-label="本机备份（JSON）">
        <p class="sync-desc">
          将当前浏览器中的书架记录导出为 JSON 文件保存到本机，或导入已有备份与本机数据自动合并。导入不会覆盖已有电子书原件，阅读时长只增不减。
        </p>
        <div class="sync-local-actions">
          <button type="button" class="button button--primary" :disabled="busy" @click="exportBackup">
            <Download :size="16" aria-hidden="true" />
            <span>导出 JSON 备份</span>
          </button>
          <label class="button sync-file-button" :class="{ 'is-disabled': busy }">
            <Upload :size="16" aria-hidden="true" />
            <span>导入并合并备份</span>
            <input
              type="file"
              accept=".json,application/json"
              class="sr-only"
              :disabled="busy"
              @change="onPickBackupFile"
            >
          </label>
        </div>
      </section>

      <form v-else class="sync-panel sync-cloud-form" role="tabpanel" aria-label="云端加密同步" @submit.prevent="syncNow">
        <label class="sync-field">
          <span>同步服务地址</span>
          <input
            v-model="syncUrl"
            type="url"
            inputmode="url"
            autocomplete="url"
            placeholder="https://sync.example.com"
            required
            :disabled="busy"
          >
        </label>

        <div class="sync-field">
          <label for="sync-passphrase-input" class="sync-field-label">
            <KeyRound :size="14" aria-hidden="true" />
            <span>同步口令</span>
          </label>
          <div class="sync-password-row">
            <input
              id="sync-passphrase-input"
              v-model="passphrase"
              :type="showPassphrase ? 'text' : 'password'"
              autocomplete="off"
              minlength="8"
              placeholder="至少 8 位，用于本机加密与校验"
              required
              :disabled="busy"
            >
            <button
              type="button"
              class="icon-button sync-eye-button"
              :aria-label="showPassphrase ? '隐藏口令' : '显示口令'"
              :title="showPassphrase ? '隐藏口令' : '显示口令'"
              @click="showPassphrase = !showPassphrase"
            >
              <EyeOff v-if="showPassphrase" :size="16" />
              <Eye v-else :size="16" />
            </button>
          </div>
        </div>

        <label class="checkbox-label sync-remember">
          <input v-model="rememberPassphrase" type="checkbox" :disabled="busy" @change="onRememberChange">
          <span>在当前浏览器记住口令</span>
        </label>
        <p class="sync-hint">默认不保存口令；仅在个人信任设备勾选。服务端只保存密文，无法读取任何内容。</p>

        <div v-if="formattedLastSync" class="sync-meta">
          <span>上次同步：{{ formattedLastSync }}</span>
          <span v-if="lastVersion !== undefined">版本 v{{ lastVersion }}</span>
        </div>

        <div class="sync-form-footer">
          <small>两端使用同一地址与口令即可合并同步</small>
          <button type="submit" class="button button--primary" :disabled="busy">
            <RefreshCw :size="15" :class="{ 'sync-spin': busy }" aria-hidden="true" />
            <span>{{ busy ? '同步中…' : '立即同步' }}</span>
          </button>
        </div>
      </form>

      <p v-if="error" class="sync-feedback sync-feedback--error form-error" role="alert">{{ error }}</p>
      <p v-else-if="status" class="sync-feedback sync-feedback--ok" role="status">
        <Check :size="15" aria-hidden="true" />
        <span>{{ status }}</span>
      </p>
    </div>
  </BaseDialog>
</template>

<style scoped>
.sync-dialog {
  display: grid;
  gap: 18px;
}

.sync-head {
  display: grid;
  gap: 8px;
}

.sync-head-title {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--ink);
}

.sync-head-title > svg {
  color: var(--accent);
}

.sync-head-title h2 {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.25;
}

.sync-lead {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.65;
}

.sync-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-panel);
  background: var(--surface-soft);
}

.sync-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 38px;
  padding: 6px 10px;
  border-radius: var(--radius-control);
  color: var(--muted);
  font-size: 13px;
  transition: background .18s var(--ease), color .18s;
}

.sync-tabs button.active {
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 2px 6px #0000000a;
}

.sync-panel {
  display: grid;
  gap: 14px;
}

.sync-desc {
  color: var(--subtle);
  font-size: 13px;
  line-height: 1.75;
}

.sync-local-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.sync-local-actions > .button {
  flex: 1 1 170px;
}

.sync-file-button {
  position: relative;
  cursor: pointer;
}

.sync-field {
  display: grid;
  gap: 7px;
  min-width: 0;
  color: var(--subtle);
  font-size: 13px;
}

.sync-field > span,
.sync-field-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
}

.sync-field input[type='url'],
.sync-password-row input {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--page);
  color: var(--ink);
  font-size: 13px;
  line-height: 1.5;
  transition: border-color .18s, box-shadow .18s;
}

.sync-field input[type='url']:focus-visible,
.sync-password-row input:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.sync-password-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sync-password-row input {
  flex: 1;
}

.sync-eye-button {
  width: 38px;
  height: 38px;
  border: 1px solid var(--line);
  background: var(--page);
}

.sync-remember {
  font-size: 13px;
  color: var(--subtle);
  cursor: pointer;
}

.sync-hint {
  margin-top: -8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.sync-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--page);
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.sync-form-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 4px;
}

.sync-form-footer small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.55;
}

.sync-feedback {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-control);
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.sync-feedback > svg {
  margin-top: 3px;
}

.sync-feedback--ok {
  background: var(--accent-soft);
  color: var(--accent);
}

.sync-feedback--error {
  border: 1px solid color-mix(in srgb, #ce7575 35%, transparent);
  background: color-mix(in srgb, #ce7575 10%, transparent);
}

.sync-spin {
  animation: sync-spin .9s linear infinite;
}

@keyframes sync-spin {
  to { transform: rotate(360deg); }
}

@media (hover: hover) and (pointer: fine) {
  .sync-tabs button:not(.active):hover {
    color: var(--ink);
  }
}

@media (hover: none) {
  .sync-tabs button {
    min-height: 44px;
  }
}

@media (max-width: 600px) {
  .sync-head-title h2 {
    font-size: 18px;
  }

  .sync-tabs button {
    font-size: 12px;
    gap: 5px;
    padding: 6px 8px;
  }

  .sync-form-footer {
    flex-direction: column;
    align-items: stretch;
  }

  .sync-form-footer .button {
    width: 100%;
  }
}
</style>
