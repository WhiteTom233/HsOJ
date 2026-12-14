<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { loadSession, viewer } from '../sites/session'
import ProblemMarkdownView from '../components/ProblemMarkdownView.vue'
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
  hidden?: boolean
  revision?: number
}
type Health = { native?: { online: boolean; queued: number; running: number } }
const route = useRoute(),
  problem = ref<Problem | null>(null),
  health = ref<Health | null>(null),
  error = ref(''),
  loading = ref(true)
const actionBusy = ref(false),
  actionError = ref('')
const deleting = ref(false)
const isOwner = computed(() => viewer.value?.isOwner === true)
const slug = computed(() => String(route.params.slug || ''))
async function load() {
  loading.value = true
  error.value = ''
  try {
    const [r, h] = await Promise.all([
      fetch(`/api/problems/${encodeURIComponent(slug.value)}`, {
        credentials: 'same-origin',
      }),
      fetch('/api/health', { credentials: 'same-origin' }),
    ])
    const b = await r.json()
    if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
    problem.value = b.problem
    health.value = h.ok ? await h.json() : null
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}
async function setHidden(hidden: boolean) {
  if (!problem.value || actionBusy.value || !isOwner.value) return
  actionBusy.value = true
  actionError.value = ''
  try {
    const r = await fetch(
      `/api/problems/${encodeURIComponent(slug.value)}/visibility`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden }),
      },
    )
    const b = await r.json().catch(() => ({}))
    if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
    await load()
  } catch (e) {
    actionError.value = (e as Error).message
  } finally {
    actionBusy.value = false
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
        <RouterLink
          v-if="problem.hasTestdata !== false"
          class="primary"
          :to="`/problems/${encodeURIComponent(problem.slug)}/submit`"
          >提交评测</RouterLink
        >
        <div class="page-actions">
          <RouterLink
            v-if="isOwner"
            class="secondary"
            :to="`/problems/${encodeURIComponent(problem.slug)}/edit`"
            >编辑题目</RouterLink
          ><button
            v-if="isOwner"
            class="secondary"
            :disabled="actionBusy"
            @click="setHidden(!problem.hidden)"
          >
            {{ problem.hidden ? '恢复公开' : '隐藏题目' }}
          </button>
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
      <div v-if="problem.hidden" class="notice">
        此题目已隐藏，仅站点所有者可见。
      </div>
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
      </div>
      <p v-if="problem.hasTestdata === false" class="notice">
        此题尚未配置测试数据，暂不可提交评测。
      </p>
      <ProblemMarkdownView :source="problem.statement" />
      <aside class="native-status">
        <b>{{
          health?.native?.online
            ? 'HsOJ G++ 节点在线'
            : 'HsOJ G++ 节点状态未知或离线'
        }}</b><span
          >队列 {{ health?.native?.queued ?? '—' }} 等待 ·
          {{ health?.native?.running ?? '—' }} 运行</span
        >
      </aside></template
    >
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
  align-items: center;
  justify-content: space-between;
  gap: 16px;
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
.native-status {
  display: flex;
  gap: 14px;
  align-items: center;
  padding: 14px;
  background: var(--surface-muted);
  border-radius: 8px;
}
.native-status span {
  color: var(--muted);
}
@media (max-width: 600px) {
  .detail-header {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
