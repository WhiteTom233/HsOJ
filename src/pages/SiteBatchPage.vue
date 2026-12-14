<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { apiRequest } from '../sites/api'
import {
  MAX_SOURCE_BYTES,
  MAX_BATCH_ENTRANTS,
  MAX_BATCH_TESTS,
  BATCH_PAGE_PROGRAMS,
} from '../../shared/contracts/limits'
import {
  defaultBatchAlias,
  inferBatchFiles,
  safeArchivePath,
  type BatchProgram,
  type BatchSkip,
} from '../sites/batch-files'

type Problem = {
  slug: string
  title: string
  kind?: string
  label?: string
  points?: number
  caseCount?: number
  limits?: { caseCount?: number }
}
type Batch = {
  id: string
  name: string
  status: string
  total: number
  finished: number
  createdAt: number
  canManage?: boolean
}
type Log = {
  id?: string
  at?: number
  createdAt?: number
  message?: string
  type?: string
  level?: string
  path?: string
  reason?: string
}
type Row = {
  rank: number
  name: string
  score: number
  solved: number
  problems: Array<{
    label: string
    score: number | null
    solved: boolean
    programId?: string | null
  }>
}
type Program = {
  id: string
  name: string
  label: string
  path: string
  source: string
  status: string
  verdict?: string | null
  score?: number | null
  runtimeMs?: number | null
  caseCount?: number | null
}
const route = useRoute(),
  router = useRouter()
const batchId = computed(() => String(route.params.batchId || ''))
const isNew = computed(() => route.path.endsWith('/batches/new'))
const isDetail = computed(() => !!batchId.value)
const batches = ref<Batch[]>([]),
  total = ref(0),
  page = ref(1),
  pageSize = 20
const batch = ref<Batch | null>(null),
  rows = ref<Row[]>([]),
  logs = ref<Log[]>([]),
  progress = ref<
    Array<{ label: string; total: number; finished: number; active: number }>
  >([]),
  problems = ref<Problem[]>([])
const q = ref(''),
  resultQ = ref(''),
  candidates = ref<Problem[]>([]),
  nextOffset = ref<number | null>(null),
  selected = ref<Problem[]>([]),
  aliases = ref<Record<string, string>>({})
const previewPage = ref(1)
const detailPage = ref(1),
  entrantTotal = ref(0)
let searchTimer: ReturnType<typeof setTimeout> | undefined
const name = ref(''),
  entries = ref<Array<{ path: string; source: string }>>([]),
  programs = ref<BatchProgram[]>([]),
  skips = ref<BatchSkip[]>([]),
  importSkips = ref<BatchSkip[]>([]),
  manual = ref<Record<string, { name: string; slug: string }>>({})
const corrections = ref<Record<string, { name: string; slug: string }>>({})
const programSlugs = ref<Record<string, string>>({})
const loading = ref(true),
  busy = ref(false),
  error = ref(''),
  notice = ref(''),
  online = ref<boolean | null>(null),
  detailProgram = ref<Program | null>(null),
  rename = ref('')
