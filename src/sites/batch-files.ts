export type BatchProblemRef = { label: string }
export type BatchProgram = {
  name: string
  label: string
  source: string
  path: string
}
export type BatchSkip = { path: string; reason: string }

export function safeArchivePath(path: string) {
  const normalized = path.replaceAll('\\', '/')
  return (
    !normalized.startsWith('/') &&
    !/^[a-zA-Z]:/.test(normalized) &&
    normalized.split('/').every((part) => part !== '..' && part !== '.')
  )
}
export function ignoredPath(path: string) {
  const parts = path.split('/').filter(Boolean)
  return (
    parts.some(
      (part) =>
        ['__MACOSX', '.git', 'node_modules'].includes(part) ||
        part.startsWith('._'),
    ) || ['.DS_Store', 'Thumbs.db'].includes(parts.at(-1) || '')
  )
}
export function validBatchAlias(alias: string) {
  return (
    alias.length >= 1 &&
    alias.length <= 64 &&
    /^[\p{Script=Han}A-Za-z0-9_-]+$/u.test(alias)
  )
}
export function defaultBatchAlias(slug: string) {
  const normalized =
    slug.replace(/[^\p{Script=Han}A-Za-z0-9_-]/gu, '-') || 'problem'
  return Array.from(normalized).slice(0, 64).join('')
}
export function inferBatchFiles(
  entries: Array<{ path: string; source: string }>,
  problems: BatchProblemRef[],
) {
  const byKey = new Map<string, Set<string>>()
  for (const p of problems) {
    const alias = p.label
    for (const key of [alias]) {
      const matches = byKey.get(key.toLocaleLowerCase()) || new Set<string>()
      matches.add(p.label)
      byKey.set(key.toLocaleLowerCase(), matches)
    }
  }
  const programs: BatchProgram[] = []
  const skipped: BatchSkip[] = []
  const seen = new Map<string, BatchProgram>()
  const conflicts = new Set<string>()
  for (const entry of entries) {
    const path = entry.path.replaceAll('\\', '/').replace(/^\.\//, '')
    if (ignoredPath(path)) continue
    if (!path.toLowerCase().endsWith('.cpp')) {
      skipped.push({ path, reason: '仅支持 .cpp 源文件' })
      continue
    }
    const parts = path.split('/').filter(Boolean)
    const file = (parts.pop() || '').replace(/\.cpp$/i, '')
    let name = ''
    let rawAlias = ''
    if (
      parts.length >= 2 &&
      parts.at(-1)?.toLocaleLowerCase() === file.toLocaleLowerCase()
    ) {
      rawAlias = parts.pop() || ''
      name = parts.at(-1) || ''
    } else if (
      parts.length &&
      !parts.at(-1)?.toLocaleLowerCase().endsWith('.zip')
    ) {
      name = parts.at(-1) || ''
      rawAlias = file
    } else {
      skipped.push({ path, reason: '无法识别选手目录，可手动指定选手与题目' })
      continue
    }
    const labels = byKey.get(rawAlias.toLocaleLowerCase())
    if (!labels || labels.size !== 1) {
      skipped.push({
        path,
        reason: labels
          ? `题目标识“${rawAlias}”匹配多个题目`
          : `无法匹配题目“${rawAlias}”，可手动指定`,
      })
      continue
    }
    if (!name.trim()) {
      skipped.push({ path, reason: '无法识别选手名称' })
      continue
    }
    const label = [...labels][0]
    const key = `${name.toLocaleLowerCase()}\0${label.toLocaleLowerCase()}`
    const prior = seen.get(key)
    if (prior || conflicts.has(key)) {
      if (prior) {
        const index = programs.findIndex(
          (program) => program.path === prior.path,
        )
        if (index >= 0) programs.splice(index, 1)
        skipped.push({
          path: prior.path,
          reason: `选手 ${prior.name} 的 ${prior.label} 有多个源文件，请手动选择`,
        })
        seen.delete(key)
        conflicts.add(key)
      }
      skipped.push({
        path,
        reason: `选手 ${name} 的 ${label} 有多个源文件，请手动选择`,
      })
      continue
    }
    const program = { name, label, source: entry.source, path }
    seen.set(key, program)
    programs.push(program)
  }
  return { programs, skipped }
}
