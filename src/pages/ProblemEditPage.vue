<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  RouterLink,
  useRoute,
  useRouter,
} from 'vue-router'
import TestdataWorkspace from '../components/TestdataWorkspace.vue'
import ProblemMarkdownView from '../components/ProblemMarkdownView.vue'
import {
  emptyTestdata,
  readTestdata,
  validateTestdata,
  type Testdata,
  type TestdataLimits,
} from '../../shared/contracts/testdata'
import { loadSession } from '../sites/session'

type Problem = {
  slug: string
  title: string
  statement: string
  kind: 'program' | 'output-only'
  tags: string[]
  limits: TestdataLimits
  testdata: Testdata
  revision: number
}
const route = useRoute(),
  router = useRouter()
const slug = computed(() => String(route.params.slug || ''))
const isNew = computed(
  () => route.path.endsWith('/problems/new') || slug.value === 'new',
)
const loading = ref(true),
  saving = ref(false),
  error = ref(''),
  saveError = ref(''),
  dirty = ref(false),
  activeTab = ref('details')
const problem = ref<Problem | null>(null)
const form = ref({
  slug: '',
  title: '',
  statement: '',
  kind: 'program' as 'program' | 'output-only',
  limits: { timeMs: 2000, memoryMb: 256 } as TestdataLimits,
})
const workspace = ref<InstanceType<typeof TestdataWorkspace> | null>(null)
const pendingSaveError = '请先确认或取消文件导入，保存或关闭文件编辑。'
const pending = () => Boolean(workspace.value?.hasPending())
const tagsText = ref(''),
  testdata = ref<Testdata>(emptyTestdata())