const statusLabel: Record<string, string> = {
  preparing: '准备中',
  pending: '未评',
  submitted: '未评',
  queued: '排队中',
  running: '运行中',
  finished: '已完成',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
  cancelled: '已停止',
  AC: '通过',
  WA: '答案错误',
  CE: '编译错误',
  RE: '运行错误',
  TLE: '超时',
  MLE: '内存超限',
  OLE: '输出超限',
  JE: '评测异常',
}
let timer: ReturnType<typeof setInterval> | undefined
let pollLock = false
let refreshPending = false
let generation = 0
function addImportSkip(skip: BatchSkip) {
  if (importSkips.value.length < 500) importSkips.value.push(skip)
}
function readCapped(
  entry: { internalStream: (type: 'uint8array') => unknown },
  path: string,
) {
  return new Promise<string>((resolve, reject) => {
    const stream = entry.internalStream('uint8array') as {
      on: (event: string, callback: (value?: unknown) => void) => any
      resume: () => void
      pause: () => void
      _worker: { error: (error: Error) => void }
    }
    const chunks: Uint8Array[] = []
    let length = 0
    let oversized = false
    stream.on('data', (value?: unknown) => {
      if (!(value instanceof Uint8Array)) {
        stream.pause()
        stream._worker.error(new Error(`无法读取 ${path}`))
        stream.resume()
        return
      }
      length += value.byteLength
      if (length > MAX_SOURCE_BYTES) {
        oversized = true
        stream.pause()
        stream._worker.error(new Error('单个源码超过 100 KiB'))
        stream.resume()
        return
      }
      chunks.push(value)
    })
    stream.on('error', (cause?: unknown) =>
      reject(cause instanceof Error ? cause : new Error('压缩包解压失败')),
    )
    stream.on('end', () => {
      if (oversized) {
        reject(new Error('单个源码超过 100 KiB'))
        return
      }
      const bytes = new Uint8Array(length)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      try {
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        if (new TextEncoder().encode(source).byteLength > MAX_SOURCE_BYTES) {
          reject(new Error('单个源码超过 100 KiB'))
          return
        }
        resolve(source)
      } catch {
        reject(new Error('源码不是有效的 UTF-8 文件'))
      }
    })
    stream.resume()
  })
}
const sortKey = ref('rank')
const sortDir = ref<'asc' | 'desc'>('asc')
function changeListPage(delta: number) {
  page.value += delta
  void refresh()
}
function resetDraft() {
  previewPage.value = 1
  name.value = ''
  selected.value = []
  aliases.value = {}
  entries.value = []
  programs.value = []
  skips.value = []
  importSkips.value = []
  manual.value = {}
  corrections.value = {}
  programSlugs.value = {}
}
function clearDetail() {
  resultQ.value = ''
  detailPage.value = 1
  entrantTotal.value = 0
  batch.value = null
  rows.value = []
  logs.value = []
  progress.value = []
  problems.value = []
  detailProgram.value = null
  rename.value = ''
}
function clearImport() {
  previewPage.value = 1
  entries.value = []
  programs.value = []
  skips.value = []
  importSkips.value = []
  manual.value = {}
  corrections.value = {}
  programSlugs.value = {}
}
function sortBy(key: string) {
  if (sortKey.value === key)
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = key
    sortDir.value = key === 'name' ? 'asc' : 'desc'
  }
}
const pickedIds = computed(() => new Set(selected.value.map((p) => p.slug)))
const completion = computed(() =>
  batch.value?.total
    ? Math.round((batch.value.finished / batch.value.total) * 100)
    : 0,
)
const missingSubmissions = computed(() => {
  const byParticipant = new Map<string, { name: string; labels: Set<string> }>()
  for (const program of programs.value) {
    const key = program.name.trim().toLocaleLowerCase()
    let participant = byParticipant.get(key)
    if (!participant) {
      participant = { name: program.name.trim(), labels: new Set() }
      byParticipant.set(key, participant)
    }
    participant.labels.add(program.label.trim().toLocaleLowerCase())
  }
  const examples: Array<{
    participant: string
    problem: string
    alias: string
  }> = []
  for (const participant of byParticipant.values()) {
    for (const problem of selected.value) {
      const alias = aliasFor(problem)
      if (!participant.labels.has(alias.trim().toLocaleLowerCase())) {
        examples.push({
          participant: participant.name,
          problem: problem.title,
          alias,
        })
        if (examples.length >= 100) return examples
      }
    }
  }
  return examples
})
const duplicatePairs = computed(() => {
  const seen = new Set<string>()
  const duplicates = new Map<
    string,
    { key: string; player: string; problem: string }
  >()
  for (const program of programs.value) {
    const key = `${program.name.trim().toLocaleLowerCase()}\0${program.label.trim().toLocaleLowerCase()}`
    if (seen.has(key))
      duplicates.set(key, {
        key,
        player: program.name.trim(),
        problem: program.label.trim(),
      })
    seen.add(key)
  }
  return [...duplicates.values()]
})
const visibleRows = computed(() => {
  const needle = resultQ.value.trim().toLocaleLowerCase()
  const filtered = needle
    ? rows.value.filter((r) => r.name.toLocaleLowerCase().includes(needle))
    : rows.value
  return [...filtered].sort((a, b) => {
    const pick = (r: Row) =>
      sortKey.value.startsWith('problem:')
        ? (r.problems.find((p) => p.label === sortKey.value.slice(8))?.score ??
          -1)
        : sortKey.value === 'name'
          ? r.name.toLocaleLowerCase()
          : sortKey.value === 'score'
            ? r.score
            : sortKey.value === 'solved'
              ? r.solved
              : r.rank
    const av = pick(a),
      bv = pick(b)
    const cmp =
      typeof av === 'string'
        ? av.localeCompare(bv as string, 'zh-CN')
        : Number(av) - Number(bv)
    return cmp * (sortDir.value === 'asc' ? 1 : -1)
  })
})
function aliasFor(problem: Problem) {
  return Object.hasOwn(aliases.value, problem.slug)
    ? aliases.value[problem.slug]
    : defaultBatchAlias(problem.slug)
}
function updateAliases() {
  for (const p of selected.value)
    if (!aliases.value[p.slug])
      aliases.value[p.slug] = defaultBatchAlias(p.slug)
  reclassify()
}
function reclassify() {
  const priorSlugs = { ...programSlugs.value }
  const pRefs = selected.value.map((p) => ({ label: aliasFor(p) }))
  const inferred = inferBatchFiles(entries.value, pRefs)
  for (const s of inferred.skipped) {
    if (s.reason.includes('手动指定') || s.reason.includes('手动选择'))
      manual.value[s.path] ||= { name: '', slug: selected.value[0]?.slug || '' }
  }
  const slugsByAlias = new Map(
    selected.value.map((p) => [aliasFor(p).toLocaleLowerCase(), p.slug]),
  )
  const nextSlugs: Record<string, string> = {}
  const correctedPaths = new Set<string>()
  const nextPrograms = inferred.programs.map((program) => {
    const slug = slugsByAlias.get(program.label.toLocaleLowerCase())
    if (slug) nextSlugs[program.path] = slug
    return program
  })
  for (const entry of entries.value) {
    const previousSlug = priorSlugs[entry.path]
    const correction = previousSlug
      ? corrections.value[`${entry.path}\0${previousSlug}`]
      : undefined
    if (!correction || !selected.value.some((p) => p.slug === correction.slug))
      continue
    const found = nextPrograms.find((program) => program.path === entry.path)
    const target = selected.value.find((p) => p.slug === correction.slug)!
    const corrected = {
      name: correction.name,
      label: aliasFor(target),
      path: entry.path,
      source: entry.source,
    }
    if (found) Object.assign(found, corrected)
    else nextPrograms.push(corrected)
    nextSlugs[entry.path] = correction.slug
    correctedPaths.add(entry.path)
  }
  programs.value = nextPrograms
  if (previewPage.value > Math.max(1, Math.ceil(programs.value.length / 100)))
    previewPage.value = Math.max(1, Math.ceil(programs.value.length / 100))
  programSlugs.value = nextSlugs
  skips.value = [
    ...importSkips.value,
    ...inferred.skipped
      .filter((s) => !correctedPaths.has(s.path))
      .map((s) => {
        const choice = manual.value[s.path]
        if (
          choice?.name?.trim() &&
          choice.slug &&
          selected.value.some((p) => p.slug === choice.slug) &&
          (s.reason.includes('手动指定') || s.reason.includes('手动选择'))
        ) {
          const source = entries.value.find((e) => e.path === s.path)?.source
          if (source !== undefined) {
            programs.value.push({
              name: choice.name.trim(),
              label: aliasFor(
                selected.value.find((x) => x.slug === choice.slug)!,
              ),
              path: s.path,
              source,
            })
            programSlugs.value[s.path] = choice.slug
            return null
          }
        }
        return s
      })
      .filter((s): s is BatchSkip => !!s),
  ]
}
function saveProgramCorrection(program: BatchProgram, event: Event) {
  const previousSlug = programSlugs.value[program.path]
  const target = event.target as HTMLSelectElement | HTMLInputElement
  const nextSlug = target.tagName === 'SELECT' ? target.value : previousSlug
  if (!previousSlug || !nextSlug) return
  const targetProblem = selected.value.find((p) => p.slug === nextSlug)
  if (!targetProblem) return
  const key = `${program.path}\0${previousSlug}`
  const correction = corrections.value[key] || {
    name: program.name,
    slug: previousSlug,
  }
  correction.name = program.name
  correction.slug = nextSlug
  if (nextSlug !== previousSlug) {
    delete corrections.value[key]
    corrections.value[`${program.path}\0${nextSlug}`] = correction
  } else corrections.value[key] = correction
  programSlugs.value[program.path] = nextSlug
  program.label = aliasFor(targetProblem)
}
async function searchProblems(reset = true) {
  if (reset) {
    nextOffset.value = 0
    candidates.value = []
  }
  try {
    const offset = nextOffset.value ?? 0
    const data = await apiRequest<{
      problems: Problem[]
      nextOffset: number | null
    }>(
      `/problems?q=${encodeURIComponent(q.value.trim())}&kind=program&limit=20&offset=${offset}`,
    )
    const visibleProblems = data.problems || []
    candidates.value = reset
      ? visibleProblems
      : [...candidates.value, ...visibleProblems]
    nextOffset.value = data.nextOffset ?? null
  } catch (e) {
    error.value = e instanceof Error ? e.message : '题目列表加载失败。'
  }
}
function toggleProblem(p: Problem) {
  if (pickedIds.value.has(p.slug))
    selected.value = selected.value.filter((x) => x.slug !== p.slug)
  else if (selected.value.length < 100) selected.value.push(p)
  else error.value = '每批最多选择 100 道题。'
  updateAliases()
}
function moveProblem(i: number, delta: number) {
  const j = i + delta
  if (j < 0 || j >= selected.value.length) return
  const a = [...selected.value]
  ;[a[i], a[j]] = [a[j], a[i]]
  selected.value = a
  reclassify()
}
function removeProblem(slug: string) {
  selected.value = selected.value.filter((p) => p.slug !== slug)
  reclassify()
}
function removeImportedProgram(program: BatchProgram) {
  entries.value = entries.value.filter((entry) => entry.path !== program.path)
  delete manual.value[program.path]
  addImportSkip({ path: program.path, reason: '已手动移除' })
  reclassify()
}
function addManual(skip: BatchSkip) {
  manual.value[skip.path] ||= { name: '', slug: selected.value[0]?.slug || '' }
  reclassify()
}
async function readFiles(files: FileList | File[]) {
  error.value = ''
  notice.value = ''
  for (const file of Array.from(files)) {
    const path =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      file.name
    if (/\.cpp$/i.test(path)) {
      if (file.size > MAX_SOURCE_BYTES) {
        addImportSkip({ path, reason: '单个源码超过 100 KiB' })
        continue
      }
      let source: string
      try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(
          await file.arrayBuffer(),
        )
      } catch {
        addImportSkip({ path, reason: '源码不是有效的 UTF-8 文件' })
        continue
      }
      if (new TextEncoder().encode(source).byteLength > MAX_SOURCE_BYTES) {
        addImportSkip({ path, reason: '单个源码超过 100 KiB' })
        continue
      }
      entries.value.push({ path, source })
      continue
    }
    if (!/\.zip$/i.test(path)) {
      addImportSkip({ path, reason: '仅支持 ZIP、文件夹或 .cpp 文件' })
      continue
    }
    try {
      const JSZip = (await import('jszip')).default,
        zip = await JSZip.loadAsync(file, {
          decodeFileName: (bytes) =>
            new TextDecoder('gb18030').decode(
              new Uint8Array(bytes as unknown as ArrayLike<number>),
            ),
        })
      const files = Object.values(zip.files).filter((x) => !x.dir)
      for (const entry of files) {
        const original = entry.unsafeOriginalName || entry.name
        if (!safeArchivePath(original)) {
          addImportSkip({
            path: `${path}/${original}`,
            reason: '压缩包路径不安全',
          })
          continue
        }
        if (!/\.cpp$/i.test(original)) continue
        try {
          const source = await readCapped(
            entry as unknown as {
              internalStream: (type: 'uint8array') => unknown
            },
            `${path}/${original}`,
          )
          entries.value.push({ path: `${path}/${original}`, source })
        } catch (e) {
          addImportSkip({
            path: `${path}/${original}`,
            reason: e instanceof Error ? e.message : '压缩包解压失败',
          })
        }
      }
    } catch (e) {
      addImportSkip({
        path,
        reason: e instanceof Error ? e.message : '压缩包读取失败',
      })
    }
  }
  reclassify()
}
function onFiles(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files) void readFiles(input.files)
  input.value = ''
}
function aliasErrors() {
  const used = new Map<string, string>()
  for (const p of selected.value) {
    const value = aliasFor(p).trim()
    if (!/^[\p{Script=Han}A-Za-z0-9_-]{1,64}$/u.test(value))
      return `“${p.title}”的别名需为 1–64 个汉字、英文字母、数字、下划线或短横线。`
    const key = value.toLocaleLowerCase()
    if (used.has(key)) return `别名“${value}”重复，请为每道题设置唯一别名。`
    used.set(key, p.slug)
  }
  return ''
}
async function createBatch() {
  error.value = aliasErrors()
  if (!selected.value.length && !error.value)
    error.value = '至少选择一道程序题。'
  if (
    !aliasErrors() &&
    !error.value &&
    selected.value.some((p) => !aliases.value[p.slug]?.trim())
  )
    error.value = '每道题都需要填写文件别名。'
  if (error.value) return
  if (duplicatePairs.value.length) {
    error.value = '同一选手的同一道题存在多个程序，请调整选手或题目后再创建。'
    return
  }
  if (!name.value.trim()) {
    error.value = '请填写批次名称。'
    return
  }
  if (!selected.value.length || !programs.value.length) {
    error.value = '至少选择一道题并导入一个可识别程序。'
    return
  }
  const invalidName = programs.value.find(
    (program) =>
      !/^[\p{L}\p{N} ._()\-]{1,64}$/u.test(program.name.trim()) ||
      !/[\p{L}\p{N}]/u.test(program.name.trim()),
  )
  if (invalidName) {
    error.value = `选手名称“${invalidName.name}”需为 1–64 个字母、数字、空格、点、括号、下划线或短横线。`
    return
  }
  const createGeneration = generation
  busy.value = true
  let createdId = ''
  try {
    const problemPayload = selected.value.map((p) => ({
      slug: p.slug,
      label: aliasFor(p).trim(),
    }))
    const participants = new Set(
      programs.value.map((p) => p.name.trim().toLocaleLowerCase()),
    )
    if (participants.size > MAX_BATCH_ENTRANTS)
      throw new Error('选手数量超过上限。')
    const caseCounts = new Map(
      selected.value.map((p) => [
        aliasFor(p).trim().toLocaleLowerCase(),
        p.caseCount ?? p.limits?.caseCount ?? 0,
      ]),
    )
    const tests = programs.value.reduce(
      (sum, p) =>
        sum + Number(caseCounts.get(p.label.toLocaleLowerCase()) ?? 0),
      0,
    )
    if (tests > MAX_BATCH_TESTS) throw new Error('测试点总数超过上限。')
    const pages: Array<typeof programs.value> = []
    let current: typeof programs.value = []
    let currentBytes = 2
    for (const program of programs.value) {
      const programBytes = new TextEncoder().encode(
        JSON.stringify(program),
      ).byteLength
      if (
        current.length >= BATCH_PAGE_PROGRAMS ||
        (current.length && currentBytes + programBytes >= 8 * 1024 * 1024)
      ) {
        pages.push(current)
        current = []
        currentBytes = 2
      }
      if (programBytes >= 8 * 1024 * 1024)
        throw new Error('单个程序数据超过请求限制。')
      current.push(program)
      currentBytes += programBytes + 1
    }
    if (current.length) pages.push(current)
    const result = await apiRequest<{ batch: Batch }>('/batches', {
      method: 'POST',
      body: JSON.stringify({
        name: name.value.trim(),
        problems: problemPayload,
        programs: pages[0],
        skipped: skips.value.slice(0, 500),
        more: pages.length > 1,
      }),
    })
    createdId = result.batch.id
    for (let i = 1; i < pages.length; i++) {
      notice.value = `正在上传程序 ${Math.min(i * BATCH_PAGE_PROGRAMS + 1, programs.value.length)} / ${programs.value.length}…`
      await apiRequest(`/batches/${encodeURIComponent(createdId)}/append`, {
        method: 'POST',
        body: JSON.stringify({
          programs: pages[i],
          more: i < pages.length - 1,
        }),
      })
    }
    if (createGeneration !== generation) return
    notice.value = '批量测试已创建，评测任务已加入队列。'
    resetDraft()
    await router.push(`/batches/${encodeURIComponent(createdId)}`)
  } catch (e) {
    if (createdId) {
      try {
        await apiRequest(
          `/batches/${encodeURIComponent(createdId)}/cancel-upload`,
          { method: 'POST', body: '{}' },
        )
      } catch {}
    }
    error.value = e instanceof Error ? e.message : '创建批量测试失败。'
  } finally {
    busy.value = false
  }
}
watch(resultQ, () => {
  if (!isDetail.value) return
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    detailPage.value = 1
    void refresh()
  }, 300)
})
function changeDetailPage(delta: number) {
  detailPage.value = Math.max(1, detailPage.value + delta)
  void refresh()
}
function finishRefresh() {
  pollLock = false
  if (refreshPending) {
    refreshPending = false
    queueMicrotask(() => void refresh())
  }
}
async function refresh() {
  const run = generation
  const requestedId = batchId.value
  if (document.visibilityState !== 'visible') return
  if (pollLock) {
    refreshPending = true
    return
  }
  pollLock = true
  if (isNew.value) {
    const run = generation
    try {
      const health = await apiRequest<{ native: { online: boolean } }>(
        '/health',
      )
      if (run === generation) online.value = !!health.native?.online
    } catch {
      /* health is optional feedback */
    } finally {
      if (run === generation) loading.value = false
      finishRefresh()
    }
    return
  }
  try {
    if (isDetail.value) {
      const [data, health] = await Promise.all([
        apiRequest<{
          batch: Batch
          rows: Row[]
          entrantTotal?: number
          page?: number
          pageSize?: number
          logs: Log[]
          progress?: Array<{
            label: string
            total: number
            finished: number
            active: number
          }>
          problems: Array<{
            slug: string
            title: string
            label: string
            points: number
          }>
        }>(
          `/batches/${encodeURIComponent(batchId.value)}?page=${detailPage.value}&q=${encodeURIComponent(resultQ.value.trim())}`,
        ),
        apiRequest<{ native: { online: boolean } }>('/health'),
      ])
      if (run !== generation || requestedId !== batchId.value) return
      batch.value = data.batch
      if (
        document.activeElement !==
        document.querySelector('[aria-label="批次名称"]')
      )
        rename.value = data.batch.name
      rows.value = data.rows || []
      entrantTotal.value = data.entrantTotal ?? rows.value.length
      logs.value = data.logs || []
      progress.value = data.progress || []
      problems.value = data.problems || []
      online.value = !!health.native?.online
    } else {
      const [data, health] = await Promise.all([
        apiRequest<{ batches: Batch[]; total: number }>(
          `/batches?page=${page.value}&pageSize=${pageSize}`,
        ),
        apiRequest<{ native: { online: boolean } }>('/health'),
      ])
      if (run !== generation || requestedId !== batchId.value) return
      batches.value = data.batches || []
      total.value = data.total || 0
      online.value = !!health.native?.online
    }
    if (run === generation && !isNew.value) error.value = ''
  } catch (e) {
    if (run === generation)
      error.value = e instanceof Error ? e.message : '批次暂时无法加载。'
  } finally {
    loading.value = false
    finishRefresh()
  }
}
async function loadProblemSearch() {
  await searchProblems()
}
async function renameBatch() {
  await mutate('rename', { name: rename.value.trim() })
}
async function stopBatch() {
  if (window.confirm('终止此批次？未派发的程序将停止运行。'))
    await mutate('stop', {})
}
async function deleteBatch() {
  if (window.confirm('删除此批次及其结果？此操作无法撤销。')) {
    try {
      busy.value = true
      await apiRequest(`/batches/${encodeURIComponent(batchId.value)}/delete`, {
        method: 'POST',
        body: '{}',
      })
      await router.push('/batches')
    } catch (e) {
      error.value = e instanceof Error ? e.message : '删除失败。'
    } finally {
      busy.value = false
    }
  }
}
async function mutate(action: string, body: unknown) {
  busy.value = true
  try {
    await apiRequest(
      `/batches/${encodeURIComponent(batchId.value)}/${action}`,
      { method: 'POST', body: JSON.stringify(body) },
    )
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败。'
  } finally {
    busy.value = false
  }
}
async function openProgram(id: string) {
  const run = generation
  const requestedId = batchId.value
  try {
    const data = await apiRequest<{ program: Program }>(
      `/batches/${encodeURIComponent(batchId.value)}/programs/${encodeURIComponent(id)}`,
    )
    if (run === generation && requestedId === batchId.value)
      detailProgram.value = data.program
  } catch (e) {
    if (run === generation && requestedId === batchId.value)
      error.value = e instanceof Error ? e.message : '程序加载失败。'
  }
}
watch(q, () => {
  void searchProblems()
})
watch(
  [batchId, isNew],
  ([nextId, nextIsNew], [previousId, previousIsNew]) => {
    generation++
    loading.value = true
    error.value = ''
    notice.value = ''
    detailProgram.value = null
    if (nextIsNew && (!previousIsNew || nextId !== previousId)) resetDraft()
    if (nextIsNew || nextId !== previousId) clearDetail()
    void refresh()
  },
  { immediate: true },
)
function onVisibilityChange() {
  if (document.visibilityState === 'visible') void refresh()
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  void refresh()
  void loadProblemSearch()
  timer = setInterval(() => void refresh(), 3000)
})
onBeforeUnmount(() => {
  generation++
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (timer) clearInterval(timer)
})
</script>

