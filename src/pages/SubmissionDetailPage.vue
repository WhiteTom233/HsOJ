<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { loadSession } from '../sites/session'
import hljs from 'highlight.js/lib/core'
import cpp from 'highlight.js/lib/languages/cpp'
hljs.registerLanguage('cpp', cpp)

type CaseResult = {
  verdict: string
  timeMs?: number
  memoryKb?: number
  score?: number | null
}
type Submission = {
  id: string
  source?: string
  canDownload?: boolean
  problem: string
  problemTitle?: string
  language: string
  standard?: string
  optimization?: string
  status: string
  verdict?: string | null
  score?: number | null
  createdAt?: string
  result?: {
    verdict?: string
    score?: number
    message?: string
    cases?: CaseResult[]
    groups?: { name: string; score: number; maxScore: number; count: number }[]
  }
}
const route = useRoute(),
  id = computed(() => String(route.params.id ?? ''))
const item = ref<Submission | null>(null),
  loading = ref(true),
  error = ref(''),
  restricted = ref(false)
let version = 0,
  timer = 0
const pending = computed(
  () =>
    !!item.value && !['finished', 'done', 'failed'].includes(item.value.status),
)
const visibleSource = computed(() => {
  if (item.value?.language !== 'output-only')
    return item.value?.source || '源代码不可用'
  try {
    const decoded: unknown = JSON.parse(item.value.source || '')
    if (typeof decoded === 'string') return decoded
    if (Array.isArray(decoded) && decoded.every((x) => typeof x === 'string'))
      return decoded.join('\n\n')
  } catch {
    /* Plain text submissions remain readable. */
  }
  return item.value?.source || '答案不可用'
})
const profile = computed(() =>
  item.value?.language === 'output-only'
    ? '仅输出'
    : item.value?.language === 'cpp-native'
      ? `C++ 原生 · ${item.value.standard || 'c++17'} ${item.value.optimization || '-O2'}`
      : item.value?.language || '',
)
const groupedCases = computed(() => {
  const cases = item.value?.result?.cases || []
  const groups = item.value?.result?.groups
  if (
    !groups?.length ||
    groups.some((g) => !Number.isInteger(g.count) || g.count < 1) ||
    groups.reduce((sum, group) => sum + group.count, 0) !== cases.length
  )
    return [
      {
        name: '',
        groupIndex: -1,
        score: 0,
        maxScore: 0,
        rows: cases.map((test, index) => ({ test, index })),
      },
    ]
  let offset = 0
  return groups.map((group, groupIndex) => {
    const rows = cases
      .slice(offset, offset + group.count)
      .map((test, i) => ({ test, index: offset + i }))
    offset += group.count
    return { ...group, groupIndex, rows }
  })
})
const highlightedSource = computed(() =>
  item.value?.language === 'output-only'
    ? ''
    : hljs.highlight(visibleSource.value, { language: 'cpp' }).value,
)
const copied = ref(false)
const copyError = ref(false)
let copyFeedbackTimer = 0
function formatMemory(kb: number) {
  if (kb >= 1024 * 1024) return `${(kb / 1024 / 1024).toFixed(1)} GiB`
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MiB`
  return `${kb} KiB`
}
function setCopyFeedback(success: boolean) {
  copied.value = success
  copyError.value = !success
  window.clearTimeout(copyFeedbackTimer)
  copyFeedbackTimer = window.setTimeout(() => {
    copied.value = false
    copyError.value = false
  }, 2200)
}
async function copySource() {
  const source =
    item.value?.language === 'output-only'
      ? visibleSource.value
      : item.value?.source
  if (
    !item.value ||
    !item.value.canDownload ||
    typeof source !== 'string' ||
    !source
  )
    return
  let textarea: HTMLTextAreaElement | undefined
  try {
    if (navigator.clipboard?.writeText)
      await navigator.clipboard.writeText(source)
    else throw new Error('Clipboard unavailable')
    setCopyFeedback(true)
  } catch {
    try {
      textarea = document.createElement('textarea')
      textarea.value = source
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.append(textarea)
      textarea.select()
      const success = document.execCommand('copy')
      setCopyFeedback(success)
    } catch {
      setCopyFeedback(false)
    }
  } finally {
    textarea?.remove()
  }
}
function label(v: string) {
  return (
    (
      {
        queued: '等待评测',
        running: '评测中',
        pending: '排队中',
        finished: '完成',
        done: '完成',
        AC: '通过',
        WA: '答案错误',
        CE: '编译错误',
        RE: '运行错误',
        TLE: '超时',
        MLE: '内存超限',
        OLE: '输出超限',
        JE: '评测异常',
        accepted: '通过',
        wrong_answer: '答案错误',
        compile_error: '编译错误',
        runtime_error: '运行错误',
        time_limit_exceeded: '超时',
        memory_limit_exceeded: '内存超限',
        system_error: '评测异常',
      } as Record<string, string>
    )[v] ||
    v ||
    '等待中'
  )
}
async function load(keep = false) {
  const run = ++version,
    current = id.value
  if (!keep) {
    item.value = null
    error.value = ''
    restricted.value = false
  }
  if (!keep || !item.value) loading.value = true
  try {
    await loadSession(true)
    const response = await fetch(
      `/api/submissions/${encodeURIComponent(current)}`,
      { credentials: 'same-origin' },
    )
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      const e = new Error(
        body?.error?.message || `请求失败 (${response.status})`,
      )
      Object.assign(e, { status: response.status })
      throw e
    }
    if (run !== version || current !== id.value) return
    item.value = body.submission
    error.value = ''
    restricted.value = false
  } catch (e) {
    if (run !== version) return
    const status = (e as Error & { status?: number }).status
    if ([401, 403, 404].includes(status || 0)) {
      item.value = null
      restricted.value = true
      error.value = ''
    } else if (!(keep && item.value)) {
      item.value = null
      error.value = (e as Error).message
    }
  } finally {
    if (run === version) loading.value = false
  }
}
watch(id, () => {
  copied.value = false
  copyError.value = false
  window.clearTimeout(copyFeedbackTimer)
  void load()
})
onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    if (!document.hidden && pending.value) void load(true)
  }, 5000)
  window.addEventListener('focus', onFocus)
})
function onFocus() {
  if (!document.hidden) void load(true)
}
onUnmounted(() => {
  version++
  clearInterval(timer)
  window.removeEventListener('focus', onFocus)
  window.clearTimeout(copyFeedbackTimer)
})
</script>
<template>
  <section class="submission-detail">
    <RouterLink class="back-link" to="/submissions">返回提交记录</RouterLink>
    <div v-if="loading">正在载入提交…</div>
    <div v-else-if="restricted" class="card status-card">
      这条提交记录不存在或暂不可见。
    </div>
    <div v-else-if="error" class="card status-card" role="alert">
      {{ error }} <button class="secondary" @click="load()">重试</button>
    </div>
    <template v-else-if="item">
      <header class="page-heading">
        <div>
          <h1>
            {{ item.problemTitle || item.problem }} ·
            {{ label(item.verdict || item.status) }}
          </h1>
          <p class="muted">
            {{ profile }} ·
            {{
              item.createdAt
                ? new Date(item.createdAt).toLocaleString('zh-CN')
                : ''
            }}
          </p>
        </div>
        <span v-if="item.score != null" class="pill">{{ item.score }} 分</span>
      </header>
      <p v-if="item.result?.message" class="card">{{ item.result.message }}</p>
      <section class="card">
        <h2>测试点结果</h2>
        <p v-if="!item.result?.cases?.length" class="muted">
          {{ pending ? '评测进行中，结果稍后更新。' : '暂无测试点详情。' }}
        </p>
        <template
          v-for="group in groupedCases"
          :key="group.groupIndex ?? 'all'"
        >
          <h3 v-if="group.name" class="group-heading">
            {{ group.name }}
            <span>{{ group.score }} / {{ group.maxScore }} pts</span>
          </h3>
          <div v-for="row in group.rows" :key="row.index" class="case-row">
            <span class="case-number">#{{ row.index + 1 }}</span>
            <span
              class="case-verdict"
              :data-verdict="row.test.verdict.toLowerCase()"
              >{{ label(row.test.verdict) }}</span
            >
            <span>{{
              row.test.timeMs != null ? `${row.test.timeMs} ms` : '—'
            }}</span>
            <span>{{
              row.test.memoryKb != null ? formatMemory(row.test.memoryKb) : '—'
            }}</span>
          </div>
        </template>
      </section>
      <section class="card">
        <div class="source-heading">
          <h2>{{ item.language === 'output-only' ? '提交答案' : '源代码' }}</h2>
          <button
            v-if="item.canDownload && item.source"
            class="secondary"
            type="button"
            @click="copySource"
          >
            {{ copied ? '已复制' : '复制' }}
          </button>
        </div>
        <p v-if="copyError" class="copy-error" role="status">
          复制失败，请手动选择文本复制。
        </p>
        <div class="markdown-body source-wrap">
          <pre v-if="item.language === 'output-only'" class="source">{{
            visibleSource
          }}</pre>
          <pre
            v-else
            class="source"
          ><code class="hljs language-cpp" v-html="highlightedSource"></code></pre>
        </div>
      </section>
    </template>
  </section>
</template>
<style scoped>
.submission-detail {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.card {
  min-width: 0;
}
.muted {
  color: var(--muted);
}
.case-row {
  display: grid;
  grid-template-columns: 44px minmax(100px, 1fr) 90px 110px;
  gap: 8px;
  align-items: center;
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.case-number {
  font-weight: 600;
  opacity: 0.7;
  font-family: ui-monospace, monospace;
}
.case-verdict {
  justify-self: start;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  background: color-mix(in srgb, var(--muted) 14%, transparent);
}
.case-verdict[data-verdict='accepted'],
.case-verdict[data-verdict='ac'] {
  color: #15803d;
  background: #22c55e22;
}
.case-verdict[data-verdict='wrong_answer'],
.case-verdict[data-verdict='wa'] {
  color: #b91c1c;
  background: #ef444422;
}
.case-verdict[data-verdict='time_limit_exceeded'],
.case-verdict[data-verdict='tle'] {
  color: #b45309;
  background: #f59e0b22;
}
.case-verdict[data-verdict='compile_error'],
.case-verdict[data-verdict='runtime_error'],
.case-verdict[data-verdict='memory_limit_exceeded'],
.case-verdict[data-verdict='output_limit_exceeded'],
.case-verdict[data-verdict='system_error'],
.case-verdict[data-verdict='uke'],
.case-verdict[data-verdict='ce'],
.case-verdict[data-verdict='re'],
.case-verdict[data-verdict='mle'],
.case-verdict[data-verdict='ole'],
.case-verdict[data-verdict='je'] {
  color: #be123c;
  background: #f43f5e22;
}
.group-heading {
  display: flex;
  justify-content: space-between;
  margin: 16px 0 4px;
  font-size: 14px;
}
.group-heading span {
  color: var(--muted);
  font-weight: 500;
}
.copy-error {
  color: var(--danger, #b91c1c);
}
.source-wrap {
  min-width: 0;
  overflow-x: auto;
}
.source-wrap pre.source,
.source-wrap pre.source > code {
  tab-size: 4;
}
.source-wrap pre.source {
  min-width: 0;
  max-width: 100%;
  overflow: auto;
  white-space: pre;
  overflow-wrap: normal;
  padding: 0;
}
[data-theme='dark'] .case-verdict[data-verdict='accepted'],
[data-theme='dark'] .case-verdict[data-verdict='ac'] {
  color: #86efac;
}
[data-theme='dark'] .case-verdict[data-verdict='wrong_answer'],
[data-theme='dark'] .case-verdict[data-verdict='wa'] {
  color: #fca5a5;
}
[data-theme='dark'] .case-verdict[data-verdict='time_limit_exceeded'],
[data-theme='dark'] .case-verdict[data-verdict='tle'] {
  color: #fcd34d;
}
[data-theme='dark'] .case-verdict[data-verdict='compile_error'],
[data-theme='dark'] .case-verdict[data-verdict='runtime_error'],
[data-theme='dark']
  .case-verdict[data-verdict='memory_limit_exceeded'],
[data-theme='dark']
  .case-verdict[data-verdict='output_limit_exceeded'],
[data-theme='dark'] .case-verdict[data-verdict='system_error'],
[data-theme='dark'] .case-verdict[data-verdict='uke'] {
  color: #fda4af;
}
.case-row > span:nth-child(n + 3) {
  text-align: right;
  font-size: 13px;
  opacity: 0.82;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 700px) {
  .case-row {
    grid-template-columns: 32px minmax(0, 1fr) auto auto;
  }
  .case-number {
    grid-row: 1 / 3;
  }
  .case-verdict {
    grid-column: 2;
  }
  .case-row > span:nth-child(n + 3) {
    font-size: 12px;
  }
}
.source-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.source-heading h2 {
  margin: 0;
}
.source {
  max-height: 70vh;
  overflow: auto;
  padding: 12px;
  background: var(--surface-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font:
    13px/1.5 ui-monospace,
    SFMono-Regular,
    monospace;
}
</style>
