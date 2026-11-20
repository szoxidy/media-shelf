import { Bookmark, CheckCheck, Circle, CircleDot } from 'lucide-vue-next'
import type { ShelfStatus } from '../domain/library.ts'

export const statusIcons = {
  unmarked: Circle,
  wish: Bookmark,
  current: CircleDot,
  done: CheckCheck,
} satisfies Record<ShelfStatus, typeof Circle>
