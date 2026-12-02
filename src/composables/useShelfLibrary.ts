import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { exampleItems, publicItems } from '../catalog.ts'
import type { PersonalRecord } from '../domain/library.ts'
import { deletePersonalRecord, listPersonalRecords, savePersonalRecord } from '../storage/personal-records.ts'

export function useShelfLibrary(demo: Ref<boolean>, onNotice: (message: string) => void) {
  const records = ref<Record<string, PersonalRecord>>({})
  const demoRecords = ref<Record<string, PersonalRecord>>({})
  const saveError = ref('')
  const exportHref = ref('')
  let active = true

  const items = computed(() => (demo.value ? exampleItems : publicItems).map(item => {
    const record = demo.value ? demoRecords.value[item.id] : records.value[item.id]
    return record ? { ...item, ...record } : item
  }))

  function clearSaveError() {
    saveError.value = ''
  }

  async function removeRecord(id: string) {
    saveError.value = ''
    try {
      if (demo.value) {
        const next = { ...demoRecords.value }
        delete next[id]
        demoRecords.value = next
      } else {
        await deletePersonalRecord(id)
        const next = { ...records.value }
        delete next[id]
        records.value = next
      }
      onNotice('已清除记录')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '记录未能清除，请重试。'
    }
  }

  async function saveRecord(record: PersonalRecord) {
    saveError.value = ''
    try {
      if (demo.value) demoRecords.value = { ...demoRecords.value, [record.id]: record }
      else {
        await savePersonalRecord(record)
        records.value = { ...records.value, [record.id]: record }
      }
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

  return { items, records, saveError, exportHref, saveRecord, removeRecord, clearSaveError }
}