<template>
  <main class="batch-page">
    <header class="page-head">
      <div>
        <div class="eyebrow">批量测试</div>
        <h1>
          {{
            isDetail
              ? batch?.name || '批量测试详情'
              : isNew
                ? '新建批量测试'
                : '批量测试'
          }}
        </h1>
        <p>独立管理批量程序评测、结果与运行日志。</p>
      </div>
      <RouterLink v-if="!isNew" class="primary-link" to="/batches/new"
        ><span aria-hidden="true">＋</span> 新建批量测试</RouterLink
      ><RouterLink v-else class="quiet-link" to="/batches"
        >返回批量测试</RouterLink
      >
    </header>
    <div v-if="error" class="notice error" role="alert">{{ error }}</div>
    <div v-if="notice" class="notice success" role="status">{{ notice }}</div>
    <div v-if="online === false" class="offline" role="status">
      <span class="dot"></span>
      <div>
        <strong>评测服务暂不可用</strong
        ><span>新任务将在服务恢复后继续处理。</span>
      </div>
    </div>
    <div v-else-if="online === true && !isDetail" class="online">
      <span class="dot"></span>评测服务在线
    </div>
    <p v-if="loading" class="loading">正在加载…</p>
    <template v-else-if="!isDetail && !isNew">
      <section class="panel list-panel">
        <div class="section-head">
          <div>
            <h2>批次记录</h2>
            <p>{{ total }} 条记录</p>
          </div>
          <button class="secondary" @click="refresh">刷新记录</button>
        </div>
        <div v-if="!batches.length" class="empty">
          <div class="empty-icon">▤</div>
          <strong>还没有批量测试</strong>
          <p>创建一个批次，导入选手程序并查看独立评测结果。</p>
          <RouterLink class="primary-link" to="/batches/new"
            >＋ 新建批量测试</RouterLink
          >
        </div>
        <div v-else class="batch-list">
          <RouterLink
            v-for="item in batches"
            :key="item.id"
            class="batch-row"
            :to="`/batches/${encodeURIComponent(item.id)}`"
            ><div class="batch-icon">▦</div>
            <div class="batch-main">
              <strong>{{ item.name }}</strong><span
                >{{ new Date(item.createdAt).toLocaleString() }} ·
                {{ item.finished }}/{{ item.total }} 项完成</span
              >
            </div>
            <span class="status" :class="item.status">{{
              statusLabel[item.status] || item.status
            }}</span>
            <div class="row-progress">
              <span
                :style="{
                  width: `${item.total ? Math.min(100, (item.finished / item.total) * 100) : 0}%`,
                }"
              ></span></div
          ></RouterLink>
        </div>
        <div v-if="total > pageSize" class="pager">
          <button
            class="secondary"
            :disabled="page <= 1"
            @click="changeListPage(-1)"
          >
            上一页</button
          ><span>第 {{ page }} / {{ Math.ceil(total / pageSize) }} 页</span
          ><button
            class="secondary"
            :disabled="page >= Math.ceil(total / pageSize)"
            @click="changeListPage(1)"
          >
            下一页
          </button>
        </div>
      </section>
    </template>
    <template v-else-if="isNew">
      <section class="panel form-panel">
        <div class="step-heading">
          <span class="step">1</span>
          <div>
            <h2>批次信息</h2>
            <p>为这组独立评测设置名称。</p>
          </div>
        </div>
        <label class="field"
          >批次名称<input
            v-model="name"
            maxlength="100"
            placeholder="例如：春季集训 · 第一次模拟"
        /></label>
      </section>
      <section class="panel form-panel">
        <div class="step-heading">
          <span class="step">2</span>
          <div>
            <h2>选择题目</h2>
            <p>选择 1–100 道可见程序题。别名用于匹配导入目录中的题目文件夹。</p>
          </div>
          <span class="count">{{ selected.length }} / 100</span>
        </div>
        <div class="search">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="10.8" cy="10.8" r="6.8" />
            <path d="m16 16 4.5 4.5" /></svg
          ><input
            v-model="q"
            placeholder="搜索题目标题或题号"
            aria-label="搜索程序题"
          />
        </div>
        <div class="problem-picker">
          <button
            v-for="p in candidates"
            :key="p.slug"
            class="problem-option"
            :class="{ chosen: pickedIds.has(p.slug) }"
            @click="toggleProblem(p)"
          >
            <span class="check">{{
              pickedIds.has(p.slug) ? '✓' : ''
            }}</span><span
              ><strong>{{ p.title }}</strong
              ><small>{{ p.slug }}</small></span
            ><span class="choice">{{
              pickedIds.has(p.slug) ? '已选择' : '选择'
            }}</span></button
          ><button
            v-if="nextOffset !== null"
            class="load-more"
            @click="searchProblems(false)"
          >
            加载更多题目
          </button>
          <p v-if="!candidates.length" class="muted">没有找到匹配的程序题。</p>
        </div>
        <div v-if="selected.length" class="selected-problems">
          <h3>已选题目与文件别名</h3>
          <p class="muted">
            仅匹配“选手/别名.cpp”或“选手/别名/别名.cpp”，别名不区分大小写。
          </p>
          <div v-for="(p, i) in selected" :key="p.slug" class="selected-row">
            <div class="order">{{ String(i + 1).padStart(2, '0') }}</div>
            <div class="selected-title">
              <strong>{{ p.title }}</strong><small>{{ p.slug }}</small>
            </div>
            <label class="alias"
              >文件别名<input
                v-model="aliases[p.slug]"
                maxlength="64"
                @input="reclassify"
            /></label>
            <div class="row-actions">
              <button
                class="icon-button"
                :disabled="i === 0"
                aria-label="上移题目"
                @click="moveProblem(i, -1)"
              >
                ↑</button
              ><button
                class="icon-button"
                :disabled="i === selected.length - 1"
                aria-label="下移题目"
                @click="moveProblem(i, 1)"
              >
                ↓</button
              ><button
                class="icon-button remove"
                aria-label="移除题目"
                @click="removeProblem(p.slug)"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      </section>
      <section class="panel form-panel">
        <div class="step-heading">
          <span class="step">3</span>
          <div>
            <h2>导入选手程序</h2>
            <p>
              支持 ZIP 压缩包、选手文件夹或多个 .cpp 文件。每份源码最多 100
              KiB。
            </p>
          </div>
        </div>
        <div class="import-actions">
          <label class="secondary upload"
            >选择 ZIP / C++ 文件<input
              type="file"
              multiple
              accept=".zip,.cpp"
              @change="onFiles" /></label
          ><label class="secondary upload"
            >选择选手文件夹<input
              type="file"
              multiple
              webkitdirectory
              @change="onFiles" /></label
          ><span class="muted"
            >每份源码最多 100 KiB；最多 100 万选手、100 亿测试点</span
          >
        </div>
        <div v-if="entries.length || skips.length" class="preview">
          <div class="preview-head">
            <div>
              <h3>导入预览</h3>
              <p>
                已识别 {{ programs.length }} 个程序 · 待处理
                {{ skips.length }} 项
              </p>
            </div>
            <button class="quiet-link" @click="clearImport">清空导入</button>
          </div>
          <div v-if="programs.length" class="program-table">
            <p v-if="duplicatePairs.length" class="notice error" role="alert">
              同一选手的同一道题不能导入多个程序：
              {{
                duplicatePairs
                  .map((pair) => `${pair.player} · ${pair.problem}`)
                  .join('、')
              }}
            </p>
            <div class="table-head">
              <span>选手</span><span>题目</span><span>文件路径</span
              ><span></span>
            </div>
            <div
              v-for="(p, i) in programs.slice(
                (previewPage - 1) * 100,
                previewPage * 100,
              )"
              :key="`${p.path}-${i}`"
              class="table-row"
            >
              <input
                v-model="p.name"
                aria-label="选手名称"
                @input="saveProgramCorrection(p, $event)"
              /><select
                :value="programSlugs[p.path]"
                aria-label="所属题目"
                @change="saveProgramCorrection(p, $event)"
              >
                <option
                  v-for="problem in selected"
                  :key="problem.slug"
                  :value="problem.slug"
                >
                  {{ problem.title }} · {{ aliasFor(problem) }}
                </option></select
              ><code>{{ p.path }}</code
              ><button class="remove-text" @click="removeImportedProgram(p)">
                移除
              </button>
            </div>
            <div v-if="programs.length > 100" class="pagination">
              <button
                class="secondary"
                :disabled="previewPage <= 1"
                @click="previewPage--"
              >
                上一页
              </button>
              <span
                >{{ previewPage }} /
                {{ Math.ceil(programs.length / 100) }}</span
              >
              <button
                class="secondary"
                :disabled="previewPage >= Math.ceil(programs.length / 100)"
                @click="previewPage++"
              >
                下一页
              </button>
            </div>
          </div>
          <div
            v-if="programs.length && missingSubmissions.length"
            class="missing-preview"
          >
            <strong>缺少的题目提交（仅预览）</strong>
            <p
              v-for="item in missingSubmissions"
              :key="`${item.participant}:${item.alias}`"
            >
              <span>{{ item.participant }}</span><span
                >未提交 {{ item.problem }}（{{ item.alias }}.cpp）</span
              >
            </p>
          </div>
          <details v-if="skips.length" class="skips">
            <summary>待处理 / 跳过 {{ skips.length }} 项</summary>
            <div v-for="s in skips" :key="s.path" class="skip-row">
              <div>
                <code>{{ s.path }}</code><small>{{ s.reason }}</small>
              </div>
              <div
                v-if="
                  manual[s.path] ||
                  s.reason.includes('手动指定') ||
                  s.reason.includes('手动选择')
                "
                class="manual"
              >
                <input
                  v-model="manual[s.path].name"
                  placeholder="选手名称"
                  aria-label="手动指定选手名称"
                /><select
                  v-model="manual[s.path].slug"
                  aria-label="手动指定题目"
                >
                  <option v-for="p in selected" :key="p.slug" :value="p.slug">
                    {{ p.title }}
                  </option></select
                ><button class="secondary" @click="addManual(s)">加入</button>
              </div>
            </div>
          </details>
        </div>
      </section>
      <div class="create-footer">
        <div>
          <strong
            >{{ programs.length }} 个程序 · {{ selected.length }} 道题</strong
          ><span>{{
            online === false
              ? '评测服务离线，创建后任务将排队'
              : '检查导入后即可启动批量评测'
          }}</span>
        </div>
        <button
          class="primary"
          :disabled="
            busy ||
            !programs.length ||
            !selected.length ||
            duplicatePairs.length > 0
          "
          @click="createBatch"
        >
          {{ busy ? '正在创建…' : '创建并开始评测' }}
        </button>
      </div>
    </template>
    <template v-else-if="batch">
      <section class="panel detail-summary">
        <div class="detail-top">
          <div>
            <span class="status" :class="batch.status">{{
              statusLabel[batch.status] || batch.status
            }}</span>
            <h2>{{ batch.name }}</h2>
            <p>
              创建于 {{ new Date(batch.createdAt).toLocaleString() }} ·
              {{ batch.finished }} / {{ batch.total }} 项完成
            </p>
          </div>
          <div v-if="batch.canManage" class="manage">
            <input
              v-model="rename"
              aria-label="批次名称"
              maxlength="100"
            /><button
              class="secondary"
              :disabled="busy || !rename.trim()"
              @click="renameBatch"
            >
              保存名称</button
            ><button
              v-if="['preparing', 'queued', 'running'].includes(batch.status)"
              class="secondary"
              :disabled="busy"
              @click="stopBatch"
            >
              终止</button
            ><button class="danger" :disabled="busy" @click="deleteBatch">
              删除
            </button>
          </div>
        </div>
        <div class="progress">
          <span :style="{ width: `${completion}%` }"></span>
        </div>
        <div v-if="progress.length" class="problem-progress">
          <div v-for="item in progress" :key="item.label">
            <strong>{{ item.label }}</strong><span
              >{{ item.finished }}/{{ item.total }} 完成</span
            ><span v-if="item.active">{{ item.active }} 项评测中</span>
          </div>
        </div>
        <div class="progress-caption">
          {{ completion }}% 完成
          <span v-if="batch.finished < batch.total"
            >· 剩余 {{ batch.total - batch.finished }} 项{{
              online === false ? '，评测服务离线，任务将在恢复后继续' : ''
            }}</span
          >
        </div>
      </section>
      <section class="panel">
        <div class="section-head">
          <div>
            <h2>批次结果</h2>
            <p>
              每道题按 100
              分计。待评表示程序已提交但尚未完成，缺交表示未提交；点击待评或得分可查看程序详情。
            </p>
          </div>
          <input
            v-model="resultQ"
            class="result-search"
            placeholder="筛选选手"
          />
        </div>
        <div class="table-scroll">
          <div v-if="entrantTotal > 100" class="pagination">
            <button
              class="secondary"
              :disabled="detailPage <= 1"
              @click="changeDetailPage(-1)"
            >
              上一页
            </button>
            <span
              >{{ detailPage }} / {{ Math.ceil(entrantTotal / 100) }} · 共
              {{ entrantTotal }} 人</span
            >
            <button
              class="secondary"
              :disabled="detailPage >= Math.ceil(entrantTotal / 100)"
              @click="changeDetailPage(1)"
            >
              下一页
            </button>
          </div>
          <table>
            <thead>
              <tr>
                <th>
                  <button class="sort-button" @click="sortBy('rank')">
                    排名
                  </button>
                </th>
                <th>
                  <button class="sort-button" @click="sortBy('name')">
                    选手
                  </button>
                </th>
                <th>
                  <button class="sort-button" @click="sortBy('solved')">
                    通过题数
                  </button>
                </th>
                <th>
                  <button class="sort-button" @click="sortBy('score')">
                    总分
                  </button>
                </th>
                <th v-for="p in problems" :key="p.slug">
                  <button
                    class="sort-button"
                    @click="sortBy(`problem:${p.label}`)"
                  >
                    {{ p.label }}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in visibleRows" :key="row.name">
                <td>
                  {{
                    row.problems.some((cell) => cell.score !== null)
                      ? row.rank
                      : '—'
                  }}
                </td>
                <td>
                  <strong>{{ row.name }}</strong>
                </td>
                <td>{{ row.solved }}</td>
                <td>
                  <strong>{{
                    row.problems.some((cell) => cell.score !== null)
                      ? row.score
                      : '—'
                  }}</strong>
                </td>
                <td v-for="cell in row.problems" :key="cell.label">
                  <button
                    v-if="cell.programId"
                    class="score-link"
                    @click="openProgram(cell.programId)"
                  >
                    {{ cell.score ?? '待评'
                    }}<span v-if="cell.solved"> ✓</span></button
                  ><span v-else>{{ cell.score ?? '缺交' }}</span>
                </td>
              </tr>
              <tr v-if="!visibleRows.length">
                <td colspan="99" class="muted">暂无结果。</td>
              </tr>
            </tbody>
          </table>
          <div v-if="entrantTotal > 100" class="pagination">
            <button
              class="secondary"
              :disabled="detailPage <= 1"
              @click="changeDetailPage(-1)"
            >
              上一页
            </button>
            <span>{{ detailPage }} / {{ Math.ceil(entrantTotal / 100) }}</span>
            <button
              class="secondary"
              :disabled="detailPage >= Math.ceil(entrantTotal / 100)"
              @click="changeDetailPage(1)"
            >
              下一页
            </button>
          </div>
        </div>
      </section>
      <section class="panel">
        <div class="section-head">
          <div>
            <h2>运行日志</h2>
            <p>评测任务的准备、派发与结果记录。</p>
          </div>
        </div>
        <ul class="logs">
          <li v-for="(log, i) in logs" :key="log.id || i">
            <time>{{
              new Date(log.at || log.createdAt || Date.now()).toLocaleString()
            }}</time><span class="log-kind">{{
              log.level || log.type || '事件'
            }}</span
            ><span
              >{{ log.message || log.reason
              }}<small v-if="log.path">{{ log.path }}</small></span
            >
          </li>
          <li v-if="!logs.length" class="muted">暂无日志。</li>
        </ul>
      </section>
      <div
        v-if="detailProgram"
        class="modal-backdrop"
        @click.self="detailProgram = null"
      >
        <section class="modal" role="dialog" aria-modal="true">
          <div class="section-head">
            <div>
              <h2>程序详情</h2>
              <p>{{ detailProgram.name }} · {{ detailProgram.label }}</p>
            </div>
            <button class="secondary" @click="detailProgram = null">
              关闭
            </button>
          </div>
          <dl class="program-meta">
            <div>
              <dt>状态</dt>
              <dd>
                {{
                  detailProgram.verdict ||
                  statusLabel[detailProgram.status] ||
                  detailProgram.status
                }}
              </dd>
            </div>
            <div>
              <dt>得分</dt>
              <dd>{{ detailProgram.score ?? '—' }}</dd>
            </div>
            <div>
              <dt>运行时间</dt>
              <dd>
                {{
                  detailProgram.runtimeMs == null
                    ? '—'
                    : `${detailProgram.runtimeMs} ms`
                }}
              </dd>
            </div>
            <div>
              <dt>测试点</dt>
              <dd>{{ detailProgram.caseCount ?? '—' }}</dd>
            </div>
            <div>
              <dt>文件</dt>
              <dd>{{ detailProgram.path }}</dd>
            </div>
          </dl>
          <pre>{{ detailProgram.source }}</pre>
        </section>
      </div>
    </template>
    <section v-else-if="isDetail" class="panel empty">
      <strong>没有找到这个批次</strong
      ><RouterLink class="quiet-link" to="/batches">返回批次列表</RouterLink>
    </section>
  </main>
