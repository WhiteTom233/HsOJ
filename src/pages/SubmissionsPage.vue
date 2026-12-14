<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { loadSession, viewer } from '../sites/session'

type Submission = {
  id: string
  problem: string
  problemTitle?: string
  language: string
  standard?: string
  optimization?: string
  status: string
  verdict?: string | null
  score?: number
  createdAt?: string
}
const rows = ref<Submission[]>([]),
  nextOffset = ref<number | null>(0),
  offset = ref(0),
  prior = ref<number[]>([])
const loading = ref(false),
  error = ref(''),
  draftId = ref(''),
  appliedId = ref(''),
  ownOnly = ref(false)
const health = ref<{
  native?: { online: boolean; queued: number; running: number }
} | null>(null)
let request = 0,
  timer = 0
async function api(path: string) {
  const r = await fetch('/api' + path, { credentials: 'same-origin' })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
  return b
}
async function refresh() {
  const id = ++request
  loading.value = true
  error.value = ''
  try {
    const [result, status] = await Promise.all([
      api(
        `/submissions?offset=${offset.value}&limit=50${appliedId.value ? `&id=${encodeURIComponent(appliedId.value)}` : ''}${ownOnly.value && viewer.value ? `&authorId=${encodeURIComponent(viewer.value.userId)}` : ''}`,
      ),
      api('/health').catch(() => null),
    ])
    if (id !== request) return
    rows.value = result.submissions || []
    nextOffset.value = result.nextOffset ?? null
    health.value = status
  } catch (e) {
    if (id === request) {
      rows.value = []
      nextOffset.value = null
      error.value = (e as Error).message
    }
  } finally {
    if (id === request) loading.value = false
  }
}
async function filter() {
  if (ownOnly.value && !viewer.value) {
    await loadSession()
    if (!viewer.value) {
      ownOnly.value = false
      error.value = '登录后才能筛选自己的提交。'
      return
    }
  }
  appliedId.value = draftId.value.trim()
  offset.value = 0
  prior.value = []
  void refresh()
}
function clear() {
  draftId.value = ''
  appliedId.value = ''
  ownOnly.value = false
  offset.value = 0
  prior.value = []
  void refresh()
}
function next() {
  if (loading.value || nextOffset.value === null) return
  prior.value.push(offset.value)
  offset.value = nextOffset.value
  void refresh()
}
function previous() {
  if (loading.value || !prior.value.length) return
  offset.value = prior.value.pop()!
  void refresh()
}
function verdict(s: Submission) {
  const v = s.verdict || s.status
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
function profile(s: Submission) {
  return s.language === 'output-only'
    ? '仅输出'
    : s.language === 'cpp-native'
      ? `C++ 原生 · ${s.standard || 'c++17'} ${s.optimization || '-O2'}`
      : s.language
}
onMounted(async () => {
  await loadSession()
  void refresh()
  timer = window.setInterval(() => {
    if (!document.hidden) void refresh()
  }, 15000)
})
onUnmounted(() => {
  request++
  clearInterval(timer)
})
</script>
<template>
  <section class="submissions-page">
    <header class="page-heading">
      <div>
        <h1>提交记录</h1>
        <p class="muted">查看练习提交的代码与评测结果。</p>
      </div>
      <button class="secondary" :disabled="loading" @click="refresh">
        刷新
      </button>
    </header>
    <div class="card availability">
      {{
        health?.native
          ? health.native.online
            ? '原生评测机在线'
            : '评测机暂时离线'
          : '评测机状态暂不可用'
      }}<span v-if="health?.native">
        · {{ health.native.queued }} 项排队 ·
        {{ health.native.running }} 项评测中</span
      >
    </div>
    <form class="card filters" @submit.prevent="filter">
      <label
        >提交 ID<input
          v-model="draftId"
          type="search"
          placeholder="精确匹配提交 ID" /></label
      ><label class="own-filter"
        ><input v-model="ownOnly" type="checkbox" />只看我的提交</label
      ><button class="secondary">筛选</button
      ><button class="secondary" type="button" @click="clear">清除</button>
    </form>
    <p v-if="error" class="card status-card" role="alert">
      {{ error }} <button class="secondary" @click="refresh">重试</button>
    </p>
    <div v-else-if="loading && !rows.length">正在载入…</div>
    <div v-else-if="!rows.length" class="card empty">暂无提交记录</div>
    <div v-else class="submission-list">
      <article v-for="s in rows" :key="s.id" class="card submission-row">
        <small
          >提交 ID：<code>{{ s.id }}</code></small
        ><RouterLink :to="`/submissions/${encodeURIComponent(s.id)}`"
          ><strong>{{ s.problemTitle || s.problem }}</strong> · {{ verdict(s)
          }}<small class="muted"
            >{{ profile(s) }} ·
            {{
              s.createdAt ? new Date(s.createdAt).toLocaleString('zh-CN') : ''
            }}</small
          ></RouterLink
        >
      </article>
    </div>
    <nav v-if="rows.length" class="pagination">
      <button
        v-if="prior.length"
        class="secondary"
        :disabled="loading"
        @click="previous"
      >
        上一页</button
      ><button
        v-if="nextOffset !== null"
        class="secondary"
        :disabled="loading"
        @click="next"
      >
        下一页
      </button>
    </nav>
  </section>
</template>
<style scoped>
.submissions-page,
.submission-list {
  display: grid;
  gap: 12px;
}
.submission-row > a {
  display: block;
  margin-top: 6px;
}
.submission-row small {
  display: block;
  margin-top: 5px;
  overflow-wrap: anywhere;
}
.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.filters label:first-child {
  display: grid;
  gap: 5px;
}
.filters input[type='search'] {
  min-width: min(280px, 70vw);
}
.own-filter {
  display: flex;
  align-items: center;
  gap: 6px;
}
.availability,
.muted {
  color: var(--muted);
}
.empty {
  text-align: center;
}
.pagination {
  display: flex;
  gap: 8px;
}
@media (max-width: 550px) {
  .filters {
    align-items: stretch;
  }
  .filters label:first-child {
    flex: 1 1 100%;
  }
}
</style>
