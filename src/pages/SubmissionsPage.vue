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
    const result = await api(
      `/submissions?offset=${offset.value}&limit=50${appliedId.value ? `&id=${encodeURIComponent(appliedId.value)}` : ''}${ownOnly.value && viewer.value ? `&authorId=${encodeURIComponent(viewer.value.userId)}` : ''}`,
    )
    if (id !== request) return
    rows.value = result.submissions || []
    nextOffset.value = result.nextOffset ?? null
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
function verdictClass(s: Submission) {
  const v = (s.verdict || s.status).toLowerCase()
  if (['ac', 'accepted', '通过'].includes(v)) return 'accepted'
  if (
    ['queued', 'running', 'pending', '等待评测', '评测中', '排队中'].includes(v)
  )
    return 'pending'
  return 'failed'
}
function scoreLabel(s: Submission) {
  if (['queued', 'running', 'pending'].includes(s.status.toLowerCase()))
    return '—'
  return typeof s.score === 'number' ? `${s.score} 分` : '—'
}
function profile(s: Submission) {
  return s.language === 'output-only'
    ? '仅输出'
    : s.language === 'cpp-native'
      ? `${(s.standard || 'c++17').replace('c++', 'C++')} ${s.optimization || '-O2'}`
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
    <h1 class="sr-only">提交记录</h1>
    <div class="card submission-card">
      <form class="toolbar" @submit.prevent="filter">
        <label class="id-filter"
          ><span class="sr-only">提交 ID</span
          ><input
            v-model="draftId"
            type="search"
            aria-label="按提交 ID 筛选"
            placeholder="输入提交 ID"
        /></label>
        <label class="own-filter"
          ><input v-model="ownOnly" type="checkbox" />只看我的提交</label
        >
        <button class="secondary">筛选</button
        ><button class="secondary" type="button" @click="clear">清除</button
        ><button
          class="secondary refresh"
          type="button"
          :disabled="loading"
          @click="refresh"
        >
          刷新
        </button>
      </form>
      <p v-if="error" class="state error-message" role="alert">
        {{ error }} <button class="secondary" @click="refresh">重试</button>
      </p>
      <p v-else-if="loading && !rows.length" class="state" role="status">
        正在载入…
      </p>
      <p v-else-if="!rows.length" class="state" role="status">暂无提交记录</p>
      <div v-else class="table-scroll">
        <table>
          <tbody>
            <tr v-for="s in rows" :key="s.id">
              <td class="id-cell">
                <span class="sr-only">提交 ID</span
                ><code :title="s.id">{{ s.id }}</code>
              </td>
              <td class="title-cell">
                <span class="sr-only">题目</span
                ><RouterLink
                  :title="s.problemTitle || s.problem"
                  :to="`/submissions/${encodeURIComponent(s.id)}`"
                  >{{ s.problemTitle || s.problem }}</RouterLink
                >
              </td>
              <td>
                <span class="sr-only">结果</span
                ><span class="verdict" :class="verdictClass(s)">{{
                  verdict(s)
                }}</span>
              </td>
              <td class="score">
                <span class="sr-only">分数</span>{{ scoreLabel(s) }}
              </td>
              <td><span class="sr-only">配置</span>{{ profile(s) }}</td>
              <td class="time-cell">
                <span class="sr-only">时间</span
                >{{
                  s.createdAt
                    ? new Date(s.createdAt).toLocaleString('zh-CN')
                    : '—'
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <nav
        v-if="prior.length || (rows.length && nextOffset !== null)"
        class="pagination"
        aria-label="提交记录分页"
      >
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
    </div>
  </section>
</template>
<style scoped>
.submissions-page {
  min-width: 0;
}
.submission-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  min-width: 0;
  padding: 14px;
}
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.id-filter {
  display: block;
  font-size: 14px;
  color: var(--muted);
}
.id-filter input {
  width: clamp(200px, 30vw, 322px);
  height: 32px;
}
.own-filter {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  font-size: 14px;
  white-space: nowrap;
}
.refresh {
  margin-left: auto;
}
.state {
  margin: 0;
  padding: 12px 4px;
}
.table-scroll {
  min-width: 0;
  width: 100%;
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 14px;
}
td {
  padding: 9px 8px;
  white-space: nowrap;
  border-bottom: 1px solid var(--border);
  line-height: 1.35;
  vertical-align: middle;
}
tr:hover {
  background: var(--surface-muted);
}
tr:focus-within {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}
.id-cell code {
  display: block;
  width: 36ch;
  max-width: none;
  white-space: nowrap;
  user-select: text;
  font:
    12px ui-monospace,
    monospace;
}
.title-cell {
  min-width: 120px;
  max-width: 240px;
}
.title-cell a {
  color: var(--text);
  font-weight: 600;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.verdict {
  font-weight: 600;
}
.verdict.accepted {
  color: #087443;
}
.verdict.pending {
  color: #8a5a00;
}
.verdict.failed {
  color: #b42318;
}
[data-theme='dark'] .verdict.accepted {
  color: #86efac;
}
[data-theme='dark'] .verdict.pending {
  color: #fcd34d;
}
[data-theme='dark'] .verdict.failed {
  color: #fca5a5;
}
.time-cell {
  white-space: nowrap;
  color: var(--muted);
}
.pagination {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 10px;
}
@media (max-width: 950px) and (min-width: 581px) {
  .id-cell code {
    width: 14ch;
    max-width: 14ch;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
@media (max-width: 780px) {
  .refresh {
    margin-left: 0;
  }
}
@media (max-width: 580px) {
  .submission-card {
    padding: 10px;
  }
  .toolbar {
    align-items: center;
  }
  .id-filter {
    flex: 1 1 100%;
  }
  .id-filter input {
    width: 100%;
    box-sizing: border-box;
  }
  .table-scroll {
    overflow: visible;
  }
  table,
  tbody,
  tr,
  td {
    display: block;
    width: 100%;
    box-sizing: border-box;
  }
  tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: 'title verdict' 'id score' 'profile time';
    gap: 2px 8px;
    padding: 8px 0;
    border-bottom: 0;
  }
  tr + tr {
    border-top: 1px solid var(--border);
  }
  td:nth-child(4) {
    text-align: right;
  }
  .title-cell,
  td:nth-child(3) {
    font-size: 14px;
  }
  .id-cell code {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  td {
    border: 0;
    padding: 2px;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: normal;
    font-size: 12px;
  }
  td:nth-child(1) {
    grid-area: id;
  }
  td:nth-child(2) {
    grid-area: title;
  }
  td:nth-child(3) {
    grid-area: verdict;
    text-align: right;
  }
  td:nth-child(4) {
    grid-area: score;
  }
  td:nth-child(5) {
    grid-area: profile;
  }
  td:nth-child(6) {
    grid-area: time;
    text-align: right;
  }
  .title-cell {
    min-width: 0;
    max-width: none;
  }
  .title-cell a {
    min-width: 0;
  }
  .id-cell code {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .time-cell {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
