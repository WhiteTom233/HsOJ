<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { loadSession, viewer } from '../sites/session'
const route = useRoute()
const router = useRouter()
type Problem = {
  id: string
  kind: string
  slug: string
  title: string
  statement: string
  tags: string[]
  limits: { timeMs: number; memoryMb: number }
  sampleCases: { input: string; output: string }[]
  languages: string[]
  hidden?: boolean
}
const problems = ref<Problem[]>([]),
  nextOffset = ref<number | null>(0),
  loading = ref(false),
  error = ref(''),
  query = ref(typeof route.query.q === 'string' ? route.query.q : '')
let activeLoad = 0
async function load(append = false) {
  const loadId = ++activeLoad
  loading.value = true
  error.value = ''
  try {
    const offset = append ? nextOffset.value : 0
    if (offset === null) {
      loading.value = false
      return
    }
    const r = await fetch(
      `/api/problems?offset=${offset}&limit=50&q=${encodeURIComponent(query.value.trim())}`,
      {
        credentials: 'same-origin',
      },
    )
    const body = await r.json()
    if (!r.ok) throw Error(body?.error?.message || `请求失败 (${r.status})`)
    if (loadId !== activeLoad) return
    problems.value = append
      ? [...problems.value, ...(body.problems || [])]
      : body.problems || []
    nextOffset.value = body.nextOffset
  } catch (e) {
    if (loadId === activeLoad) error.value = (e as Error).message
  } finally {
    if (loadId === activeLoad) loading.value = false
  }
}
function search() {
  const q = query.value.trim()
  const nextQuery = { ...route.query }
  if (q) nextQuery.q = q
  else delete nextQuery.q
  const current = typeof route.query.q === 'string' ? route.query.q : ''
  if (q === current) {
    void load(false)
    return
  }
  void router.replace({ path: '/problems', query: nextQuery })
}
onMounted(async () => {
  await loadSession()
  void load()
})
watch(
  () => route.query.q,
  (value) => {
    query.value = typeof value === 'string' ? value : ''
    void load(false)
  },
)
</script>
<template>
  <section class="problems-page">
    <header class="page-heading">
      <div>
        <h1>题目</h1>
        <p class="muted">浏览题目、查看样例并开始提交。</p>
      </div>
      <RouterLink v-if="viewer" class="primary" to="/problems/new"
        >创建题目</RouterLink
      >
    </header>
    <div v-if="error" class="error-message">{{ error }}</div>
    <form class="search-row" @submit.prevent="search">
      <input
        v-model="query"
        type="search"
        placeholder="搜索题目标题、标识或标签"
        aria-label="搜索题目"
      /><button class="primary" type="submit">搜索</button>
    </form>
    <div class="problem-list-table">
      <div class="problem-list-row problem-list-head">
        <span>题目</span><span>类型</span><span>标签</span><span>限制</span
        ><span>内存</span><span></span>
      </div>
      <div v-for="p in problems" :key="p.id" class="problem-list-row">
        <span
          ><RouterLink :to="`/problems/${encodeURIComponent(p.slug)}`"
            ><strong>{{ p.title }}</strong
            ><small
              >{{ p.slug }}
              <em v-if="p.hidden" class="hidden-tag">· 已隐藏</em></small
            ></RouterLink
          ></span
        ><span>{{ p.kind === 'output-only' ? '仅输出' : '编程题' }}</span
        ><span
          ><span v-for="tag in p.tags || []" :key="tag" class="problem-tag">{{
            tag
          }}</span></span
        ><span>{{ p.limits?.timeMs ?? '—' }} ms</span
        ><span>{{ p.limits?.memoryMb ?? '—' }} MB</span
        ><span
          ><RouterLink :to="`/problems/${encodeURIComponent(p.slug)}`"
            >查看</RouterLink
          ></span
        >
      </div>
      <p v-if="!problems.length && !loading" class="empty-state">暂无题目</p>
    </div>
    <button
      v-if="nextOffset !== null"
      class="secondary"
      :disabled="loading"
      @click="load(true)"
    >
      {{ loading ? '载入中…' : '加载更多' }}
    </button>
  </section>
</template>
<style scoped>
.problems-page {
  padding: 20px 0;
}
.page-heading {
  margin-bottom: 20px;
}
.page-heading p {
  margin: 0.4rem 0;
}
.problem-list-table {
  margin-top: 18px;
  overflow-x: auto;
}
.search-row {
  display: flex;
  gap: 10px;
}
.search-row input {
  flex: 1;
  min-width: 0;
}
.hidden-tag {
  color: var(--muted);
}
.hidden-tag {
  font-style: normal;
}
.problem-list-row {
  grid-template-columns:
    minmax(160px, 1.5fr) 100px minmax(120px, 1fr)
    100px 100px 70px;
  min-width: 760px;
}
.problem-list-row > span:first-child a {
  color: inherit;
}
.problem-list-row strong,
.problem-list-row small {
  display: block;
}
.problem-list-row small {
  color: var(--muted);
  margin-top: 3px;
}
.problem-tag {
  display: inline-block;
  margin: 2px;
  padding: 2px 7px;
  border-radius: 12px;
  background: var(--surface-muted);
  font-size: 0.8rem;
}
.empty-state {
  padding: 28px;
  text-align: center;
  color: var(--muted);
}
</style>
