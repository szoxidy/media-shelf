import { onBeforeUnmount, onMounted, ref } from 'vue'

const ebookExtensions = new Set(['epub', 'pdf', 'mobi', 'azw', 'azw3'])

export function isFileDrag(event: DragEvent) {
  return event.dataTransfer?.types.includes('Files') === true
}

export function filterEbookFiles(files: readonly File[]) {
  const accepted: File[] = []
  const rejected: File[] = []
  for (const file of files) {
    const extension = file.name.toLowerCase().split('.').pop() || ''
    ;(ebookExtensions.has(extension) ? accepted : rejected).push(file)
  }
  return { accepted, rejected }
}

export function createFileDropState(onDrop: (files: File[]) => void) {
  let depth = 0
  let dragging = false

  function reset() {
    depth = 0
    dragging = false
  }

  function dragEnter(event: DragEvent) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    depth++
    dragging = true
  }

  function dragOver(event: DragEvent) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  function dragLeave(event: DragEvent) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    depth = Math.max(0, depth - 1)
    if (!depth) dragging = false
  }

  function drop(event: DragEvent) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    const files = [...(event.dataTransfer?.files || [])]
    reset()
    if (files.length) onDrop(files)
  }

  return { get dragging() { return dragging }, dragEnter, dragOver, dragLeave, drop, reset }
}

export function useFileDrop(onDrop: (files: File[]) => void) {
  const isDragging = ref(false)
  const state = createFileDropState(files => {
    isDragging.value = false
    onDrop(files)
  })

  function syncDragging() {
    isDragging.value = state.dragging
  }
  function dragEnter(event: DragEvent) { state.dragEnter(event); syncDragging() }
  function dragOver(event: DragEvent) { state.dragOver(event); syncDragging() }
  function dragLeave(event: DragEvent) { state.dragLeave(event); syncDragging() }
  function drop(event: DragEvent) { state.drop(event); syncDragging() }
  function reset() { state.reset(); syncDragging() }

  onMounted(() => {
    window.addEventListener('blur', reset)
    window.addEventListener('dragend', reset)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('blur', reset)
    window.removeEventListener('dragend', reset)
    reset()
  })

  return { isDragging, dragEnter, dragOver, dragLeave, drop, reset }
}
