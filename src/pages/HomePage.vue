<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { loadSession, signInUrl, viewer } from '../sites/session'

type Problem = {
  id: string
  slug: string
  title: string
  kind?: string
  tags?: string[]
  limits?: { timeMs?: number; memoryMb?: number }
  updatedAt?: string
}
type Discussion = {
  id: string
  title: string
  author?: string
  createdAt?: string
  replyCount?: number
}
type Submission = {
  id: string
  problemTitle?: string
  problem?: string
  verdict?: string
  status?: string
  createdAt?: string
  language?: string
}
type Health = {
  native?: { online?: boolean; queued?: number; running?: number }
}
const query = ref('')
const submittedQuery = ref('')
const problems = ref<Problem[]>([])
const discussions = ref<Discussion[]>([])
const submissions = ref<Submission[]>([])
const health = ref<Health | null>(null)
const loading = ref(true)
const errors = ref<string[]>([])
const searching = ref(false)

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
  const data = await response.json()
  if (!response.ok)
    throw new Error(data?.error?.message || `请求失败 (${response.status})`)
  return data as T
}
async function loadProblems() {
  searching.value = true
  try {
    const params = new URLSearchParams({
      offset: '0',
      limit: '8',
      sort: 'recent',
    })
    if (submittedQuery.value) params.set('q', submittedQuery.value)
    const data = await getJson<{ problems?: Problem[] }>(
      `/api/problems?${params}`,
    )
    problems.value = data.problems || []
  } catch (error) {
    errors.value = [
      ...errors.value,
      error instanceof Error ? error.message : '题目暂时无法加载。',
    ]
  } finally {
    searching.value = false
  }
}
async function search() {
  submittedQuery.value = query.value.trim()
  errors.value = []
  await loadProblems()
}
function timeLabel(value?: string) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
      }).format(date)
}
function kindLabel(problem: Problem) {
  return problem.kind === 'output-only' ? '输出题' : '编程题'
}
function distinctTag(problem: Problem) {
  return (problem.tags || []).find((tag) => tag !== kindLabel(problem))
}
function verdictLabel(item: Submission) {
  const raw = item.verdict || item.status || '评测中'
  const labels: Record<string, string> = {
    accepted: '通过',
    AC: '通过',
    wrong_answer: '答案错误',
    WA: '答案错误',
    time_limit_exceeded: '超时',
    TLE: '超时',
    memory_limit_exceeded: '超内存',
    MLE: '超内存',
    running: '评测中',
    pending: '等待中',
    queued: '等待中',
    compile_error: '编译错误',
    CE: '编译错误',
    finished: '评测完成',
    failed: '评测失败',
    JE: '评测异常',
  }
  return labels[raw] || raw
}
function verdictClass(item: Submission) {
  const result = verdictLabel(item).toLowerCase()
  return /accepted|通过|ac/.test(result)
    ? 'accepted'
    : /wrong|错误|wa|fail/.test(result)
      ? 'failed'
      : 'pending'
}
onMounted(async () => {
  await loadSession()
  loading.value = true
  errors.value = []
  const results = await Promise.allSettled([
    getJson<{ posts?: Discussion[] }>('/api/discussions?offset=0&limit=5'),
    getJson<{ submissions?: Submission[] }>(
      '/api/submissions?offset=0&limit=4',
    ),
    getJson<Health>('/api/health'),
    loadProblems(),
  ])
  if (results[0].status === 'fulfilled')
    discussions.value = results[0].value.posts || []
  else errors.value.push('讨论动态暂时无法加载。')
  if (results[1].status === 'fulfilled')
    submissions.value = results[1].value.submissions || []
  else errors.value.push('评测记录暂时无法加载。')
  if (results[2].status === 'fulfilled') health.value = results[2].value
  else errors.value.push('评测节点状态暂时无法加载。')
  loading.value = false
})
</script>