const tabs = [
  { id: 'details', label: '基本信息' },
  { id: 'statement', label: '题面 Markdown' },
  { id: 'testdata', label: '测试数据' },
]
function markClean() {
  dirty.value = false
}
watch(
  form,
  () => {
    dirty.value = true
  },
  { deep: true, flush: 'sync' },
)
watch(
  tagsText,
  () => {
    dirty.value = true
  },
  { flush: 'sync' },
)
watch(
  testdata,
  () => {
    dirty.value = true
  },
  { deep: true, flush: 'sync' },
)
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value || pending()) {
    event.preventDefault()
    event.returnValue = ''
  }
}
onBeforeRouteLeave(() => {
  if (
    (dirty.value || pending()) &&
    !window.confirm('有尚未保存的修改，确定离开吗？')
  )
    return false
})
onBeforeRouteUpdate((to, from) => {
  if (to.path === from.path && to.params.slug === from.params.slug) return true
  if (
    (dirty.value || pending()) &&
    !window.confirm('有尚未保存的修改，确定切换题目吗？')
  )
    return false
  dirty.value = false
  return true
})
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
async function api(path: string, init: RequestInit = {}) {
  const response = await fetch('/api' + path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok)
    throw Error(body?.error?.message || `请求失败 (${response.status})`)
  return body
}
let loadGeneration = 0
async function load() {
  const generation = ++loadGeneration
  loading.value = true
  error.value = ''
  saveError.value = ''
  try {
    const session = await loadSession()
    if (!session) throw Error('请先登录后再创建或编辑题目。')
    if (!isNew.value && !session.isOwner)
      throw Error('只有站点所有者可以编辑题目。')
    if (isNew.value) {
      problem.value = null
      form.value = {
        slug: '',
        title: '',
        statement: '',
        kind: 'program',
        limits: { timeMs: 2000, memoryMb: 256 },
      }
      tagsText.value = ''
      testdata.value = emptyTestdata()
    } else {
      const body = await api(`/problems/${encodeURIComponent(slug.value)}/edit`)
      if (generation !== loadGeneration) return
      const p = body.problem as Problem
      problem.value = p
      form.value = {
        slug: p.slug,
        title: p.title,
        statement: p.statement || '',
        kind: p.kind || 'program',
        limits: { ...p.limits },
      }
      tagsText.value = (p.tags || []).join(', ')
      testdata.value = readTestdata(p.testdata ?? emptyTestdata())
    }
    markClean()
  } catch (e) {
    if (generation === loadGeneration) error.value = (e as Error).message
  } finally {
    if (generation === loadGeneration) loading.value = false
  }
}
async function save() {
  if (saving.value || loading.value) return
  if (pending()) {
    saveError.value = pendingSaveError
    activeTab.value = 'testdata'
    return
  }
  saving.value = true
  saveError.value = ''
  try {
    const titleError = !form.value.title.trim() ? '请填写题目标题。' : ''
    const slugError =
      isNew.value &&
      (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(form.value.slug) ||
        form.value.slug === 'new')
        ? '填写有效题目标识，且不能使用保留标识 new。'
        : ''
    const statementError = !form.value.statement.trim()
      ? '请填写题面 Markdown。'
      : ''
    const limitsError =
      !Number.isInteger(form.value.limits.timeMs) ||
      form.value.limits.timeMs < 100 ||
      form.value.limits.timeMs > 5000 ||
      !Number.isInteger(form.value.limits.memoryMb) ||
      form.value.limits.memoryMb < 32 ||
      form.value.limits.memoryMb > 512
        ? '时间限制须为 100–5000 毫秒，内存限制须为 32–512 MiB。'
        : ''
    const testdataError = validateTestdata(testdata.value) || ''
    const validationError =
      titleError || slugError || statementError || limitsError || testdataError
    if (validationError) {
      saveError.value = validationError
      activeTab.value =
        titleError || slugError
          ? 'details'
          : statementError
            ? 'statement'
            : 'testdata'
      return
    }
    const payload = {
      slug: form.value.slug,
      title: form.value.title.trim(),
      statement: form.value.statement,
      kind: form.value.kind,
      tags: tagsText.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      limits: form.value.limits,
      testdata: testdata.value,
      ...(problem.value ? { revision: problem.value.revision } : {}),
    }
    const b = await api(
      isNew.value
        ? '/problems'
        : `/problems/${encodeURIComponent(slug.value)}/edit`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
    problem.value = b.problem
    markClean()
    await router.push(
      `/problems/${encodeURIComponent(isNew.value ? payload.slug : slug.value)}`,
    )
  } catch (e) {
    saveError.value = (e as Error).message
  } finally {
    saving.value = false
  }
}
watch([slug, () => route.path], () => {
  if (!dirty.value && (route.path.endsWith('/edit') || isNew.value)) void load()
})
onMounted(load)
</script>

<template>
  <section class="problem-edit">
    <nav class="breadcrumbs">
      <RouterLink to="/problems">题目列表</RouterLink> /
      {{ isNew ? '新建题目' : slug }}
    </nav>
    <header class="heading">
      <div>
        <h1>{{ isNew ? '新建题目' : '编辑题目' }}</h1>
        <p>
          {{
            isNew
              ? '填写题面与评测数据，保存后即可发布。'
              : '修改配置后，新提交会使用更新后的题面和测试数据。'
          }}
        </p>
      </div>
      <button
        class="primary"
        :disabled="saving || loading || Boolean(error)"
        @click="save"
      >
        {{ saving ? '保存中…' : '保存题目' }}
      </button>
    </header>
    <p v-if="loading">正在载入题目配置…</p>
    <div v-else-if="error" class="error-message" role="alert">
      {{ error }} <button class="secondary" @click="load">重试</button>
    </div>
    <template v-else>
      <div v-if="saveError" class="error-message" role="alert">
        {{ saveError }}
      </div>
      <nav class="tabs" aria-label="题目编辑区">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          :aria-selected="activeTab === tab.id"
          @click="activeTab = tab.id"
        >
          {{ tab.label
          }}<span v-if="tab.id === 'statement' && dirty"> •</span></button
        ><small v-if="dirty">有未保存的修改</small>
      </nav>
      <fieldset class="edit-fields" :disabled="saving" :inert="saving">
        <section v-show="activeTab === 'details'" class="panel details">
          <label v-if="isNew"
            >题目标识<input
              v-model.trim="form.slug"
              required
              maxlength="80"
              pattern="[a-z0-9][a-z0-9-]{0,79}"
              placeholder="sum-two-numbers"
            /><small>使用小写字母、数字和连字符。</small></label
          >
          <label
            >题目标题<input
              v-model="form.title"
              required
              maxlength="200"
              placeholder="例如：两数之和"
          /></label>
          <label
            >题型<select v-model="form.kind">
              <option value="program">编程题</option>
              <option value="output-only">仅输出题</option>
            </select></label
          >
          <label class="wide"
            >标签（逗号分隔）<input v-model="tagsText" placeholder="数组, 入门"
          /></label>
        </section>
        <section v-show="activeTab === 'statement'" class="statement-panel">
          <div class="editor-column">
            <label for="statement-source">题面内容</label
            ><textarea
              id="statement-source"
              v-model="form.statement"
              maxlength="30000"
              rows="22"
              placeholder="# 题目描述&#10;&#10;在这里编写题面，支持 Markdown、代码块、表格和数学公式。"
            ></textarea
            ><small>Markdown · 支持代码围栏、表格与 LaTeX 数学公式</small>
          </div>
          <div class="preview-column">
            <h2>实时预览</h2>
            <ProblemMarkdownView :source="form.statement" />
          </div>
        </section>
        <section v-show="activeTab === 'testdata'" class="panel testdata-panel">
          <TestdataWorkspace
            ref="workspace"
            v-model="testdata"
            v-model:limits="form.limits"
          />
        </section>
      </fieldset>
      <footer class="savebar">
        <span>{{
          dirty ? '修改尚未保存' : isNew ? '新建草稿' : '已保存'
        }}</span><button
          class="primary"
          :disabled="saving || loading || Boolean(error)"
          @click="save"
        >
          {{ saving ? '保存中…' : '保存题目' }}
        </button>
      </footer>
    </template>
  </section>
</template>
<style scoped>
.edit-fields {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.problem-edit {
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
  padding: 20px;
  box-sizing: border-box;
}
.breadcrumbs {
  margin-bottom: 14px;
  color: var(--muted);
}
.breadcrumbs a {
  color: var(--primary);
}
.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}
.heading h1 {
  margin: 0;
}
.heading p,
.muted {
  color: var(--muted);
}
.tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
}
.tabs button {
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  padding: 12px 14px;
  color: var(--muted);
  font: inherit;
  cursor: pointer;
}
.tabs button[aria-selected='true'] {
  color: var(--primary);
  border-bottom-color: var(--primary);
  font-weight: 700;
}
.tabs small {
  margin-left: auto;
  color: var(--muted);
}
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 20px;
}
.details {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.details label,
.editor-column {
  display: grid;
  gap: 7px;
  font-weight: 600;
}
.details .wide {
  grid-column: 1/-1;
}
.details small,
.editor-column small {
  font-weight: 400;
  color: var(--muted);
}
input,
select,
textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--text);
  font: inherit;
}
.statement-panel {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  min-height: 560px;
}
.editor-column,
.preview-column {
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px;
}
.editor-column textarea {
  height: 100%;
  min-height: 500px;
  resize: vertical;
  font:
    14px/1.6 ui-monospace,
    SFMono-Regular,
    Consolas,
    monospace;
}
.preview-column {
  overflow: auto;
}
.preview-column h2 {
  margin: 0 0 10px;
  font-size: 1rem;
  color: var(--muted);
}
.testdata-panel {
  width: 100%;
  box-sizing: border-box;
}
.savebar {
  position: sticky;
  bottom: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 4px;
  margin-top: 16px;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  border-top: 1px solid var(--border);
  color: var(--muted);
}
@media (max-width: 760px) {
  .details,
  .statement-panel {
    grid-template-columns: 1fr;
  }
  .details .wide {
    grid-column: auto;
  }
  .editor-column textarea {
    min-height: 340px;
  }
  .heading {
    align-items: flex-start;
  }
  .tabs {
    overflow: auto;
  }
  .panel {
    padding: 14px;
  }
}
</style>
