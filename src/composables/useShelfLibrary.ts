import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { exampleItems, publicItems } from '../catalog.ts'
import type { PersonalRecord } from '../domain/library.ts'
import { listPersonalRecords, savePersonalRecord } from '../storage/personal-records.ts'

export function useShelfLibrary(demo: Ref<boolean>, onNotice: (message: string) => void) {
  const records = ref<Record<string, PersonalRecord>>({})
  const saveError = ref('')
  const exportHref = ref('')
  let active = true

  const items = computed(() => (demo.value ? exampleItems : publicItems).map(item =>
    records.value[item.id] ? { ...item, ...records.value[item.id] } : item,
  ))

  function clearSaveError() {
    saveError.value = ''
  }

  async function saveRecord(record: PersonalRecord) {
    saveError.value = ''
    try {
      await savePersonalRecord(record)
      records.value = { ...records.value, [record.id]: record }
      onNotice('已保存')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '保存失败，请重试。'
    }
  }

  watch(items, value => {
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
    exportHref.value = URL.createObjectURL(new Blob([JSON.stringify({ items: value }, null, 2)], { type: 'application/json' }))
  }, { immediate: true })

  onMounted(async () => {
    try {
      const loaded = await listPersonalRecords()
      if (active) records.value = Object.fromEntries(loaded.map(record => [record.id, record]))
    } catch {
      if (active) onNotice('本机存储暂时不可用')
    }
  })

  onBeforeUnmount(() => {
    active = false
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
  })

  return { items, records, saveError, exportHref, saveRecord, clearSaveError }
}
