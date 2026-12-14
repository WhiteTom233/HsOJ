import YAML from 'yaml'
import {
  flattenTestdata,
  type Testdata,
  type TestdataCase,
  type TestdataFile,
  type TestdataGroup,
  type TestdataLimits,
} from '../../shared/contracts/testdata'
import { pairPaths, naturalPathSort } from './testdata'

export type TestdataRecognition = {
  format: string
  groups: TestdataGroup[]
  subtasks: boolean
  limits: TestdataLimits
  warnings: string[]
}

type RawGroup = Omit<TestdataGroup, 'score'> & { score: number | null }
const DEFAULT_LIMITS: TestdataLimits = { timeMs: 1000, memoryMb: 256 }
const base = (path: string) => path.split('/').at(-1) || path
const dir = (path: string) =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
const stem = (path: string) => base(path).replace(/\.(in|out|ans)$/i, '')
const ext = (path: string) =>
  /\.in$/i.test(path)
    ? 'in'
    : /\.out$/i.test(path)
      ? 'out'
      : /\.ans$/i.test(path)
        ? 'ans'
        : ''
const clean = (path: string) =>
  path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0)
    return value
  if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|b|kb|k|mb|m|gb|g)?\s*$/i.exec(
      value,
    )
    if (match)
      return Number(match[1]) * (match[2]?.toLowerCase() === 's' ? 1000 : 1)
  }
  return undefined
}
function timeLimit(
  value: unknown,
  kind: 'seconds' | 'milliseconds',
  warnings: string[],
): number | undefined {
  const n = toNumber(value)
  if (!n) return undefined
  const ms =
    typeof value === 'string' && /ms$/i.test(value)
      ? n
      : typeof value === 'string' && /s$/i.test(value)
        ? n
        : kind === 'seconds'
          ? n * 1000
          : n
  const bounded = Math.max(100, Math.min(5000, Math.round(ms)))
  if (bounded !== ms)
    warnings.push(
      `时间限制 ${String(value)} 超出 HsOJ 范围，已限制为 ${bounded} ms`,
    )
  return bounded
}
function memoryLimit(
  value: unknown,
  kind: 'mib' | 'kb',
  warnings: string[],
): number | undefined {
  const raw =
    typeof value === 'number' || typeof value === 'string'
      ? String(value).trim()
      : ''
  const match = /^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb)?$/i.exec(raw)
  if (!match) return undefined
  const n = Number(match[1])
  const unit = (match[2] || (kind === 'mib' ? 'm' : 'k')).toLowerCase()
  const bytes =
    n *
    (unit === 'b'
      ? 1
      : unit === 'k' || unit === 'kb'
        ? 1024
        : unit === 'g' || unit === 'gb'
          ? 1024 ** 3
          : 1024 ** 2)
  const mib = Math.round(bytes / 1024 ** 2)
  const bounded = Math.max(32, Math.min(512, mib))
  if (bounded !== mib)
    warnings.push(
      `内存限制 ${String(value)} 超出 HsOJ 范围，已限制为 ${bounded} MiB`,
    )
  return bounded
}
function parseYaml(
  file: TestdataFile | undefined,
  warnings: string[],
): Record<string, any> | null {
  if (!file) return null
  try {
    const value: unknown = YAML.parse(file.content)
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('根节点必须是对象')
    return value as Record<string, any>
  } catch {
    warnings.push(`${file.path} 格式无效，已按通用配对识别`)
    return null
  }
}
function configFile(
  files: TestdataFile[],
  name: string,
): TestdataFile | undefined {
  return files.find(
    (file) => base(file.path).toLowerCase() === name.toLowerCase(),
  )
}
function pathsMap(files: TestdataFile[]) {
  return new Map(files.map((file) => [file.path.toLowerCase(), file]))
}
function autoCases(files: TestdataFile[], warnings: string[]): TestdataCase[] {
  const byPath = pathsMap(files)
  const paths = pairPaths(files.map((file) => file.path))
  const pairedInputs = new Set(paths.map((pair) => pair.input))
  for (const file of files) {
    if (ext(file.path) === 'in' && !pairedInputs.has(file.path))
      warnings.push(
        `输入文件 ${file.path} 缺少同目录 .out/.ans 答案文件，已跳过`,
      )
  }
  return paths.flatMap((pair) => {
    if (!pair.output) {
      warnings.push(
        `输入文件 ${pair.input} 缺少同目录 .out/.ans 答案文件，已跳过`,
      )
      return []
    }
    if (
      !byPath.has(pair.input.toLowerCase()) ||
      !byPath.has(pair.output.toLowerCase())
    )
      return []
    return [{ input: pair.input, output: pair.output }]
  })
}
function caseFromRef(
  ref: unknown,
  configDir: string,
  files: TestdataFile[],
  warnings: string[],
  label: string,
  explicitOutput?: unknown,
): TestdataCase | null {
  if (typeof ref !== 'string' || !ref.trim()) return null
  const inputRef = clean(ref.trim())
  const candidates = inputRef.includes('/')
    ? [inputRef, configDir ? `${configDir}/${inputRef}` : inputRef]
    : [configDir ? `${configDir}/${inputRef}` : inputRef, inputRef]
  const byPath = pathsMap(files)
  let input = candidates
    .map((path) => byPath.get(path.toLowerCase()))
    .find((file) => file && ext(file.path) === 'in')
  if (!input && !inputRef.includes('/')) {
    const matches = files.filter(
      (file) =>
        ext(file.path) === 'in' &&
        stem(file.path).toLowerCase() === stem(inputRef).toLowerCase(),
    )
    if (matches.length === 1) input = matches[0]
    else if (matches.length > 1)
      warnings.push(`${label} 引用 ${ref} 在多个目录中存在同名输入，已跳过`)
  }
  if (!input) {
    warnings.push(`${label} 引用的输入文件 ${ref} 未找到，已跳过`)
    return null
  }
  let output: TestdataFile | undefined
  if (typeof explicitOutput === 'string') {
    const outRef = clean(explicitOutput)
    const outCandidates = outRef.includes('/')
      ? [outRef, configDir ? `${configDir}/${outRef}` : outRef]
      : [
          dir(input.path) ? `${dir(input.path)}/${outRef}` : outRef,
          configDir ? `${configDir}/${outRef}` : outRef,
          outRef,
        ]
    output = outCandidates
      .map((path) => byPath.get(path.toLowerCase()))
      .find(
        (file) =>
          file && (ext(file.path) === 'out' || ext(file.path) === 'ans'),
      )
  } else {
    output =
      files.find(
        (file) =>
          dir(file.path) === dir(input!.path) &&
          stem(file.path).toLowerCase() === stem(input!.path).toLowerCase() &&
          ext(file.path) === 'out',
      ) ||
      files.find(
        (file) =>
          dir(file.path) === dir(input!.path) &&
          stem(file.path).toLowerCase() === stem(input!.path).toLowerCase() &&
          ext(file.path) === 'ans',
      )
  }
  if (!output) {
    warnings.push(`${label} 输入 ${input.path} 缺少同目录答案文件，已跳过`)
    return null
  }
  return { input: input.path, output: output.path }
}
function normalizeScores(
  groups: RawGroup[],
  warnings: string[],
): TestdataGroup[] {
  if (!groups.length)
    return [
      {
        id: 'g1',
        name: '测试点',
        score: 100,
        mode: 'sum',
        dependsOn: [],
        cases: [],
      },
    ]
  const known = groups.map((group) => Math.max(0, Number(group.score) || 0))
  if (
    groups.some((group) => group.score === null) ||
    known.reduce((a, b) => a + b, 0) !== 100
  ) {
    warnings.push(
      '导入分值不完整或总和不为 100，已按原分值比例调整，请检查分组分数',
    )
    const sum = known.reduce((a, b) => a + b, 0)
    const raw =
      sum > 0
        ? known.map((score) => (score * 100) / sum)
        : groups.map(() => 100 / groups.length)
    const normalized = raw.map(Math.floor)
    let remaining = 100 - normalized.reduce((a, b) => a + b, 0)
    const order = raw
      .map((value, i) => ({ i, fraction: value - normalized[i]! }))
      .sort((a, b) => b.fraction - a.fraction)
    for (let i = 0; i < remaining; i++) normalized[order[i % order.length]!.i]++
    return groups.map((group, i) => ({ ...group, score: normalized[i]! }))
  }
  return groups.map((group) => ({
    ...group,
    score: known[groups.indexOf(group)]!,
  }))
}
function generatedGroup(
  index: number,
  name: string,
  score: number | null,
  mode: 'sum' | 'min',
  cases: TestdataCase[],
  extra: Partial<TestdataGroup> = {},
): RawGroup {
  return {
    id: `g${index + 1}`,
    name: name || `测试点 ${index + 1}`,
    score,
    mode,
    dependsOn: [],
    cases,
    ...extra,
  }
}
function finish(
  format: string,
  groups: RawGroup[],
  subtasks: boolean,
  limits: TestdataLimits,
  warnings: string[],
): TestdataRecognition {
  return {
    format,
    groups: normalizeScores(groups, warnings),
    subtasks,
    limits,
    warnings,
  }
}

