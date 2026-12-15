export type TestdataFile = {
  path: string
  content: string
  createdAt?: string
  chunks?: { id: string; bytes: number }[]
  localBlob?: Blob
}
export type TestdataCase = {
  input: string
  output: string
  timeMs?: number
  memoryMb?: number
}
export type TestdataGroup = {
  id: string
  name: string
  score: number
  mode: 'sum' | 'min'
  timeMs?: number
  memoryMb?: number
  dependsOn: string[]
  cases: TestdataCase[]
}
export type Testdata = {
  files: TestdataFile[]
  groups: TestdataGroup[]
  subtasks: boolean
  folders?: string[]
}
export type TestdataLimits = { timeMs: number; memoryMb: number }

const MAX_CASES = 500
const MAX_FILES = 1100
const MAX_GROUPS = 100
const MAX_DEPENDENCIES = 1000
import { MAX_TESTDATA_BYTES, MAX_CHUNK_BYTES } from './limits'

export function testdataFileBytes(file: TestdataFile): number {
  if (file.chunks)
    return file.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0)
  if (file.localBlob) return file.localBlob.size
  return encoder.encode(file.content).byteLength
}
const CONFIG_NAMES = new Set([
  'problem.json',
  'problem.conf',
  'config.yaml',
  'config.yml',
  'problem.yaml',
  'problem.yml',
])
const encoder = new TextEncoder()

export function emptyTestdata(): Testdata {
  return {
    files: [],
    groups: [
      {
        id: 'g1',
        name: '测试点',
        score: 100,
        mode: 'sum',
        dependsOn: [],
        cases: [],
      },
    ],
    subtasks: false,
  }
}

export function isTestdataPath(path: string): boolean {
  if (!path || path.length > 240 || path.startsWith('/') || path.includes('\\'))
    return false
  if (/[\u0000-\u001f\u007f]/.test(path)) return false
  const segments = path.split('/')
  if (
    segments.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        (part.startsWith('.') && !CONFIG_NAMES.has(part.toLowerCase())) ||
        !/^[\p{L}\p{N}_. -]+$/u.test(part),
    )
  )
    return false
  const basename = segments.at(-1)!.toLowerCase()
  return /\.(in|out|ans)$/i.test(basename) || CONFIG_NAMES.has(basename)
}

function validateLimits(value: unknown, label: string): string | null {
  if (value === undefined) return null
  if (!Number.isInteger(value)) return `${label}必须是整数`
  if (
    (label === '时间限制' && Number(value) < 100) ||
    (label === '时间限制' && Number(value) > 5000)
  )
    return '时间限制必须在 100 到 5000 毫秒之间'
  if (
    (label === '内存限制' && Number(value) < 32) ||
    (label === '内存限制' && Number(value) > 512)
  )
    return '内存限制必须在 32 到 512 MiB 之间'
  return null
}

