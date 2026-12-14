import {
  isTestdataPath,
  testdataFileBytes,
} from '../../shared/contracts/testdata'
import type { Testdata } from '../../shared/contracts/testdata'
import type { FileManagerEntry } from '../features/file-manager/types'
const norm = (p: string) => p.replace(/^\/+|\/+$/g, '')
const parent = (p: string) =>
  p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const within = (p: string, r: string) => !r || p === r || p.startsWith(r + '/')
export function joinPath(directory: string, name: string): string {
  return [norm(directory), norm(name)].filter(Boolean).join('/')
}
const validDir = (p: string) => !p || !!isTestdataPath(p + '/x.in')
export function expandPaths(doc: Testdata, paths: string[]): string[] {
  const ps = paths.map(norm)
  return doc.files
    .filter((f) => ps.some((p) => within(f.path, p)))
    .map((f) => f.path)
}
export function fileEntries(
  doc: Testdata,
  directory: string,
): FileManagerEntry[] {
  const dir = norm(directory),
    ds = new Set<string>()
  const allFolders = new Set<string>()
  for (const folder of doc.folders ?? []) {
    let p = norm(folder)
    while (p) {
      allFolders.add(p)
      p = parent(p)
    }
  }
  for (const f of doc.files) {
    let p = parent(f.path)
    while (p) {
      allFolders.add(p)
      p = parent(p)
    }
  }
  for (const folder of allFolders) if (parent(folder) === dir) ds.add(folder)
  const entries: FileManagerEntry[] = []
  for (const d of ds)
    entries.push({
      kind: 'directory',
      id: d,
      path: d,
      name: base(d),
      size: doc.files
        .filter((f) => within(f.path, d))
        .reduce((n, f) => n + testdataFileBytes(f), 0),
      createdAt: '',
    })
  for (const f of doc.files.filter((f) => parent(f.path) === dir))
    entries.push({
      kind: 'file',
      id: f.path,
      path: f.path,
      name: base(f.path),
      size: testdataFileBytes(f),
      createdAt: f.createdAt ?? '',
    })
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}
export function applyFileOperation(
  doc: Testdata,
  op:
    | { type: 'mkdir'; path: string }
    | { type: 'rename'; path: string; to: string }
    | { type: 'move' | 'copy'; paths: string[]; directory: string }
    | { type: 'delete'; paths: string[] },
): Testdata {
  const bad = (): never => {
    throw new Error('文件操作无效或目标路径冲突')
  }
  const out: Testdata = {
    ...doc,
    files: doc.files.map((f) => ({ ...f })),
    folders: [...(doc.folders ?? [])],
    groups: doc.groups.map((g) => ({
      ...g,
      cases: g.cases.map((c) => ({ ...c })),
    })),
  }
  const folders = () =>
    new Set([
      ...out.folders!,
      ...out.files.flatMap((f) => {
        const a: string[] = []
        let p = parent(f.path)
        while (p) {
          a.push(p)
          p = parent(p)
        }
        return a
      }),
    ])
  const files = () => new Set(out.files.map((f) => f.path.toLowerCase()))
  const rewrite = (s: string, from: string, to: string) =>
    within(s, from) ? to + s.slice(from.length) : s
  const validFile = (p: string) => !!isTestdataPath(p)
  const validFolder = (p: string) => !!p && validDir(p)
  const remapCases = (from: string, to: string) => {
    out.groups = out.groups.map((g) => ({
      ...g,
      cases: g.cases.map((c) => ({
        ...c,
        input: rewrite(c.input, from, to),
        output: rewrite(c.output, from, to),
      })),
    }))
  }
  if (op.type === 'mkdir') {
    const p = norm(op.path)
    if (
      !validFolder(p) ||
      [...folders()].some((x) => x.toLowerCase() === p.toLowerCase()) ||
      files().has(p.toLowerCase())
    )
      bad()
    out.folders!.push(p)
    return out
  }
  if (op.type === 'delete') {
    const ps = op.paths.map(norm)
    if (
      !ps.length ||
      ps.some(
        (p) =>
          !p ||
          ![...folders(), ...out.files.map((f) => f.path)].some((x) =>
            within(x, p),
          ),
      )
    )
      bad()
    out.files = out.files.filter((f) => !ps.some((p) => within(f.path, p)))
    out.folders = out.folders!.filter((f) => !ps.some((p) => within(f, p)))
    out.groups = out.groups.map((g) => ({
      ...g,
      cases: g.cases.filter(
        (c) => !ps.some((p) => within(c.input, p) || within(c.output, p)),
      ),
    }))
    return out
  }
  if (op.type === 'rename') {
    const from = norm(op.path),
      to = norm(op.to)
    if (
      !from ||
      !to ||
      ![...folders(), ...out.files.map((f) => f.path)].some((p) =>
        within(p, from),
      ) ||
      (!validFolder(to) && !validFile(to))
    )
      bad()
    if (
      /\.(in|out|ans)$/i.test(from) &&
      to.split('/').pop()?.split('.').pop()?.toLowerCase() !==
        from.split('/').pop()?.split('.').pop()?.toLowerCase()
    )
      bad()
    const mapped = out.files.map((f) => rewrite(f.path, from, to))
    if (
      mapped.some((p) => !validFile(p)) ||
      new Set(mapped.map((p) => p.toLowerCase())).size !== mapped.length
    )
      bad()
    const occupiedFiles = new Set(
      out.files
        .filter((f) => !within(f.path, from))
        .map((f) => f.path.toLowerCase()),
    )
    if (
      occupiedFiles.has(to.toLowerCase()) ||
      (within(to, from) && to !== from)
    )
      bad()
    const occupied = new Set(
      [...folders()]
        .filter((p) => !within(p, from))
        .map((p) => p.toLowerCase()),
    )
    if (occupied.has(to.toLowerCase())) bad()
    out.files = out.files.map((f) => ({
      ...f,
      path: rewrite(f.path, from, to),
    }))
    out.folders = out.folders!.map((f) => rewrite(f, from, to))
    remapCases(from, to)
    return out
  }
  const ps = op.paths.map(norm),
    dest = norm(op.directory)
  if (!ps.length || ps.some((p) => !p) || !validDir(dest)) bad()
  const all = [...folders(), ...out.files.map((f) => f.path)]
  const roots = ps.filter((p) => !ps.some((q) => q !== p && within(p, q)))
  if (roots.some((p) => !all.some((x) => within(x, p)))) bad()
  const sources = all.filter((x) => roots.some((p) => within(x, p)))
  if (!sources.length) bad()
  if (roots.some((p) => within(dest, p))) bad()
  if (
    roots.some((p) =>
      out.files.some((f) => f.path.toLowerCase() === dest.toLowerCase()),
    )
  )
    bad()
  const mappings = new Map<string, string>()
  const occupied = new Set(all.map((p) => p.toLowerCase()))
  for (const r of roots) {
    const leaf = r.split('/').pop()!
    let target = joinPath(dest, leaf)
    if (op.type === 'copy') {
      const dot = leaf.lastIndexOf('.'),
        stem = dot > 0 ? leaf.slice(0, dot) : leaf,
        ext = dot > 0 ? leaf.slice(dot) : ''
      let n = 2
      while (occupied.has(target.toLowerCase())) {
        if (n > 10000) bad()
        target = joinPath(dest, `${stem}-${n++}${ext}`)
      }
    } else if (
      sources.some(
        (source) =>
          within(target, source) ||
          (within(source, target) && target === source),
      )
    )
      bad()
    else if (occupied.has(target.toLowerCase()) && !sources.includes(target))
      bad()
    if (!validFolder(target) && !validFile(target)) bad()
    mappings.set(r, target)
    occupied.add(target.toLowerCase())
  }
  const mapPath = (p: string) => {
    for (const [a, b] of mappings)
      if (within(p, a)) return b + p.slice(a.length)
    return p
  }
  const selectedFiles = out.files.filter((f) =>
    sources.some((p) => within(f.path, p)),
  )
  const mappedFiles = selectedFiles.map((f) => mapPath(f.path))
  if (
    mappedFiles.some((p) => !validFile(p)) ||
    new Set(mappedFiles.map((p) => p.toLowerCase())).size !== mappedFiles.length
  )
    bad()
  if (op.type === 'move') {
    const retained = out.files.filter((f) => !selectedFiles.includes(f))
    const set = new Set(retained.map((f) => f.path.toLowerCase()))
    if (mappedFiles.some((p) => set.has(p.toLowerCase()))) bad()
    out.files = out.files.map((f) => ({ ...f, path: mapPath(f.path) }))
    out.folders = out.folders!.map(mapPath)
    for (const [a, b] of mappings) remapCases(a, b)
  } else {
    const set = new Set(out.files.map((f) => f.path.toLowerCase()))
    if (mappedFiles.some((p) => set.has(p.toLowerCase()))) bad()
    out.files.push(
      ...selectedFiles.map((f, i) => ({ ...f, path: mappedFiles[i] })),
    )
    out.folders!.push(
      ...out
        .folders!.filter((f) => sources.some((p) => within(f, p)))
        .map(mapPath),
    )
  }
  return out
}