<template>
  <div class="home-page">
    <section class="batch-banner" aria-labelledby="batch-title">
      <div class="banner-copy">
        <h1 id="batch-title">批量测试</h1>
        <p>从题库组题，为每道题设置文件名，批量评测选手代码。</p>
        <RouterLink class="banner-cta" to="/batches/new"
          >新建批量测试</RouterLink
        >
      </div>
      <svg
        class="code-art"
        viewBox="0 0 430 230"
        fill="none"
        role="img"
        aria-label="层叠的代码文件插画"
      >
        <defs>
          <pattern
            id="dots"
            width="14"
            height="14"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1.5" cy="1.5" r="1.5" fill="#BFDBFE" />
          </pattern>
          <linearGradient
            id="file"
            x1="82"
            y1="26"
            x2="298"
            y2="191"
            gradientUnits="userSpaceOnUse"
          >
            <stop stop-color="#fff" />
            <stop offset="1" stop-color="#EAF3FF" />
          </linearGradient>
          <filter
            id="shadow"
            x="34"
            y="7"
            width="351"
            height="220"
            color-interpolation-filters="sRGB"
            filterUnits="userSpaceOnUse"
          >
            <feDropShadow
              dx="0"
              dy="12"
              stdDeviation="12"
              flood-color="#0B2458"
              flood-opacity=".2"
            />
          </filter>
        </defs>
        <path d="M235 16h165v184H235z" fill="url(#dots)" opacity=".55" />
        <path
          d="m54 146 22 13-22 13m42-26-22 13 22 13"
          stroke="#8CC3FF"
          stroke-width="4"
          stroke-linecap="round"
          stroke-linejoin="round"
          opacity=".7"
        />
        <g filter="url(#shadow)" transform="rotate(-8 190 115)">
          <rect x="78" y="39" width="205" height="145" rx="13" fill="#BBD8FF" />
          <rect
            x="64"
            y="29"
            width="205"
            height="145"
            rx="13"
            fill="#F4F8FF"
            stroke="#C6DCFA"
          />
          <path
            d="M64 42a13 13 0 0 1 13-13h179a13 13 0 0 1 13 13v16H64V42Z"
            fill="#E5EFFF"
          />
          <circle cx="80" cy="43" r="3" fill="#9DBCE9" />
          <circle cx="91" cy="43" r="3" fill="#9DBCE9" />
          <circle cx="102" cy="43" r="3" fill="#9DBCE9" />
          <path
            d="m91 83-9 8 9 8m18-16 9 8-9 8m-1-20-7 24"
            stroke="#3478D4"
            stroke-width="2.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path
            d="M133 82h39m-39 13h72m-72 13h48m-79 24h26m-26 12h58"
            stroke="#9BB7DF"
            stroke-width="3"
            stroke-linecap="round"
          />
          <rect x="210" y="119" width="42" height="28" rx="6" fill="#D7E9FF" />
          <path
            d="m222 128-5 5 5 5m18-10 5 5-5 5"
            stroke="#3478D4"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </g>
        <path
          d="M331 59v20m-10-10h20M350 153v15m-7.5-7.5h15"
          stroke="#BFDBFE"
          stroke-width="2"
          stroke-linecap="round"
        />
        <circle cx="327" cy="136" r="3" fill="#BFDBFE" />
      </svg>
    </section>

    <div class="dashboard-grid">
      <section class="surface problems-panel">
        <div class="panel-heading">
          <h2>最近更新的题目</h2>
          <RouterLink class="text-link" to="/problems">查看全部</RouterLink>
        </div>
        <form class="search-row" role="search" @submit.prevent="search">
          <label class="search-box"
            ><svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8" />
              <path d="m16 16 5 5" /></svg
            ><input
              v-model="query"
              type="search"
              placeholder="搜索题目名称、编号或标签"
              aria-label="搜索题目名称、编号或标签"
          /></label>
          <button class="search-button" :disabled="searching">搜索</button>
        </form>
        <div class="table-scroll">
          <table class="problem-table">
            <thead>
              <tr>
                <th scope="col">题目</th>
                <th scope="col">类型 / 标签</th>
                <th scope="col">时限 / 内存</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="problem in problems" :key="problem.id">
                <th scope="row">
                  <RouterLink
                    class="problem-name"
                    :to="`/problems/${encodeURIComponent(problem.slug)}`"
                    >{{ problem.title }}</RouterLink><span
                    class="problem-code"
                    >{{ problem.slug }}</span
                  >
                </th>
                <td>
                  <span class="tag type-tag">{{ kindLabel(problem) }}</span>
                  <span v-if="distinctTag(problem)" class="tag">{{ distinctTag(problem) }}</span>
                </td>
                <td class="limits">
                  {{ problem.limits?.timeMs ?? '—' }} ms ·
                  {{ problem.limits?.memoryMb ?? '—' }} MB
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="loading && !problems.length" class="empty-state">
          正在加载题目…
        </div>
        <div v-else-if="!problems.length" class="empty-state">
          <strong>{{
            submittedQuery ? '没有找到匹配题目' : '题库暂时为空'
          }}</strong><span>{{
            submittedQuery
              ? '试试更短的题名或标签。'
              : '题目发布后会显示在这里。'
          }}</span
          ><RouterLink v-if="viewer" to="/problems/new">新建题目</RouterLink>
        </div>
      </section>

      <aside class="right-column">
        <section class="surface discussion-panel">
          <div class="panel-heading">
            <h2>最新讨论</h2>
            <RouterLink class="text-link" to="/discussions"
              >全部讨论</RouterLink
            >
          </div>
          <ul v-if="discussions.length" class="discussion-list">
            <li v-for="discussion in discussions" :key="discussion.id">
              <RouterLink
                :to="`/discussions/${encodeURIComponent(discussion.id)}`"
                ><strong>{{ discussion.title }}</strong
                ><span
                  >{{ discussion.author || 'HsOJ 用户' }} ·
                  {{ discussion.replyCount || 0 }} 条回复</span
                ></RouterLink
              >
            </li>
          </ul>
          <div v-else-if="loading" class="small-empty">正在加载讨论…</div>
          <div v-else class="small-empty">暂无讨论动态</div>
          <RouterLink
            v-if="viewer"
            class="discussion-create"
            to="/discussions#composer"
            >发起讨论</RouterLink
          >
          <a
            v-else
            class="discussion-create"
            :href="signInUrl('/discussions#composer')"
            target="_top"
            >发起讨论</a
          >
        </section>
        <section class="surface status-panel">
          <div class="panel-heading">
            <div>
              <h2>最近提交</h2>
              <p
                class="judge-state"
                :class="health?.native?.online ? 'is-online' : 'is-offline'"
              >
                <span
                  class="status-dot"
                  :class="health?.native?.online ? 'accepted' : 'failed'"
                />{{
                  health?.native?.online
                    ? '评测节点在线'
                    : health
                      ? '评测节点离线'
                      : '评测状态未知'
                }}<template v-if="health?.native">
                  · 等待 {{ health.native.queued ?? 0 }} · 运行
                  {{ health.native.running ?? 0 }}</template
                >
              </p>
            </div>
            <RouterLink class="text-link" to="/submissions"
              >全部记录</RouterLink
            >
          </div>
          <ul v-if="submissions.length" class="submission-list">
            <li v-for="item in submissions" :key="item.id">
              <RouterLink :to="`/submissions/${encodeURIComponent(item.id)}`"
                ><span class="status-dot" :class="verdictClass(item)" /><span
                  class="submission-copy"
                  ><strong>{{
                    item.problemTitle || item.problem || '题目提交'
                  }}</strong
                  ><small
                    >{{ item.language || '代码提交' }} ·
                    {{ timeLabel(item.createdAt) }}</small
                  ></span
                ><span class="verdict" :class="verdictClass(item)">{{
                  verdictLabel(item)
                }}</span></RouterLink
              >
            </li>
          </ul>
          <div v-else-if="loading" class="small-empty">正在加载评测记录…</div>
          <div v-else class="small-empty">暂无提交记录</div>
        </section>
      </aside>
    </div>
    <p v-if="errors.length" class="load-note" role="status">
      部分内容暂时无法加载，请稍后重试。
    </p>
  </div>
