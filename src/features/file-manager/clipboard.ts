import { readonly, shallowRef } from 'vue'
import type {
  FileManagerClipboard,
  FileManagerClipboardMode,
  FileManagerEntry,
} from './types'

const clipboard = shallowRef<FileManagerClipboard | null>(null)
let nextNonce = 1

/** Copy/cut intent lives only in this browser session; it never mutates a source. */
export function setFileManagerClipboard(
  space: string,
  mode: FileManagerClipboardMode,
  entries: FileManagerEntry[],
): FileManagerClipboard | null {
  if (!space || entries.length === 0) return null
  const next: FileManagerClipboard = {
    space,
    mode,
    entries: entries.map((entry) => ({ ...entry })),
    nonce: nextNonce++,
  }
  clipboard.value = next
  return next
}

export function getFileManagerClipboard(): FileManagerClipboard | null {
  return clipboard.value
}

/** Clears only the expected intent, avoiding races with a newer copy/cut. */
export function clearFileManagerClipboard(
  space?: string,
  expectedNonce?: number,
): void {
  const current = clipboard.value
  if (!current) return
  if (space !== undefined && current.space !== space) return
  if (expectedNonce !== undefined && current.nonce !== expectedNonce) return
  clipboard.value = null
}

export function useFileManagerClipboard() {
  return readonly(clipboard)
}
