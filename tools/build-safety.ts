import fs from 'node:fs'
import path from 'node:path'
import { normalizeMedia } from '../src/domain/library.ts'

export function validatePublicDirectory(directory: string, declared: Set<string>) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { recursive: true })) {
    const file = path.join(directory, String(entry))
    if (!fs.statSync(file).isFile()) continue
    const relative = String(entry).replaceAll(path.sep, '/')
    if (!declared.has('/' + relative) || !/^covers\/book-[a-f0-9]{14}\.webp$/.test(relative)) throw Error(`Unexpected public asset; inspect before publishing: ${relative}`)
  }
}
export function validateCatalogs(project: string) {
  const data = JSON.parse(fs.readFileSync(path.join(project, 'data/media.json'), 'utf8'))
  const samples = JSON.parse(fs.readFileSync(path.join(project, 'data/examples.json'), 'utf8'))
  const items = normalizeMedia(data)
  const examples = normalizeMedia({ items: samples })
  if (items.some(item => item.id.startsWith('example-'))) throw Error('Example entries cannot be part of the real collection')
  if (examples.some(item => !item.id.startsWith('example-'))) throw Error('Example entries must use example- ids')
  const declared = new Set([...items, ...examples].map(item => item.cover).filter((cover): cover is string => !!cover?.startsWith('/')))
  validatePublicDirectory(path.join(project, 'public'), declared)
  for (const cover of declared) if (!fs.existsSync(path.join(project, 'public', cover))) throw Error(`Missing declared cover: ${cover}`)
  return { items, examples }
}
