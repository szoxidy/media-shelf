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

  const catalogIds = new Set(publicItems.map(item => item.id))
  const archivedRecords = computed(() => demo.value ? [] : Object.values(records.value).filter(record => !catalogIds.has(record.id)))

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
      onNotice(demo.value ? '已更新示例，离开页面后还原' : '已保存')
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : '保存失败，请重试。'
    }
  }

  watch([items, archivedRecords], ([value, archived]) => {
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
    const data = archived.length ? { items: value, archivedRecords: archived } : { items: value }
    exportHref.value = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  }, { immediate: true })

  onMounted(async () => {
    try {
      const loaded = await listPersonalRecords()
      if (!active) return
      const historicalExamples = loaded.filter(record => record.id.startsWith('example-'))
      demoRecords.value = { ...Object.fromEntries(historicalExamples.map(record => [record.id, record])), ...demoRecords.value }
      records.value = Object.fromEntries(loaded.filter(record => !record.id.startsWith('example-')).map(record => [record.id, record]))
    } catch {
      if (active) onNotice('本机存储暂时不可用')
    }
  })

  onBeforeUnmount(() => {
    active = false
    if (exportHref.value) URL.revokeObjectURL(exportHref.value)
  })

  return { items, records, archivedRecords, saveError, exportHref, saveRecord, removeRecord, clearSaveError }
}
