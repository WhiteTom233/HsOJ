<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { loadSession, viewer } from '../sites/session'
import ProblemMarkdownView from '../components/ProblemMarkdownView.vue'
import InlineProblemSubmit from '../components/InlineProblemSubmit.vue'
import type { FileIO } from '../../shared/contracts/file-io'
type Problem = {
  id: string
  kind: string
  slug: string
  title: string
  statement: string
  tags: string[]
  limits: { timeMs: number; memoryMb: number }
  hasTestdata?: boolean
  languages: string[]
  canEdit?: boolean
  revision?: number
  fileIO?: FileIO
}
const route = useRoute(),
  problem = ref<Problem | null>(null),
  error = ref(''),
  loading = ref(true)
const actionError = ref('')
const deleting = ref(false)
const isOwner = computed(() => viewer.value?.isOwner === true)
const slug = computed(() => String(route.params.slug || ''))
let loadGeneration = 0
async function load() {
  const generation = ++loadGeneration
  const requestedSlug = slug.value
  loading.value = true
  error.value = ''
  try {
    problem.value = null
    const r = await fetch(
      `/api/problems/${encodeURIComponent(requestedSlug)}`,
      { credentials: 'same-origin' },
    )
    const b = await r.json()
    if (generation !== loadGeneration) return
    if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
    problem.value = b.problem
  } catch (e) {
    if (generation === loadGeneration) error.value = (e as Error).message
  } finally {
    if (generation === loadGeneration) loading.value = false
  }
}
async function removeProblem() {
  if (!problem.value || deleting.value || !isOwner.value) return
  if (
    !window.confirm(
      `永久删除题目“${problem.value.title}”及其测试数据、提交记录与源代码，并移除相关批次条目？此操作无法撤销。`,
    )
  )
    return
  deleting.value = true
  actionError.value = ''
  try {
    const r = await fetch(
      `/api/problems/${encodeURIComponent(slug.value)}/delete`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    )
    const b = await r.json().catch(() => ({}))
    if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
    window.location.assign('/problems')
  } catch (e) {
    actionError.value = (e as Error).message
    deleting.value = false
  }
}
onMounted(async () => {
  await loadSession()
  void load()
})
watch(slug, () => void load())
</script>
<template>
  <section class="problem-detail">
    <nav class="breadcrumbs">
      <RouterLink to="/problems">题目列表</RouterLink
      ><span> / {{ problem?.title || slug }}</span>
    </nav>
    <p v-if="loading">正在载入题目…</p>
    <div v-else-if="error" class="error-message">{{ error }}</div>
    <template v-else-if="problem"
      ><header class="detail-header">
        <div>
          <small>{{ problem.slug }}</small>
          <h1>{{ problem.title }}</h1>
        </div>
        <InlineProblemSubmit
          v-if="problem.hasTestdata !== false"
          :problem="problem"
        />
        <div v-if="problem.canEdit || isOwner" class="page-actions">
          <RouterLink
            v-if="problem.canEdit"
            class="secondary"
            :to="`/problems/${encodeURIComponent(problem.slug)}/edit`"
            >编辑题目</RouterLink
          >
          <button
            v-if="isOwner"
            class="secondary danger"
            :disabled="deleting"
            @click="removeProblem"
          >
            {{ deleting ? '删除中…' : '删除题目' }}
          </button>
        </div>
      </header>
      <div v-if="actionError" class="error-message" role="alert">
        {{ actionError }}
      </div>
      <div class="meta">
        <span>{{
          problem.kind === 'output-only' ? '仅输出' : '编程题'
        }}</span><span>时间限制：{{ problem.limits?.timeMs ?? '—' }} ms</span
        ><span>内存限制：{{ problem.limits?.memoryMb ?? '—' }} MB</span
        ><span
          v-for="tag in problem.tags || []"
          :key="tag"
          class="problem-tag"
          >{{ tag }}</span
        >
        <span v-if="problem.fileIO" class="file-io-meta">
          输入文件：<code>{{ problem.fileIO.input }}</code> 输出文件：<code>{{
            problem.fileIO.output
          }}</code>
        </span>
      </div>
      <p v-if="problem.hasTestdata === false" class="notice">
        此题尚未配置测试数据，暂不可提交评测。
      </p>
      <ProblemMarkdownView :source="problem.statement" />
    </template>
  </section>
</template>
<style scoped>
.problem-detail {
  max-width: 960px;
  margin: 0 auto;
  padding: 24px;
}
.breadcrumbs {
  margin-bottom: 20px;
  color: var(--muted);
}
.breadcrumbs a {
  color: var(--primary);
}
.detail-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.detail-header > div:first-child {
  min-width: 0;
}
.detail-header h1 {
  overflow-wrap: anywhere;
}
.page-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.notice {
  padding: 12px;
  margin: 12px 0;
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--muted);
}
.detail-header small {
  color: var(--muted);
}
.detail-header h1 {
  margin: 4px 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border, #ddd);
  color: var(--muted);
}
.problem-tag {
  border-radius: 12px;
  background: var(--surface-muted, #eee);
  padding: 2px 8px;
}
@media (max-width: 600px) {
  .problem-detail {
    padding-right: 0;
    padding-left: 0;
  }
  .detail-header {
    align-items: flex-start;
    flex-direction: column;
  }
}
.file-io-meta {
  overflow-wrap: anywhere;
}
.file-io-meta code {
  overflow-wrap: anywhere;
}
</style>