export function validateTestdata(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return '测试数据格式无效'
  const doc = value as Record<string, unknown>
  if (
    Object.keys(doc).some(
      (key) => !['files', 'groups', 'subtasks', 'folders'].includes(key),
    )
  )
    return '测试数据包含不支持的字段'
  if (
    !Array.isArray(doc.files) ||
    !Array.isArray(doc.groups) ||
    typeof doc.subtasks !== 'boolean'
  )
    return '测试数据格式无效'
  if (doc.files.length > MAX_FILES) return `文件数量不能超过 ${MAX_FILES}`
  if (doc.folders !== undefined) {
    if (!Array.isArray(doc.folders)) return '文件夹列表格式无效'
    if (doc.folders.length > MAX_FILES) return `文件夹数量不能超过 ${MAX_FILES}`
  }
  const files = new Map<string, string>()
  let totalBytes = 0
  for (const raw of doc.files) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return '文件格式无效'
    const file = raw as Record<string, unknown>
    if (
      Object.keys(file).some(
        (key) =>
          !['path', 'content', 'createdAt', 'chunks', 'localBlob'].includes(
            key,
          ),
      )
    )
      return '文件包含不支持的字段'
    if (typeof file.path !== 'string' || !isTestdataPath(file.path))
      return '文件路径无效，只允许安全的 .in、.out、.ans 文件和指定配置文件'
    if (
      file.createdAt !== undefined &&
      (typeof file.createdAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
          file.createdAt,
        ) ||
        Number.isNaN(Date.parse(file.createdAt)))
    )
      return `文件 ${file.path} 的创建时间无效`
    if (typeof file.content !== 'string')
      return `文件 ${file.path} 的内容必须是文本`
    if (file.localBlob !== undefined && !(file.localBlob instanceof Blob))
      return `文件 ${file.path} 的本地数据无效`
    if (file.chunks !== undefined) {
      if (
        !Array.isArray(file.chunks) ||
        !file.chunks.length ||
        file.chunks.length > 256 ||
        file.chunks.some(
          (chunk) =>
            !chunk ||
            typeof chunk !== 'object' ||
            Object.keys(chunk).some((key) => !['id', 'bytes'].includes(key)) ||
            typeof chunk.id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              chunk.id,
            ) ||
            !Number.isSafeInteger(chunk.bytes) ||
            chunk.bytes <= 0 ||
            chunk.bytes > MAX_CHUNK_BYTES,
        )
      )
        return `文件 ${file.path} 的分块描述无效`
    }
    if ((file.chunks || file.localBlob) && file.content !== '')
      return `文件 ${file.path} 的分块内容必须为空`
    if (file.chunks && file.localBlob)
      return `文件 ${file.path} 不能同时使用分块和本地数据`
    const key = file.path.toLocaleLowerCase()
    if (files.has(key)) return `文件名重复：${file.path}`
    files.set(key, file.path)
    const lowerPath = key
    if (
      [...files.keys()].some(
        (existing) =>
          existing !== lowerPath &&
          (existing.startsWith(`${lowerPath}/`) ||
            lowerPath.startsWith(`${existing}/`)),
      )
    )
      return `文件路径冲突：${file.path}`
    const bytes = testdataFileBytes(file as unknown as TestdataFile)
    if (bytes > MAX_TESTDATA_BYTES) return `文件 ${file.path} 超过 1 GiB`
    totalBytes += bytes
    if (totalBytes > MAX_TESTDATA_BYTES) return '测试数据总大小不能超过 1 GiB'
  }
  const folderSet = new Set<string>()
  for (const folder of (doc.folders ?? []) as unknown[]) {
    if (
      typeof folder !== 'string' ||
      !folder ||
      folder.length > 240 ||
      folder.startsWith('/') ||
      folder.includes('\\') ||
      /[\u0000-\u001f\u007f]/.test(folder)
    )
      return '文件夹路径无效'
    const parts = folder.split('/')
    if (
      parts.some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          (part.startsWith('.') && !CONFIG_NAMES.has(part.toLowerCase())) ||
          !/^[\p{L}\p{N}_. -]+$/u.test(part),
      )
    )
      return '文件夹路径无效'
    const normalized = folder.toLocaleLowerCase()
    if (folderSet.has(normalized)) return `文件夹重复：${folder}`
    folderSet.add(normalized)
    if (
      [...files.keys()].some(
        (file) => file === normalized || normalized.startsWith(`${file}/`),
      )
    )
      return `文件夹与文件路径冲突：${folder}`
  }
  if (!doc.groups.length || doc.groups.length > MAX_GROUPS)
    return `测试点分组数量必须在 1 到 ${MAX_GROUPS} 之间`
  const groups = new Map<string, Record<string, unknown>>()
  let caseCount = 0
  let dependencyCount = 0
  let score = 0
  for (const raw of doc.groups) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return '测试点分组格式无效'
    const group = raw as Record<string, unknown>
    if (
      Object.keys(group).some(
        (key) =>
          ![
            'id',
            'name',
            'score',
            'mode',
            'timeMs',
            'memoryMb',
            'dependsOn',
            'cases',
          ].includes(key),
      )
    )
      return '分组包含不支持的字段'
    if (
      typeof group.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,40}$/.test(group.id) ||
      groups.has(group.id)
    )
      return '测试点分组 ID 无效或重复'
    if (
      typeof group.name !== 'string' ||
      !group.name.trim() ||
      group.name.length > 80
    )
      return '测试点分组名称无效'
    if (
      !Number.isInteger(group.score) ||
      Number(group.score) < 0 ||
      Number(group.score) > 100
    )
      return `分组 ${group.name} 的分数无效`
    if (group.mode !== 'sum' && group.mode !== 'min')
      return `分组 ${group.name} 的计分方式无效`
    if (
      !Array.isArray(group.dependsOn) ||
      group.dependsOn.some((id) => typeof id !== 'string')
    )
      return `分组 ${group.name} 的依赖设置无效`
    dependencyCount += group.dependsOn.length
    if (!Array.isArray(group.cases))
      return `分组 ${group.name} 的测试点数据无效`
    const timeError = validateLimits(group.timeMs, '时间限制')
    if (timeError) return timeError
    const memoryError = validateLimits(group.memoryMb, '内存限制')
    if (memoryError) return memoryError
    score += Number(group.score)
    caseCount += group.cases.length
    groups.set(group.id, group)
  }
  if (score !== 100) return '所有分组的分数之和必须为 100'
  if (caseCount > MAX_CASES) return `测试点数量不能超过 ${MAX_CASES}`
  if (
    caseCount > 0 &&
    [...groups.values()].some(
      (group) => (group.cases as unknown[]).length === 0,
    )
  )
    return '有测试点的文档不能包含空分组'
  if (dependencyCount > MAX_DEPENDENCIES) return '测试点分组依赖数量过多'
  for (const group of groups.values()) {
    const deps = group.dependsOn as string[]
    if (new Set(deps).size !== deps.length || deps.includes(String(group.id)))
      return `分组 ${group.name} 的依赖无效`
    for (const dep of deps)
      if (!groups.has(dep)) return `分组 ${group.name} 依赖了不存在的分组`
    for (const rawCase of group.cases as unknown[]) {
      if (!rawCase || typeof rawCase !== 'object' || Array.isArray(rawCase))
        return `分组 ${group.name} 的测试点格式无效`
      const test = rawCase as Record<string, unknown>
      if (
        Object.keys(test).some(
          (key) => !['input', 'output', 'timeMs', 'memoryMb'].includes(key),
        )
      )
        return '测试点包含不支持的字段'
      const caseTimeError = validateLimits(test.timeMs, '时间限制')
      if (caseTimeError) return caseTimeError
      const caseMemoryError = validateLimits(test.memoryMb, '内存限制')
      if (caseMemoryError) return caseMemoryError
      for (const [kind, ref] of [
        ['输入', test.input],
        ['输出', test.output],
      ] as const) {
        if (typeof ref !== 'string' || !isTestdataPath(ref))
          return `分组 ${group.name} 的${kind}文件引用无效`
        const found = files.get(ref.toLocaleLowerCase())
        if (found !== ref) return `分组 ${group.name} 引用了不存在的文件 ${ref}`
        const ext = ref.slice(ref.lastIndexOf('.') + 1).toLowerCase()
        if (
          (kind === '输入' && ext !== 'in') ||
          (kind === '输出' && ext !== 'out' && ext !== 'ans')
        )
          return `分组 ${group.name} 的${kind}文件扩展名无效`
      }
      if (test.input === test.output)
        return `分组 ${group.name} 的输入和输出文件不能相同`
    }
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    visiting.add(id)
    for (const dep of groups.get(id)!.dependsOn as string[])
      if (!visit(dep)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  for (const id of groups.keys())
    if (!visit(id)) return '测试点分组依赖不能形成循环'
  return null
}

export function fromLegacyCases(
  rows: { input: string; output: string; path?: string }[],
): Testdata {
  const files: TestdataFile[] = []
  const cases: TestdataCase[] = rows.map((row, i) => {
    const base =
      row.path && isTestdataPath(row.path) && /\.in$/i.test(row.path)
        ? row.path.replace(/\.in$/i, '')
        : `test${i + 1}`
    const input = `${base}.in`
    const output = `${base}.out`
    files.push(
      { path: input, content: row.input },
      { path: output, content: row.output },
    )
    return { input, output }
  })
  return {
    files,
    groups: [
      {
        id: 'g1',
        name: '测试点',
        score: 100,
        mode: 'sum',
        dependsOn: [],
        cases,
      },
    ],
    subtasks: false,
  }
}

export function readTestdata(raw: unknown): Testdata {
  if (Array.isArray(raw)) {
    const rows = raw.map((item) => {
      if (!item || typeof item !== 'object')
        throw new Error('旧版测试数据格式无效')
      const row = item as Record<string, unknown>
      if (
        typeof row.input !== 'string' ||
        typeof (row.output ?? row.expected) !== 'string'
      )
        throw new Error('旧版测试数据格式无效')
      return {
        input: row.input,
        output: String(row.output ?? row.expected),
        ...(typeof row.path === 'string' ? { path: row.path } : {}),
      }
    })
    const doc = fromLegacyCases(rows)
    const error = validateTestdata(doc)
    if (error) throw new Error(error)
    return doc
  }
  const error = validateTestdata(raw)
  if (error) throw new Error(error)
  return raw as Testdata
}

export function flattenTestdata(
  doc: Testdata,
): { input: string; output: string; path: string }[] {
  const content = new Map(doc.files.map((file) => [file.path, file.content]))
  return doc.groups.flatMap((group) =>
    group.cases.map((test) => ({
      input: content.get(test.input)!,
      output: content.get(test.output)!,
      path: test.input,
    })),
  )
}

export function scoreTestdataWithGroups(
  doc: Testdata,
  passed: boolean[],
): {
  score: number
  groups: boolean[]
  summaries: Array<{
    name: string
    score: number
    maxScore: number
    count: number
  }>
} {
  let offset = 0
  const results = new Map<string, boolean>()
  for (const group of doc.groups) {
    const count = group.cases.length
    const values = passed.slice(offset, offset + count)
    offset += count
    results.set(
      group.id,
      count > 0 &&
        (group.mode === 'min'
          ? values.every(Boolean)
          : values.length > 0 && values.filter(Boolean).length === count),
    )
  }
  const unlocked = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return true
    seen.add(id)
    const group = doc.groups.find((item) => item.id === id)!
    return group.dependsOn.every(
      (dep) => results.get(dep) === true && unlocked(dep, seen),
    )
  }
  const groups = doc.groups.map(
    (group) =>
      (!doc.subtasks || unlocked(group.id)) &&
      (group.mode === 'sum' ? true : results.get(group.id) === true),
  )
  const awards = doc.groups.map((group, index) => {
    if (!groups[index]) return 0
    const count = group.cases.length
    if (!count) return 0
    const start = doc.groups
      .slice(0, index)
      .reduce((n, item) => n + item.cases.length, 0)
    const countPassed = passed
      .slice(start, start + count)
      .filter(Boolean).length
    const earned =
      group.mode === 'min'
        ? countPassed === count
          ? group.score
          : 0
        : Math.floor((group.score * countPassed) / count)
    return earned
  })
  const score = awards.reduce((sum, earned) => sum + earned, 0)
  const summaries = doc.groups.map((group, index) => ({
    name: group.name,
    score: awards[index],
    maxScore: group.score,
    count: group.cases.length,
  }))
  return { score: Math.min(100, score), groups, summaries }
}

export function scoreTestdata(
  doc: Testdata,
  passed: boolean[],
): { score: number; groups: boolean[] } {
  const { score, groups } = scoreTestdataWithGroups(doc, passed)
  return { score, groups }
}