</template>

<style scoped>
.batch-page {
  max-width: 1120px;
  margin: 32px auto 72px;
  padding: 0 24px;
  color: var(--text);
  font-size: 16px;
}
.page-head,
.section-head,
.detail-top,
.step-heading,
.preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
}
.page-head {
  margin-bottom: 26px;
}
.eyebrow {
  color: #2563eb;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.06em;
}
.page-head h1 {
  margin: 8px 0;
  font-size: 30px;
  letter-spacing: -0.02em;
}
.page-head p,
.section-head p,
.step-heading p,
.detail-top p {
  margin: 5px 0;
  color: var(--muted);
}
.primary-link,
.primary,
.quiet-link,
.secondary,
.danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: 8px;
  padding: 10px 15px;
  font: inherit;
  font-weight: 650;
  text-decoration: none;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s;
}
.primary-link,
.primary {
  color: white;
  background: #2563eb;
  border: 1px solid #2563eb;
}
.primary-link:hover,
.primary:hover {
  background: #1d4ed8;
}
.primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.quiet-link {
  color: #2563eb;
  background: transparent;
  border: 1px solid transparent;
}
.secondary {
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
}
.danger {
  color: #b42318;
  background: var(--surface);
  border: 1px solid #f2b8b5;
}
.panel {
  padding: 22px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 13px;
  margin: 16px 0;
  box-shadow: 0 2px 8px #0f172a08;
}
.panel h2 {
  margin: 0;
  font-size: 20px;
}
.section-head {
  margin-bottom: 18px;
}
.batch-list {
  border-top: 1px solid var(--border);
}
.batch-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 78px;
  padding: 14px 8px;
  color: inherit;
  text-decoration: none;
  border-bottom: 1px solid var(--border);
}
.batch-row:hover {
  background: color-mix(in srgb, #2563eb 4%, var(--surface));
}
.batch-icon,
.empty-icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 10px;
  color: #2563eb;
  background: #eff6ff;
  font-size: 20px;
}
.batch-main {
  display: grid;
  gap: 5px;
  flex: 1;
  min-width: 0;
}
.batch-main span,
.status {
  font-size: 13px;
  color: var(--muted);
}
.status {
  padding: 5px 9px;
  border-radius: 99px;
  background: var(--surface-muted);
  font-weight: 650;
  color: var(--text);
}
.status.running {
  color: #2563eb;
  background: #eff6ff;
}
.status.finished,
.status.completed {
  color: #15803d;
  background: #ecfdf3;
}
.status.failed,
.status.stopped,
.status.cancelled {
  color: #b42318;
  background: #fef3f2;
}
.row-progress {
  position: absolute;
  bottom: 0;
  left: 64px;
  right: 12px;
  height: 2px;
  background: var(--border);
}
.row-progress span,
.progress span {
  display: block;
  height: 100%;
  background: #2563eb;
  transition: width 0.3s;
}
.empty {
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 10px;
  padding: 56px 18px;
}
.empty p {
  color: var(--muted);
  margin: 0 0 8px;
}
.empty strong {
  font-size: 18px;
}
.pager {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 16px;
  margin-top: 20px;
}
.pager span,
.muted {
  color: var(--muted);
}
.notice,
.offline {
  border-radius: 9px;
  padding: 12px 15px;
  margin: 12px 0;
}
.error {
  color: #b42318;
  background: #fef3f2;
  border: 1px solid #fecdca;
}
.success {
  color: #067647;
  background: #ecfdf3;
  border: 1px solid #abefc6;
}
.offline {
  display: flex;
  gap: 12px;
  background: #fffaeb;
  border: 1px solid #fedf89;
  color: #93370d;
}
.offline div {
  display: grid;
  gap: 3px;
}
.offline span:not(.dot) {
  font-size: 14px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #f79009;
  margin-top: 6px;
}
.online {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #15803d;
  font-size: 14px;
  margin: -12px 0 16px 3px;
}
.online .dot {
  background: #12b76a;
  margin: 0;
}
.form-panel {
  padding: 24px;
}
.step-heading {
  justify-content: flex-start;
  margin-bottom: 20px;
}
.step-heading > div {
  flex: 1;
}
.step-heading h2 {
  margin: 0;
}
.step {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: #eff6ff;
  color: #2563eb;
  font-weight: 750;
}
.count {
  color: #2563eb;
  font-weight: 700;
}
.field {
  display: grid;
  gap: 8px;
  max-width: 560px;
  font-weight: 650;
}
.field input,
.alias input,
.manage input,
.result-search,
.search input,
.manual input,
select {
  font: inherit;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  min-width: 0;
}
.field input:focus,
.alias input:focus,
.search input:focus {
  outline: 3px solid #2563eb22;
  border-color: #2563eb;
}
.search {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 0 12px;
  color: var(--muted);
}
.search input {
  flex: 1;
  border: 0;
  outline: 0;
  padding: 12px 0;
}
.problem-picker {
  max-height: 300px;
  overflow: auto;
  margin: 12px 0;
  border: 1px solid var(--border);
  border-radius: 9px;
}
.problem-option {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  text-align: left;
  padding: 11px 13px;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.problem-option:hover,
.problem-option.chosen {
  background: color-mix(in srgb, #2563eb 5%, var(--surface));
}
.problem-option > span:nth-child(2) {
  display: grid;
  gap: 3px;
  flex: 1;
}
.problem-option small,
.selected-title small {
  color: var(--muted);
  font-size: 13px;
}
.check {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--border);
  border-radius: 5px;
  color: white;
}
.chosen .check {
  background: #2563eb;
  border-color: #2563eb;
}
.choice {
  color: #2563eb;
  font-size: 13px;
}
.load-more {
  display: block;
  width: 100%;
  padding: 12px;
  background: var(--surface);
  color: #2563eb;
  border: 0;
  cursor: pointer;
  font: inherit;
}
.selected-problems {
  margin-top: 24px;
}
.selected-problems h3,
.preview h3 {
  font-size: 16px;
  margin: 0 0 5px;
}
.selected-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px;
  border-top: 1px solid var(--border);
}
.order {
  color: #2563eb;
  font-size: 13px;
  font-weight: 700;
}
.selected-title {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 120px;
}
.alias {
  display: grid;
  gap: 5px;
  width: 190px;
  font-size: 12px;
  color: var(--muted);
}
.alias input {
  padding: 8px 10px;
  color: var(--text);
  font-size: 14px;
}
.row-actions {
  display: flex;
  gap: 4px;
}
.icon-button {
  width: 32px;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.icon-button:disabled {
  opacity: 0.4;
}
.icon-button.remove {
  color: #b42318;
}
.import-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.upload {
  position: relative;
  overflow: hidden;
}
.upload input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.preview {
  margin-top: 22px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}
.preview-head p {
  margin: 5px 0;
  color: var(--muted);
}
.program-table {
  margin-top: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.table-head,
.table-row {
  display: grid;
  grid-template-columns: 1fr 1.25fr 1.8fr 60px;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
}
.table-head {
  background: var(--surface-muted);
  color: var(--muted);
  font-size: 13px;
}
.table-row {
  border-top: 1px solid var(--border);
}
.table-row input,
.table-row select {
  width: 100%;
  font: inherit;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 7px;
}
.table-row code,
.skip-row code {
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 13px;
}
.remove-text {
  border: 0;
  background: none;
  color: #b42318;
  cursor: pointer;
  font: inherit;
}
.skips {
  margin-top: 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
}
.skips summary {
  cursor: pointer;
  font-weight: 650;
}
.skip-row {
  display: flex;
  justify-content: space-between;
  gap: 15px;
  align-items: center;
  padding: 12px 0;
  border-top: 1px solid var(--border);
}
.skip-row > div:first-child {
  display: grid;
  gap: 4px;
}
.skip-row small {
  color: var(--muted);
}
.manual {
  display: flex;
  gap: 7px;
}
.manual input {
  width: 130px;
}
.create-footer {
  position: sticky;
  bottom: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin: 20px -24px 0;
  padding: 16px 24px;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  border-top: 1px solid var(--border);
  backdrop-filter: blur(10px);
}
.create-footer > div {
  display: grid;
  gap: 4px;
}
.create-footer > div span {
  color: var(--muted);
  font-size: 14px;
}
.detail-summary {
  padding: 24px;
}
.detail-top {
  align-items: flex-start;
}
.detail-top h2 {
  margin: 10px 0 4px;
}
.manage {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.manage input {
  width: 200px;
}
.progress {
  height: 8px;
  background: var(--surface-muted);
  border-radius: 99px;
  overflow: hidden;
  margin-top: 18px;
}
.progress span {
  border-radius: 99px;
}
.sort-button {
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 650;
  cursor: pointer;
  padding: 0;
}
.problem-progress {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 8px;
  margin-top: 14px;
}
.problem-progress > div {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--muted);
}
.problem-progress strong {
  color: var(--text);
}
.progress-caption {
  margin-top: 8px;
  color: var(--muted);
  font-size: 14px;
}
.table-scroll {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
}
th,
td {
  text-align: left;
  padding: 12px;
  border-bottom: 1px solid var(--border);
}
th {
  font-size: 13px;
  color: var(--muted);
  background: var(--surface-muted);
}
.score-link {
  border: 0;
  background: none;
  color: #2563eb;
  font: inherit;
  cursor: pointer;
}
.result-search {
  width: 190px;
}
.logs {
  list-style: none;
  padding: 0;
  margin: 0;
}
.logs li {
  display: grid;
  grid-template-columns: 170px 92px 1fr;
  gap: 12px;
  padding: 12px 4px;
  border-top: 1px solid var(--border);
}
.logs time,
.log-kind {
  font-size: 13px;
  color: var(--muted);
}
.logs small {
  display: block;
  overflow-wrap: anywhere;
  color: var(--muted);
  margin-top: 4px;
}
.program-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 20px;
}
.program-meta div {
  display: flex;
  gap: 8px;
}
.program-meta dt {
  color: var(--muted);
}
.program-meta dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  padding: 20px;
  background: #10182888;
}
.modal {
  width: min(760px, 100%);
  max-height: 90vh;
  overflow: auto;
  padding: 22px;
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
}
.modal pre {
  overflow: auto;
  max-height: 50vh;
  padding: 14px;
  border-radius: 8px;
  background: var(--surface-muted);
  font-size: 13px;
}
.loading {
  color: var(--muted);
}
@media (max-width: 700px) {
  .batch-page {
    margin: 22px auto 56px;
    padding: 0 14px;
  }
  .page-head {
    align-items: flex-start;
  }
  .page-head h1 {
    font-size: 25px;
  }
  .page-head p {
    max-width: 240px;
  }
  .panel,
  .form-panel {
    padding: 17px;
  }
  .batch-row {
    gap: 9px;
  }
  .batch-icon {
    display: none;
  }
  .batch-main span {
    font-size: 12px;
  }
  .batch-row > .status {
    white-space: nowrap;
  }
  .selected-row {
    flex-wrap: wrap;
  }
  .selected-title {
    flex-basis: calc(100% - 55px);
  }
  .alias {
    width: calc(100% - 100px);
    margin-left: 36px;
  }
  .row-actions {
    margin-left: auto;
  }
  .table-head {
    display: none;
  }
  .table-row {
    grid-template-columns: 1fr 1fr;
  }
  .table-row code {
    grid-column: 1/-1;
  }
  .table-row button {
    justify-self: start;
  }
  .skip-row,
  .detail-top {
    align-items: flex-start;
    flex-direction: column;
  }
  .manual {
    width: 100%;
    flex-wrap: wrap;
  }
  .manual input {
    flex: 1;
  }
  .manage {
    justify-content: flex-start;
  }
  .manage input {
    width: 100%;
  }
  .logs li {
    grid-template-columns: 1fr auto;
  }
  .logs li > span:last-child {
    grid-column: 1/-1;
  }
  .create-footer {
    margin-left: -17px;
    margin-right: -17px;
    padding: 13px 17px;
  }
  .create-footer > div span {
    font-size: 12px;
  }
  .create-footer .primary {
    white-space: nowrap;
    padding: 10px 12px;
  }
  .result-search {
    width: 130px;
  }
  .section-head {
    align-items: flex-start;
  }
}
</style>
