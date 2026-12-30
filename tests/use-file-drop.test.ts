import assert from 'node:assert/strict'
import test from 'node:test'
import { createFileDropState, filterEbookFiles } from '../src/composables/useFileDrop.ts'

function dragEvent(types: string[], files: File[] = []) {
  return {
    dataTransfer: { types, files, dropEffect: 'none' },
    preventDefault() {},
  } as unknown as DragEvent
}

test('filters supported EPUB, MOBI, AZW3 and PDF files by extension', () => {
  const files = [
    new File(['epub'], 'Book.EPUB'),
    new File(['mobi'], 'novel.mobi'),
    new File(['azw3'], 'edition.AZW3'),
    new File(['pdf'], 'guide.pdf'),
    new File(['text'], 'notes.txt'),
  ]
  const result = filterEbookFiles(files)
  assert.deepEqual(result.accepted.map(file => file.name), ['Book.EPUB', 'novel.mobi', 'edition.AZW3', 'guide.pdf'])
  assert.deepEqual(result.rejected.map(file => file.name), ['notes.txt'])
})

test('activates the drag state only for file drags and resets nested enter/leave events', () => {
  const dropped: string[][] = []
  const state = createFileDropState(files => dropped.push(files.map(file => file.name)))
  const textDrag = dragEvent(['text/plain'])
  state.dragEnter(textDrag)
  assert.equal(state.dragging, false)

  const fileDrag = dragEvent(['Files'])
  state.dragEnter(fileDrag)
  state.dragEnter(fileDrag)
  assert.equal(state.dragging, true)
  state.dragLeave(fileDrag)
  assert.equal(state.dragging, true)
  state.dragLeave(fileDrag)
  assert.equal(state.dragging, false)

  const files = [new File(['epub'], 'book.epub')]
  state.dragEnter(dragEvent(['Files'], files))
  state.drop(dragEvent(['Files'], files))
  assert.deepEqual(dropped, [['book.epub']])
  assert.equal(state.dragging, false)
})
