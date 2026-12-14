import type { FileManagerEntry } from './types'

export function compareFileManagerNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, {
    numeric: true,
    sensitivity: 'base',
  })
}

export function sortFileManagerEntries(
  entries: FileManagerEntry[],
): FileManagerEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
    return compareFileManagerNames(a.name, b.name)
  })
}

export function directoryBreadcrumbs(directory: string) {
  const breadcrumbs = [{ name: '', path: '' }]
  let path = ''
  for (const part of directory.split('/').filter(Boolean)) {
    path = path ? `${path}/${part}` : part
    breadcrumbs.push({ name: part, path })
  }
  return breadcrumbs
}

/** Plain clicks select one row; modifiers toggle or extend from a fixed anchor. */
export function selectFileManagerRows(
  selected: Set<string>,
  anchor: string | null,
  target: FileManagerEntry,
  rows: FileManagerEntry[],
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
): { selected: Set<string>; anchor: string } {
  const additive = Boolean(modifiers.ctrlKey || modifiers.metaKey)
  const from = rows.findIndex((row) => row.id === anchor)
  const to = rows.findIndex((row) => row.id === target.id)
  const range = Boolean(modifiers.shiftKey && from >= 0 && to >= 0)
  const targets = range
    ? rows.slice(Math.min(from, to), Math.max(from, to) + 1)
    : [target]
  const next = new Set(additive ? selected : [])
  const remove =
    !range && additive && targets.every((row) => selected.has(row.id))
  for (const row of targets) {
    if (remove) next.delete(row.id)
    else next.add(row.id)
  }
  return { selected: next, anchor: range ? anchor! : target.id }
}

export function formatFileManagerSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

export function formatFileManagerDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}
