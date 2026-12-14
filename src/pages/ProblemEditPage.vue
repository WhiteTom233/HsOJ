<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { loadSession } from '../sites/session'
import {
  pairLocalFiles,
  validTestPath,
  type ImportPair,
  type TestCase,
} from '../sites/testdata'

type Problem = {
  slug: string
  title: string
  statement: string
  kind: 'program' | 'output-only'
  tags: string[]
  limits: { timeMs: number; memoryMb: number }
  sampleCases: { input: string; output: string }[]
  cases: TestCase[]
  revision: number
}
const route = useRoute(),
  router = useRouter()
const slug = computed(() => String(route.params.slug || ''))
const isNew = computed(
  () => route.path.endsWith('/problems/new') || slug.value === 'new',
)
const problem = ref<Problem | null>(null),
  loading = ref(true),
  saving = ref(false)
const error = ref(''),
  saveError = ref(''),
  message = ref(''),
  samplesText = ref('[]'),
  tagsText = ref('')
const cases = ref<TestCase[]>([]),
  advanced = ref(false),
  casesText = ref('[]'),
  advancedError = ref('')
const form = ref({
  slug: '',
  title: '',
  statement: '',
  kind: 'program' as 'program' | 'output-only',
  timeMs: 2000,
  memoryMb: 256,
})
const importPairs = ref<ImportPair[]>([]),
  importing = ref(false),
  importError = ref(''),
  appendImported = ref(false),
  importInfo = ref('')
const selectedDirectory = ref(''),
  casePage = ref(0),
  pathDrafts = ref<Record<number, string>>({})
let loadGeneration = 0,
  importGeneration = 0
const pathError = (path: string) =>
  !validTestPath(path)
    ? '路径须为不超过 255 字符的相对 .in 路径；不能包含空段、.、..、反斜杠、冒号或控制字符。'
    : ''