</template>

<style scoped>
.home-page {
  padding: 26px 0 38px;
}
.batch-banner {
  position: relative;
  min-height: 218px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 30px 48px;
  border-radius: 14px;
  background: linear-gradient(112deg, #2563eb 0%, #1d4ed8 53%, #173c8b 100%);
  color: white;
  box-shadow: 0 9px 25px #1d4ed81b;
}
.banner-copy {
  position: relative;
  z-index: 1;
  max-width: 600px;
}
.banner-label {
  display: inline-block;
  margin-bottom: 10px;
  color: #d9e8ff;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.04em;
}
.banner-copy h1 {
  margin: 0;
  font-size: 27px;
  line-height: 1.35;
  letter-spacing: -0.035em;
}
.banner-copy p {
  margin: 9px 0 18px;
  color: #e3edff;
  font-size: 16px;
  line-height: 1.6;
}
.banner-cta {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  padding: 0 16px;
  border: 1px solid white;
  border-radius: 8px;
  background: white;
  color: #1d4ed8;
  font-size: 14px;
  font-weight: 700;
  box-shadow: 0 2px 4px #11346b24;
}
.banner-cta:hover {
  background: #eff6ff;
}
.code-art {
  position: absolute;
  right: 32px;
  bottom: 0;
  width: min(42%, 430px);
  height: auto;
  max-height: 100%;
}
.dashboard-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) minmax(310px, 0.82fr);
  align-items: start;
  gap: 20px;
  margin-top: 22px;
}
.surface {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 2px 8px #17203308;
}
.problems-panel {
  padding: 20px 22px;
}
.right-column {
  display: grid;
  gap: 18px;
}
.discussion-panel,
.status-panel {
  padding: 19px 20px;
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 16px;
}
.eyebrow {
  display: block;
  margin-bottom: 4px;
  color: var(--primary);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: 0.1em;
}
.panel-heading h2 {
  margin: 0;
  color: var(--text);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.text-link {
  color: var(--primary);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}
.text-link:hover,
.problem-name:hover {
  color: #1d4ed8;
}
.search-row {
  display: flex;
  gap: 9px;
  margin-bottom: 14px;
}
.search-box {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1;
  min-width: 0;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}
.search-box:focus-within {
  border-color: #7aa7ef;
  box-shadow: 0 0 0 3px #2563eb18;
}
.search-box svg {
  width: 17px;
  height: 17px;
  flex: none;
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.7;
  stroke-linecap: round;
}
.search-box input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 14px;
}
.search-box input::placeholder {
  color: var(--muted);
}
.search-button {
  min-width: 74px;
  height: 42px;
  border: 0;
  border-radius: 8px;
  background: #2563eb;
  color: white;
  font-size: 14px;
  font-weight: 650;
  cursor: pointer;
}
.search-button:hover {
  background: #1d4ed8;
}
.search-button:disabled {
  opacity: 0.65;
}
.table-scroll {
  overflow-x: auto;
}
.problem-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
.problem-table th,
.problem-table td {
  padding: 13px 9px;
  border-top: 1px solid var(--border);
  vertical-align: middle;
}
.problem-table thead th {
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.problem-table tbody th {
  min-width: 170px;
  font-weight: 500;
}
.problem-name {
  display: block;
  color: var(--text);
  font-size: 15px;
  font-weight: 650;
  line-height: 1.35;
}
.problem-code {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
}
.tag {
  display: inline-block;
  margin: 2px 4px 2px 0;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--surface-muted);
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}
.limits,
.date-cell {
  color: var(--muted);
  font-size: 13px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.discussion-list,
.submission-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.discussion-list li + li,
.submission-list li + li {
  border-top: 1px solid var(--border);
}
.discussion-list a {
  display: grid;
  gap: 6px;
  padding: 12px 1px;
  color: var(--text);
}
.discussion-list strong,
.submission-copy strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 650;
}
.discussion-list span,
.submission-copy small {
  color: var(--muted);
  font-size: 12px;
}
.discussion-create {
  display: flex;
  justify-content: center;
  margin-top: 14px;
  padding: 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  color: var(--primary);
  font-size: 14px;
  font-weight: 650;
}
.discussion-create:hover {
  background: var(--primary-soft);
}
.submission-list a {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 12px 1px;
  color: var(--text);
}
.status-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: #94a3b8;
}
.status-dot.accepted {
  background: #16a36a;
}
.status-dot.failed {
  background: #dc5454;
}
.status-dot.pending {
  background: #d49625;
}
.submission-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.verdict {
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
  color: #b7791f;
}
.verdict.accepted {
  color: #128256;
}
.verdict.failed {
  color: #c54747;
}
.small-empty {
  padding: 18px 0;
  color: var(--muted);
  font-size: 14px;
  text-align: center;
}
.empty-state {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 34px 14px;
  color: var(--muted);
  font-size: 14px;
  text-align: center;
}
.empty-state strong {
  color: var(--text);
  font-size: 15px;
}
.empty-state a {
  color: var(--primary);
  font-weight: 650;
}
.load-note {
  margin: 16px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.muted {
  color: var(--muted);
}
:global(:root[data-theme='dark']) .batch-banner {
  background: linear-gradient(112deg, #1d4ed8 0%, #1e40af 55%, #172554 100%);
}
:global(:root[data-theme='dark']) .banner-cta {
  color: #1d4ed8;
}
:global(:root[data-theme='dark']) .surface {
  box-shadow: 0 2px 8px #0002;
}
.banner-label,
.eyebrow {
  display: none;
}
.judge-state {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.judge-state .status-dot {
  width: 7px;
  height: 7px;
}
.judge-state.is-online {
  color: #128256;
}
.judge-state.is-offline {
  color: #c54747;
}
@media (max-width: 900px) {
  .dashboard-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .right-column {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .code-art {
    right: 12px;
    width: 39%;
  }
  .banner-copy {
    max-width: 58%;
  }
}
@media (max-width: 620px) {
  .home-page {
    padding: 17px 0 28px;
  }
  .batch-banner {
    min-height: 228px;
    align-items: flex-start;
    padding: 24px 20px;
  }
  .banner-copy {
    max-width: 100%;
  }
  .banner-copy h1 {
    max-width: 340px;
    font-size: 22px;
  }
  .banner-copy p {
    max-width: 340px;
    font-size: 15px;
  }
  .code-art {
    right: -10px;
    bottom: -4px;
    width: 55%;
    opacity: 0.32;
  }
  .banner-cta {
    position: relative;
    z-index: 1;
  }
  .dashboard-grid {
    gap: 14px;
    margin-top: 15px;
  }
  .problems-panel,
  .discussion-panel,
  .status-panel {
    padding: 16px 14px;
  }
  .right-column {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .panel-heading h2 {
    font-size: 18px;
  }
  .problem-table {
    min-width: 630px;
  }
  .search-box input {
    font-size: 13px;
  }
}
</style>
