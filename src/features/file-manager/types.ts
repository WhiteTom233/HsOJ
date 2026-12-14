import type { ContextMenuItem } from '../../shared/components/ContextMenu.vue'

/** A normalized file or folder row shared by personal and problem file spaces. */
export type FileManagerEntry = {
  id: string
  path: string
  name: string
  kind: 'file' | 'directory'
  fileId?: string
  size: number
  createdAt: string
  contentType?: string
  checksum?: string
}

export type FileManagerClipboardMode = 'copy' | 'cut'

export type FileManagerClipboard = {
  /** A feature-owned key, e.g. `drive:<ownerId>` or `problem:<slug>`. */
  space: string
  mode: FileManagerClipboardMode
  entries: FileManagerEntry[]
  /** Lets an in-flight paste clear only the clipboard it actually used. */
  nonce: number
}

export type FileManagerActionItem = ContextMenuItem