const duplicates = computed(() => {
  const seen = new Set<string>()
  return cases.value.flatMap((item, index) => {
    if (!item.path) return []
    const key = item.path.toLowerCase()
    const repeated = seen.has(key)
    seen.add(key)
    return repeated ? [index] : []
  })
})
const directories = computed(() => {
  const dirs = new Set<string>()
  for (const item of cases.value)
    dirs.add(
      !item.path
        ? '(无目录)'
        : item.path.includes('/')
          ? item.path.slice(0, item.path.lastIndexOf('/'))
          : '(根目录)',
    )
  return [...dirs].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )
})
const filteredCases = computed(() =>
  cases.value
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      const dir = !item.path
        ? '(无目录)'
        : item.path.includes('/')
          ? item.path.slice(0, item.path.lastIndexOf('/'))
          : '(根目录)'
      return !selectedDirectory.value || selectedDirectory.value === dir
    }),
)
const pageCases = computed(() =>
  filteredCases.value.slice(casePage.value * 50, casePage.value * 50 + 50),
)
const casesError = computed(() => {
  if (cases.value.length < 1 || cases.value.length > 500)
    return '隐藏测试点数量须为 1–500。'
  for (let i = 0; i < cases.value.length; i++) {
    const c = cases.value[i]!
    if (typeof c.input !== 'string' || typeof c.output !== 'string')
      return `第 ${i + 1} 个测试点的输入和输出必须是文本。`
    if (c.input.length > 50000 || c.output.length > 50000)
      return `第 ${i + 1} 个测试点的输入和输出各自最多 50000 字符。`
    if (c.path && pathError(c.path))
      return `第 ${i + 1} 个测试点：${pathError(c.path)}`
  }
  if (duplicates.value.length) return '测试点相对路径必须忽略大小写唯一。'
  return ''
})
const payloadBytes = computed(() => {
  const draft = {
    slug: form.value.slug,
    title: form.value.title,
    statement: form.value.statement,
    kind: form.value.kind,
    tags: tagsText.value
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    samples: safeJson(samplesText.value),
    cases: cases.value.map(({ input, output, path }) => ({
      input,
      output,
      ...(path ? { path } : {}),
    })),
    limits: {
      timeMs: Number(form.value.timeMs),
      memoryMb: Number(form.value.memoryMb),
    },
    ...(problem.value ? { revision: problem.value.revision } : {}),
  }
  return new TextEncoder().encode(JSON.stringify(draft)).byteLength
})
const sizeError = computed(() =>
  payloadBytes.value > 1024 * 1024
    ? `保存请求中的样例和测试数据为 ${payloadBytes.value.toLocaleString()} 字节，超过 1 MiB。`
    : '',
)
function safeJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
watch(
  cases,
  (value) => {
    if (!advanced.value) casesText.value = JSON.stringify(value, null, 2)
  },
  { deep: true },
)
watch(casesText, (value) => {
  if (!advanced.value) return
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      !Array.isArray(parsed) ||
      parsed.some(
        (item) =>
          !item ||
          typeof item !== 'object' ||
          Array.isArray(item) ||
          typeof item.input !== 'string' ||
          typeof item.output !== 'string' ||
          ('path' in item && typeof item.path !== 'string'),
      )
    )
      throw Error(
        '每个测试点必须是含字符串 input、output 以及可选字符串 path 的对象。',
      )
    cases.value = parsed as TestCase[]
    advancedError.value = ''
  } catch (e) {
    advancedError.value = (e as Error).message
  }
})
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch('/api' + path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
  return b
}
async function load() {
  const generation = ++loadGeneration
  ++importGeneration
  loading.value = true
  error.value = ''
  importPairs.value = []
  importError.value = ''
  importInfo.value = ''
  appendImported.value = false
  importing.value = false
  selectedDirectory.value = ''
  casePage.value = 0
  pathDrafts.value = {}
  advancedError.value = ''
  saveError.value = ''
  message.value = ''
  saving.value = false
  advanced.value = false
  const session = await loadSession()
  if (!session) {
    error.value = '请先登录后再创建或编辑题目。'
    loading.value = false
    return
  }
  if (!isNew.value && !session.isOwner) {
    error.value = '只有站点所有者可以编辑题目。'
    loading.value = false
    return
  }
  if (isNew.value) {
    problem.value = null
    form.value = {
      slug: '',
      title: '',
      statement: '',
      kind: 'program',
      timeMs: 2000,
      memoryMb: 256,
    }
    samplesText.value = '[]'
    cases.value = []
    casesText.value = '[]'
    tagsText.value = ''
    loading.value = false
    return
  }
  try {
    const b = await api(`/problems/${encodeURIComponent(slug.value)}/edit`)
    if (generation !== loadGeneration) return
    const p = b.problem as Problem
    problem.value = p
    form.value = {
      slug: p.slug,
      title: p.title,
      statement: p.statement,
      kind: p.kind || 'program',
      timeMs: p.limits.timeMs,
      memoryMb: p.limits.memoryMb,
    }
    samplesText.value = JSON.stringify(p.sampleCases || [], null, 2)
    cases.value = Array.isArray(p.cases) ? p.cases : []
    casesText.value = JSON.stringify(cases.value, null, 2)
    tagsText.value = (p.tags || []).join(', ')
  } catch (e) {
    if (generation === loadGeneration) error.value = (e as Error).message
  } finally {
    if (generation === loadGeneration) loading.value = false
  }
}
watch([slug, () => route.path], () => void load())
onMounted(load)
function addCase() {
  if (cases.value.length < 500) {
    cases.value.push({ input: '', output: '' })
    selectedDirectory.value = ''
    casePage.value = Math.floor((cases.value.length - 1) / 50)
  }
}
function updatePathDraft(index: number, event: Event) {
  pathDrafts.value[index] = (event.target as HTMLInputElement).value
}
function commitPath(index: number) {
  if (!cases.value[index]) return
  if (pathDrafts.value[index] !== undefined)
    cases.value[index]!.path = pathDrafts.value[index] || undefined
  delete pathDrafts.value[index]
  selectedDirectory.value = ''
  casePage.value = Math.floor(index / 50)
}
function commitPendingPaths() {
  for (const index of Object.keys(pathDrafts.value).map(Number))
    commitPath(index)
}
function move(index: number, offset: number) {
  commitPendingPaths()
  const target = index + offset
  if (target < 0 || target >= cases.value.length) return
  const next = [...cases.value]
  ;[next[index], next[target]] = [next[target]!, next[index]!]
  cases.value = next
  casePage.value = Math.floor(
    filteredCases.value.findIndex((entry) => entry.index === target) / 50,
  )
}
function removeCase(index: number) {
  commitPendingPaths()
  cases.value.splice(index, 1)
  casePage.value = Math.min(
    casePage.value,
    Math.max(0, Math.ceil(filteredCases.value.length / 50) - 1),
  )
}
function toggleAdvanced() {
  if (!advanced.value) {
    casesText.value = JSON.stringify(cases.value, null, 2)
    advancedError.value = ''
    advanced.value = true
    return
  }
  if (advancedError.value) {
    if (
      !window.confirm(
        '高级 JSON 内容无效。放弃这些无效修改并恢复为当前工作区数据？',
      )
    )
      return
    casesText.value = JSON.stringify(cases.value, null, 2)
    advancedError.value = ''
  }
  advanced.value = false
  casesText.value = JSON.stringify(cases.value, null, 2)
}
function selectDirectory(directory: string) {
  selectedDirectory.value = directory
  casePage.value = 0
}
function handleFilesChange(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  void readFiles(files)
}
function relativeName(file?: File) {
  if (!file) return ''
  return (
    (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
    file.name
  )
}
async function readFiles(files: File[]) {
  const generation = ++importGeneration
  importing.value = true
  importError.value = ''
  importInfo.value = ''
  importPairs.value = []
  try {
    if (files.length > 2000)
      throw Error(
        `所选文件有 ${files.length.toLocaleString()} 个，超过 2,000 个上限，请分批选择。`,
      )
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    if (totalBytes > 1024 * 1024)
      throw Error(
        `所选文件共 ${totalBytes.toLocaleString()} 字节，超过 1 MiB，请分批导入。`,
      )
    const pairs = pairLocalFiles(
      files,
      new Set(
        cases.value.map((c) => (c.path || '').toLowerCase()).filter(Boolean),
      ),
    )
    await Promise.all(
      pairs.map(async (pair) => {
        if (pair.status !== 'paired') return
        const decode = async (file: File) =>
          new TextDecoder('utf-8', { fatal: true }).decode(
            await file.arrayBuffer(),
          )
        if (pair.inputFile) pair.input = await decode(pair.inputFile)
        if (pair.outputFile) pair.output = await decode(pair.outputFile)
        if (
          (pair.input?.length ?? 0) > 50000 ||
          (pair.output?.length ?? 0) > 50000
        )
          throw Error(`测试点 ${pair.path} 超过每项 50000 字符上限。`)
      }),
    )
    if (generation !== importGeneration) return
    importPairs.value = pairs
    appendImported.value = false
    importInfo.value = pairs.length ? '' : '未找到 .in、.out 或 .ans 文件。'
  } catch (e) {
    if (generation === importGeneration)
      importError.value = (e as Error).message
  } finally {
    if (generation === importGeneration) importing.value = false
  }
}
function confirmImport() {
  const ready = importPairs.value.filter(
    (p) =>
      p.status === 'paired' && p.input !== undefined && p.output !== undefined,
  )
  if (!ready.length || cases.value.length + ready.length > 500) return
  cases.value.push(
    ...ready.map((p) => ({ input: p.input!, output: p.output!, path: p.path })),
  )
  selectedDirectory.value = ''
  casePage.value = Math.floor(
    Math.max(
      0,
      filteredCases.value.findIndex(
        ({ item }) => item.path === ready[ready.length - 1]!.path,
      ),
    ) / 50,
  )
  importPairs.value = []
  appendImported.value = true
}
async function save() {
  if (saving.value) return
  commitPendingPaths()
  saving.value = true
  const generation = loadGeneration
  saveError.value = ''
  message.value = ''
  try {
    const samples = JSON.parse(samplesText.value)
    if (!Array.isArray(samples)) throw Error('公开样例必须是 JSON 数组')
    if (advanced.value && advancedError.value) throw Error(advancedError.value)
    if (casesError.value) throw Error(casesError.value)
    if (isNew.value && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(form.value.slug))
      throw Error(
        '题目标识须为 1–80 位小写字母、数字或连字符，且以字母或数字开头',
      )
    const cleanCases = cases.value.map(({ input, output, path }) => ({
      input,
      output,
      ...(path ? { path } : {}),
    }))
    const payload = {
      slug: form.value.slug,
      title: form.value.title,
      statement: form.value.statement,
      kind: form.value.kind,
      tags: tagsText.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      samples,
      cases: cleanCases,
      limits: {
        timeMs: Number(form.value.timeMs),
        memoryMb: Number(form.value.memoryMb),
      },
      ...(problem.value ? { revision: problem.value.revision } : {}),
    }
    const body = JSON.stringify(payload),
      bytes = new TextEncoder().encode(body).byteLength
    if (bytes > 1024 * 1024)
      throw Error(`保存请求为 ${bytes.toLocaleString()} 字节，超过 1 MiB。`)
    const b = await api(
      isNew.value
        ? '/problems'
        : `/problems/${encodeURIComponent(slug.value)}/edit`,
      { method: 'POST', body },
    )
    if (generation !== loadGeneration) return
    problem.value = b.problem
    message.value = isNew.value ? '题目已创建' : '题目已保存'
    await router.push(
      `/problems/${encodeURIComponent(isNew.value ? form.value.slug : slug.value)}`,
    )
  } catch (e) {
    if (generation === loadGeneration) saveError.value = (e as Error).message
  } finally {
    if (generation === loadGeneration) saving.value = false
  }
}
async function deleteProblem() {
  if (
    !problem.value ||
    saving.value ||
    !window.confirm(`删除题目“${problem.value.title}”？此操作无法撤销。`)
  )
    return
  saving.value = true
  saveError.value = ''
  try {
    await api(`/problems/${encodeURIComponent(slug.value)}/delete`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    await router.push('/problems')
  } catch (e) {
    saveError.value = (e as Error).message
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <section class="problem-edit">
    <nav class="breadcrumbs">
      <RouterLink to="/problems">题目列表</RouterLink> / {{ slug }}
    </nav>
    <h1>{{ isNew ? '新建题目' : '编辑题目' }}</h1>
    <p v-if="loading">正在载入题目配置…</p>
    <div v-else-if="error" class="error-message" role="alert">
      {{ error }} <button class="secondary" @click="load">重试</button>
    </div>
    <form v-else-if="isNew || problem" class="edit-form" @submit.prevent="save">
      <p class="notice wide">
        {{
          isNew
            ? '创建成功后题目立即公开，样例可见，隐藏测试数据仅用于评测。'
            : '修改将更新当前题目配置；已收件的评测仍使用收件时固定的配置。'
        }}
      </p>
      <label v-if="isNew"
        >题目标识<input
          v-model="form.slug"
          required
          maxlength="80"
          pattern="[a-z0-9][a-z0-9-]{0,79}"
          placeholder="sum-two-numbers"
      /></label>
      <label
        >题目标题<input v-model="form.title" required maxlength="200"
      /></label>
      <label
        >题型<select v-model="form.kind">
          <option value="program">编程题</option>
          <option value="output-only">仅输出题</option>
        </select></label
      >
      <label class="wide"
        >题目描述<textarea
          v-model="form.statement"
          required
          maxlength="30000"
          rows="9"
        />
      </label>
      <label
        >时间限制（毫秒）<input
          v-model.number="form.timeMs"
          type="number"
          min="100"
          max="5000"
          required
      /></label>
      <label
        >内存限制（MB）<input
          v-model.number="form.memoryMb"
          type="number"
          min="32"
          max="512"
          required
      /></label>
      <label class="wide">标签（逗号分隔）<input v-model="tagsText" /></label>
      <label class="wide"
        >公开样例 JSON<textarea
          v-model="samplesText"
          class="json"
          rows="7"
        /><small>这里的样例会显示在题面。</small></label
      >
      <section class="wide cases-workspace">
        <header>
          <div>
            <h2>隐藏测试点</h2>
            <p>
              仅用于评测，保存前只保存在此草稿中。{{ cases.length }} / 500 项 ·
              {{ payloadBytes.toLocaleString() }} / 1,048,576 字节
            </p>
          </div>
          <button type="button" class="secondary" @click="toggleAdvanced">
            {{ advanced ? '切换到测试点工作区' : '高级 JSON 模式' }}
          </button>
        </header>
        <div v-if="!advanced" class="case-tools">
          <button
            type="button"
            class="secondary"
            :disabled="cases.length >= 500"
            @click="addCase"
          >
            添加测试点
          </button>
          <label class="file-picker"
            >导入 .in/.out/.ans 文件<input
              type="file"
              multiple
              accept=".in,.out,.ans"
              @change="handleFilesChange"
          /></label>
          <label class="file-picker"
            >导入文件夹<input
              type="file"
              multiple
              webkitdirectory
              @change="handleFilesChange"
          /></label>
          <span v-if="importing">正在读取文件…</span
          ><span v-if="appendImported">已追加配对测试点。</span>
        </div>
        <nav v-if="!advanced" class="directory-tree" aria-label="测试点目录树">
          <strong>目录树</strong
          ><button
            type="button"
            :aria-pressed="selectedDirectory === ''"
            @click="selectDirectory('')"
          >
            全部 ({{ cases.length }})</button
          ><button
            v-for="dir in directories"
            :key="dir"
            type="button"
            :aria-pressed="selectedDirectory === dir"
            @click="selectDirectory(dir)"
          >
            📁 {{ dir }} ({{
              cases.filter(
                (c) =>
                  (!c.path
                    ? '(无目录)'
                    : c.path.includes('/')
                      ? c.path.slice(0, c.path.lastIndexOf('/'))
                      : '(根目录)') === dir,
              ).length
            }})
          </button>
        </nav>
        <div v-if="!advanced" class="case-list">
          <p v-if="filteredCases.length > 50">
            显示 {{ casePage * 50 + 1 }}–{{
              Math.min((casePage + 1) * 50, filteredCases.length)
            }}
            / {{ filteredCases.length }} 项
            <button
              type="button"
              class="secondary"
              :disabled="casePage === 0"
              @click="casePage--"
            >
              上一页
            </button>
            <button
              type="button"
              class="secondary"
              :disabled="(casePage + 1) * 50 >= filteredCases.length"
              @click="casePage++"
            >
              下一页
            </button>
          </p>
          <article
            v-for="{ item, index } in pageCases"
            :key="index"
            class="case-card"
          >
            <div class="case-head">
              <strong>测试点 {{ index + 1 }}</strong>
              <div>
                <button
                  type="button"
                  class="secondary"
                  :disabled="index === 0"
                  @click="move(index, -1)"
                >
                  上移
                </button>
                <button
                  type="button"
                  class="secondary"
                  :disabled="index === cases.length - 1"
                  @click="move(index, 1)"
                >
                  下移
                </button>
                <button
                  type="button"
                  class="secondary"
                  @click="removeCase(index)"
                >
                  删除
                </button>
              </div>
            </div>
            <label
              >相对路径（可选）<input
                :value="pathDrafts[index] ?? item.path ?? ''"
                placeholder="subdir/case1.in"
                @input="updatePathDraft(index, $event)"
                @change="commitPath(index)"
              /><small
                v-if="
                  (pathDrafts[index] ?? item.path) &&
                  pathError(pathDrafts[index] ?? item.path ?? '')
                "
                class="error-message"
                >{{ pathError(pathDrafts[index] ?? item.path ?? '') }}</small
              ></label
            >
            <div class="case-fields">
              <label
                >输入<textarea
                  v-model="item.input"
                  rows="5"
                  maxlength="50000"
                /></label
              ><label
                >输出<textarea
                  v-model="item.output"
                  rows="5"
                  maxlength="50000"
                />
              </label>
            </div>
            <small
              >输入 {{ item.input.length.toLocaleString() }} / 50,000 · 输出
              {{ item.output.length.toLocaleString() }} / 50,000</small
            >
          </article>
          <p v-if="!cases.length">尚无测试点。可手工添加或导入本地文件。</p>
        </div>
        <label v-else
          >隐藏测试数据 JSON<textarea
            v-model="casesText"
            class="json"
            rows="14"
          /><small
            >字段格式：{ "input": "…", "output": "…", "path": "目录/名称.in"
            }；path 可省略。</small
          ></label
        >
        <p v-if="advancedError" class="error-message" role="alert">
          {{ advancedError }}
        </p>
        <p v-if="casesError" class="error-message" role="alert">
          {{ casesError }}
        </p>
        <p v-if="sizeError" class="error-message" role="alert">
          {{ sizeError }}
        </p>
        <section v-if="importPairs.length" class="import-preview">
          <h3>导入预览（同目录配对；.out 优先于 .ans）</h3>
          <p>
            可追加
            {{ importPairs.filter((p) => p.status === 'paired').length }}
            项；未配对或路径冲突
            {{ importPairs.filter((p) => p.status !== 'paired').length }}
            项会跳过。
          </p>
          <ul>
            <li v-for="pair in importPairs" :key="pair.path">
              <code>{{ pair.path || '(无输入文件)' }}</code> —
              {{
                pair.status === 'paired'
                  ? '已配对'
                  : pair.status === 'duplicate'
                    ? '重名或路径无效，跳过'
                    : '未配对，跳过'
              }}<small>
                · {{ relativeName(pair.inputFile) || '缺少输入' }} →
                {{ relativeName(pair.outputFile) || '缺少输出' }}</small
              >
            </li>
          </ul>
          <button
            type="button"
            class="primary"
            :disabled="
              !importPairs.some((p) => p.status === 'paired') ||
              cases.length +
                importPairs.filter((p) => p.status === 'paired').length >
                500
            "
            @click="confirmImport"
          >
            确认并追加</button
          ><button type="button" class="secondary" @click="importPairs = []">
            取消
          </button>
        </section>
        <p v-if="importInfo">{{ importInfo }}</p>
        <p v-if="importError" class="error-message" role="alert">
          {{ importError }}
        </p>
      </section>
      <div class="actions wide">
        <button
          v-if="!isNew"
          type="button"
          class="secondary danger"
          :disabled="saving"
          @click="deleteProblem"
        >
          删除题目
        </button>
        <div class="save-feedback" aria-live="polite">
          <span v-if="saveError" class="error-message" role="alert">{{
            saveError
          }}</span><span>{{ message }}</span>
        </div>
        <button
          class="primary"
          :disabled="
            saving ||
            Boolean(casesError) ||
            Boolean(sizeError) ||
            Boolean(advancedError)
          "
        >
          {{
            saving
              ? isNew
                ? '创建中…'
                : '保存中…'
              : isNew
                ? '创建题目'
                : '保存修改'
          }}
        </button>
      </div>
    </form>
  </section>
</template>
<style scoped>
.problem-edit {
  max-width: 900px;
  margin: auto;
  padding: 24px;
}
.breadcrumbs {
  margin-bottom: 20px;
  color: var(--muted);
}
.breadcrumbs a {
  color: var(--primary);
}
.edit-form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.edit-form > label {
  display: grid;
  gap: 6px;
  font-weight: 600;
}
.edit-form input,
.edit-form textarea,
.edit-form select {
  box-sizing: border-box;
  width: 100%;
  font: inherit;
  padding: 9px 11px;
  border: 1px solid var(--border, #ccc);
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text);
}
.edit-form textarea {
  resize: vertical;
}
.edit-form > .wide {
  grid-column: 1/-1;
}
.edit-form small,
.notice {
  color: var(--muted);
  font-weight: 400;
}
.notice {
  padding: 12px;
  background: var(--surface-muted);
  border-radius: 8px;
}
.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.save-feedback {
  display: grid;
  gap: 6px;
}
.cases-workspace {
  border: 1px solid var(--border, #ccd3df);
  border-radius: 10px;
  padding: 1rem;
  min-width: 0;
}
.cases-workspace header,
.case-head,
.case-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.cases-workspace h2 {
  margin: 0;
}
.cases-workspace header p {
  margin: 0.3rem 0;
  color: var(--muted);
}
.case-tools {
  justify-content: flex-start;
  margin: 1rem 0;
}
.file-picker {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border, #9aa5b5);
  border-radius: 6px;
  padding: 0.45rem 0.7rem;
  cursor: pointer;
  color: var(--text);
}
.file-picker input {
  position: absolute;
  inset: 0;
  opacity: 0;
  width: 100%;
  cursor: pointer;
}
.case-list {
  display: grid;
  gap: 0.75rem;
}
.case-card {
  border: 1px solid var(--border, #d5dae2);
  border-radius: 8px;
  padding: 0.8rem;
  min-width: 0;
}
.case-card label,
.case-fields label {
  display: grid;
  gap: 0.35rem;
  margin: 0.65rem 0;
}
.case-card input,
.case-card textarea {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
}
.case-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.import-preview {
  margin-top: 1rem;
  padding: 0.75rem;
  background: var(--surface-muted);
  color: var(--text);
  border-radius: 8px;
}
.import-preview ul {
  max-height: 14rem;
  overflow: auto;
  padding-left: 1.5rem;
}
.import-preview li {
  overflow-wrap: anywhere;
  margin: 0.3rem 0;
}
.import-preview li small {
  display: block;
}
.directory-tree {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin: 0.8rem 0;
  padding: 0.65rem;
  background: var(--surface-muted);
  border-radius: 8px;
}
.directory-tree button {
  border: 0;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
.directory-tree button[aria-pressed='true'] {
  color: var(--primary);
  font-weight: 700;
}
.error-message {
  color: #b42318;
}
@media (max-width: 640px) {
  .edit-form {
    grid-template-columns: 1fr;
  }
  .edit-form > .wide {
    grid-column: auto;
  }
  .actions {
    align-items: flex-start;
    flex-direction: column;
  }
  .case-fields {
    grid-template-columns: 1fr;
  }
  .case-head {
    align-items: flex-start;
  }
  .case-head > div {
    display: flex;
    flex-wrap: wrap;
  }
  .cases-workspace {
    padding: 0.65rem;
  }
}
</style>