function loj(
  files: TestdataFile[],
  meta: Record<string, any>,
  config: TestdataFile,
  warnings: string[],
): TestdataRecognition {
  const groups: RawGroup[] = []
  const claimed = new Set<string>()
  const configDir = dir(config.path)
  const subtasks = Array.isArray(meta.subtasks) ? meta.subtasks : []
  const idToGroup = new Map<string, string>()
  subtasks.forEach((raw: any, i: number) => {
    idToGroup.set(String(raw?.id ?? i + 1), `g${i + 1}`)
    idToGroup.set(String(raw?.name ?? ''), `g${i + 1}`)
  })
  subtasks.forEach((raw: any, i: number) => {
    const cases = Array.isArray(raw?.cases)
      ? raw.cases.flatMap((ref: unknown) => {
          const test = caseFromRef(
            ref,
            configDir,
            files,
            warnings,
            `Subtask ${i + 1}`,
          )
          if (test) {
            claimed.add(test.input)
            claimed.add(test.output)
            return [test]
          }
          return []
        })
      : []
    if (cases.length) {
      const score = Number.isFinite(Number(raw.score))
        ? Number(raw.score)
        : null
      groups.push(
        generatedGroup(
          groups.length,
          String(raw.name || `Subtask ${i + 1}`),
          score,
          'min',
          cases,
          {
            ...(raw.time !== undefined
              ? { timeMs: timeLimit(raw.time, 'seconds', warnings) }
              : {}),
            ...(raw.memory !== undefined
              ? { memoryMb: memoryLimit(raw.memory, 'mib', warnings) }
              : {}),
            dependsOn: Array.isArray(raw.if ?? raw.dependencies)
              ? (raw.if ?? raw.dependencies)
                  .map((id: unknown) => idToGroup.get(String(id)))
                  .filter((id: string | undefined): id is string => Boolean(id))
              : [],
          },
        ),
      )
    } else if (Array.isArray(raw?.cases) && raw.cases.length)
      warnings.push(`Subtask ${i + 1} 未找到可用测试点，已跳过`)
  })
  const rest = autoCases(
    files.filter((file) => !claimed.has(file.path)),
    warnings,
  )
  if (rest.length)
    groups.push(
      generatedGroup(groups.length, '未分组测试点', null, 'sum', rest),
    )
  const limits = {
    timeMs: timeLimit(meta.time, 'seconds', warnings) ?? DEFAULT_LIMITS.timeMs,
    memoryMb:
      memoryLimit(meta.memory, 'mib', warnings) ?? DEFAULT_LIMITS.memoryMb,
  }
  return finish('loj', groups, true, limits, warnings)
}
function uoj(
  files: TestdataFile[],
  text: string,
  warnings: string[],
): TestdataRecognition | null {
  const conf = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line)
    if (match) conf.set(match[1]!, match[2]!)
  }
  const n = Math.min(500, Math.max(0, Number(conf.get('n_subtasks')) || 0))
  if (!n) return null
  const membership = new Map<string, number[]>()
  for (const [key, value] of conf) {
    const match = /^in_subtask_(\d+)$/.exec(key)
    if (!match) continue
    membership.set(
      match[1]!,
      value
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(Number)
        .filter((v) => v >= 1 && v <= n),
    )
  }
  const groups: RawGroup[] = []
  for (let i = 1; i <= n; i++) {
    const cases = [...membership.entries()]
      .flatMap(([num, subs]) => {
        if (!subs.includes(i)) return []
        const inputRef = files.find(
          (file) => ext(file.path) === 'in' && stem(file.path) === num,
        )
        if (!inputRef) {
          warnings.push(`UOJ 测试点 ${num} 的输入文件未找到`)
          return []
        }
        const pair = autoCases(
          files.filter(
            (file) =>
              dir(file.path) === dir(inputRef.path) && stem(file.path) === num,
          ),
          warnings,
        )[0]
        return pair ? [pair] : []
      })
      .sort((a, b) => naturalPathSort(a.input, b.input))
    if (cases.length)
      groups.push(
        generatedGroup(
          groups.length,
          `Subtask ${i}`,
          Number(conf.get(`subtask_score_${i}`)) || null,
          'min',
          cases,
        ),
      )
  }
  return groups.length
    ? finish('uoj', groups, true, DEFAULT_LIMITS, warnings)
    : null
}
function configYaml(
  files: TestdataFile[],
  meta: Record<string, any>,
  config: TestdataFile,
  format: string,
  warnings: string[],
): TestdataRecognition | null {
  const configDir = dir(config.path)
  const groups: RawGroup[] = []
  const rawSubtasks = Array.isArray(meta.subtasks) ? meta.subtasks : null
  if (rawSubtasks) {
    const rawToId = new Map<string, string>()
    rawSubtasks.forEach((task: any, i: number) => {
      rawToId.set(String(task?.id ?? i + 1), `g${i + 1}`)
      if (task?.name) rawToId.set(String(task.name), `g${i + 1}`)
    })
    rawSubtasks.forEach((task: any, i: number) => {
      const cases = Array.isArray(task?.cases)
        ? task.cases.flatMap((entry: any) => {
            const ref = typeof entry === 'string' ? entry : entry?.input
            const output = typeof entry === 'object' ? entry?.output : undefined
            const test = caseFromRef(
              ref,
              configDir,
              files,
              warnings,
              `Subtask ${i + 1}`,
              output,
            )
            return test ? [test] : []
          })
        : []
      if (!cases.length) return
      const modeValue = String(
        task.type ?? task.scoringType ?? 'min',
      ).toLowerCase()
      const mode = modeValue === 'sum' ? 'sum' : 'min'
      if (!['sum', 'min', 'group_min'].includes(modeValue))
        warnings.push(
          `Subtask ${i + 1} 的计分方式 ${modeValue} 暂不支持，已按 min 处理`,
        )
      const deps = task.if ?? task.dependencies ?? []
      const depIds = (Array.isArray(deps) ? deps : [deps])
        .map((dep: unknown) => rawToId.get(String(dep)))
        .filter(
          (id: string | undefined): id is string =>
            Boolean(id) && id !== `g${i + 1}`,
        )
      groups.push(
        generatedGroup(
          i,
          String(task.name || `Subtask ${i + 1}`),
          Number.isFinite(Number(task.score)) ? Number(task.score) : null,
          mode,
          cases,
          {
            ...(task.time !== undefined
              ? { timeMs: timeLimit(task.time, 'seconds', warnings) }
              : {}),
            ...(task.timeLimit !== undefined
              ? { timeMs: timeLimit(task.timeLimit, 'milliseconds', warnings) }
              : {}),
            ...(task.memory !== undefined
              ? { memoryMb: memoryLimit(task.memory, 'mib', warnings) }
              : {}),
            ...(task.memoryLimit !== undefined
              ? { memoryMb: memoryLimit(task.memoryLimit, 'kb', warnings) }
              : {}),
            dependsOn: depIds,
          },
        ),
      )
    })
    const limits = {
      timeMs:
        timeLimit(
          meta.time ?? meta.timeLimit,
          meta.time !== undefined ? 'seconds' : 'milliseconds',
          warnings,
        ) ?? DEFAULT_LIMITS.timeMs,
      memoryMb:
        memoryLimit(
          meta.memory ?? meta.memoryLimit,
          meta.memory !== undefined ? 'mib' : 'kb',
          warnings,
        ) ?? DEFAULT_LIMITS.memoryMb,
    }
    return groups.length ? finish(format, groups, true, limits, warnings) : null
  }
  const fileRows = new Map<string, Record<string, any>>()
  for (const [key, value] of Object.entries(meta)) {
    if (
      /\.in$/i.test(key) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      fileRows.set(clean(key).toLowerCase(), value as Record<string, any>)
  }
  if (!fileRows.size) return null
  const bySubtask = new Map<
    string,
    {
      cases: TestdataCase[]
      score: number
      times: number[]
      memories: number[]
    }
  >()
  const individual = new Map<
    string,
    { cases: TestdataCase[]; score: number; time?: number; memory?: number }
  >()
  for (const [path, row] of fileRows) {
    const test = caseFromRef(path, configDir, files, warnings, 'config.yml')
    if (!test) continue
    const score = Math.max(0, Number(row.score) || 0)
    const time = timeLimit(
      row.timeLimit ?? row.time,
      row.time !== undefined ? 'seconds' : 'milliseconds',
      warnings,
    )
    const memory = memoryLimit(
      row.memoryLimit ?? row.memory,
      row.memory !== undefined ? 'mib' : 'kb',
      warnings,
    )
    const pointTime =
      time ?? timeLimit(meta.timeLimit, 'milliseconds', warnings)
    const pointMemory = memory ?? memoryLimit(meta.memoryLimit, 'kb', warnings)
    if (row.isPretest === true)
      warnings.push(`测试点 ${path} 标记了 isPretest，仍将导入`)
    if (row.subtaskId !== undefined && row.subtaskId !== null) {
      const key = String(row.subtaskId)
      const group = bySubtask.get(key) ?? {
        cases: [],
        score: 0,
        times: [],
        memories: [],
      }
      group.cases.push(test)
      group.score += score
      if (time !== undefined) group.times.push(time)
      if (memory !== undefined) group.memories.push(memory)
      bySubtask.set(key, group)
    } else {
      const key = `${score}|${time ?? ''}|${memory ?? ''}`
      const group = individual.get(key) ?? { cases: [], score, time, memory }
      group.cases.push({
        ...test,
        ...(pointTime ? { timeMs: pointTime } : {}),
        ...(pointMemory ? { memoryMb: pointMemory } : {}),
      })
      individual.set(key, group)
    }
  }
  for (const [key, item] of bySubtask) {
    const times = [...new Set(item.times)],
      memories = [...new Set(item.memories)]
    if (times.length > 1)
      warnings.push(
        `子任务 ${key} 组内时间限制不同，已采用最大值 ${Math.max(...times)} ms`,
      )
    if (memories.length > 1)
      warnings.push(
        `子任务 ${key} 组内内存限制不同，已采用最大值 ${Math.max(...memories)} MiB`,
      )
    groups.push(
      generatedGroup(
        groups.length,
        `Subtask ${key}`,
        item.score,
        'min',
        item.cases,
        {
          ...(times.length ? { timeMs: Math.max(...times) } : {}),
          ...(memories.length ? { memoryMb: Math.max(...memories) } : {}),
        },
      ),
    )
  }
  for (const item of individual.values())
    groups.push(
      generatedGroup(
        groups.length,
        `Group ${groups.length + 1}`,
        item.score,
        'sum',
        item.cases,
        {
          ...(item.time ? { timeMs: item.time } : {}),
          ...(item.memory ? { memoryMb: item.memory } : {}),
        },
      ),
    )
  if (individual.size)
    warnings.push('存在未设置 subtaskId 的测试点，已按分值和时空限制分组')
  const limits = {
    timeMs:
      timeLimit(
        meta.time ?? meta.timeLimit,
        meta.time !== undefined ? 'seconds' : 'milliseconds',
        warnings,
      ) ?? DEFAULT_LIMITS.timeMs,
    memoryMb:
      memoryLimit(
        meta.memory ?? meta.memoryLimit,
        meta.memory !== undefined ? 'mib' : 'kb',
        warnings,
      ) ?? DEFAULT_LIMITS.memoryMb,
  }
  return groups.length
    ? finish(format, groups, bySubtask.size > 0, limits, warnings)
    : null
}

export function recognizeTestdata(
  files: TestdataFile[],
  limits: TestdataLimits,
): TestdataRecognition {
  const warnings: string[] = []
  const problemJson = configFile(files, 'problem.json')
  if (problemJson) {
    try {
      const meta: unknown = JSON.parse(problemJson.content)
      if (!meta || typeof meta !== 'object' || Array.isArray(meta))
        throw new Error('invalid')
      const result = loj(
        files,
        meta as Record<string, any>,
        problemJson,
        warnings,
      )
      return {
        ...result,
        limits: {
          timeMs: result.limits.timeMs || limits.timeMs,
          memoryMb: result.limits.memoryMb || limits.memoryMb,
        },
      }
    } catch {
      warnings.push('problem.json 无法解析，已尝试后续格式')
    }
  }
  const problemConf = configFile(files, 'problem.conf')
  if (problemConf) {
    const result = uoj(files, problemConf.content, warnings)
    if (result)
      return {
        ...result,
        limits: { timeMs: limits.timeMs, memoryMb: limits.memoryMb },
      }
    warnings.push('problem.conf 未识别到有效子任务，已尝试后续格式')
  }
  const config =
    configFile(files, 'config.yml') || configFile(files, 'config.yaml')
  const problemYaml =
    configFile(files, 'problem.yaml') || configFile(files, 'problem.yml')
  if (config) {
    const parsed = parseYaml(config, warnings)
    if (parsed) {
      const result = configYaml(
        files,
        parsed,
        config,
        problemYaml ? 'hydro' : 'luogu',
        warnings,
      )
      if (result) {
        const hint = parseYaml(problemYaml, warnings)
        const hintedTime = hint
          ? timeLimit(hint.time, 'seconds', warnings)
          : undefined
        const hintedMemory = hint
          ? memoryLimit(hint.memory, 'mib', warnings)
          : undefined
        return {
          ...result,
          limits: {
            timeMs: result.limits.timeMs || hintedTime || limits.timeMs,
            memoryMb: result.limits.memoryMb || hintedMemory || limits.memoryMb,
          },
        }
      }
    }
  }
  if (problemYaml) {
    const hints = parseYaml(problemYaml, warnings)
    return {
      format: 'hydro',
      groups: normalizeScores(
        [generatedGroup(0, '测试点', 100, 'sum', autoCases(files, warnings))],
        warnings,
      ),
      subtasks: false,
      limits: {
        timeMs:
          (hints && timeLimit(hints.time, 'seconds', warnings)) ||
          limits.timeMs,
        memoryMb:
          (hints && memoryLimit(hints.memory, 'mib', warnings)) ||
          limits.memoryMb,
      },
      warnings,
    }
  }
  return {
    format: 'generic',
    groups: normalizeScores(
      [generatedGroup(0, '测试点', 100, 'sum', autoCases(files, warnings))],
      warnings,
    ),
    subtasks: false,
    limits: { ...limits },
    warnings,
  }
}

export const __testdataImportInternals = {
  timeLimit,
  memoryLimit,
  normalizeScores,
}
