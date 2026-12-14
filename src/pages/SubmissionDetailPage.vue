<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { loadSession } from '../sites/session'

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
watch(id, () => void load())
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
        <details
          v-for="(test, i) in item.result?.cases || []"
          :key="i"
          class="case"
        >
          <summary>
            测试点 {{ i + 1 }}：{{ label(test.verdict)
            }}<span v-if="test.timeMs != null"> · {{ test.timeMs }} ms</span
            ><span v-if="test.memoryKb != null"> · {{ test.memoryKb }} KB</span>
          </summary>
          <p v-if="test.score != null">{{ test.score }} 分</p>
        </details>
      </section>
      <section class="card">
        <div class="source-heading">
          <h2>{{ item.language === 'output-only' ? '提交答案' : '源代码' }}</h2>
          <a
            v-if="item.canDownload"
            :href="`/api/submissions/${encodeURIComponent(item.id)}/source`"
            :download="
              item.language === 'output-only'
                ? 'submission-answer.txt'
                : 'submission-source.cpp'
            "
            >下载{{ item.language === 'output-only' ? '答案' : '源码' }}</a
          >
        </div>
        <pre class="source">{{ visibleSource }}</pre>
      </section>
    </template>
  </section>
</template>
<style scoped>
.submission-detail {
  display: grid;
  gap: 12px;
}
.muted {
  color: var(--muted);
}
.case {
  padding: 10px 0;
  border-top: 1px solid var(--border);
}
.case p {
  margin: 6px 0 0;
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
