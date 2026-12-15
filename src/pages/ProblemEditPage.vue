<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import TestdataWorkspace from '../components/TestdataWorkspace.vue'
import ProblemMarkdownEditor from '../components/ProblemMarkdownEditor.vue'
import { prepareTestdata } from '../sites/testdata-transfer'
import { parseFileIO, type FileIO } from '../../shared/contracts/file-io'
import {
  emptyTestdata,
  readTestdata,
  validateTestdata,
  type Testdata,
  type TestdataLimits,
} from '../../shared/contracts/testdata'

type Problem = {
  slug: string
  title: string
  statement: string
  kind: 'program' | 'output-only'
  tags: string[]
  limits: TestdataLimits
  testdata: Testdata
  revision: number
  fileIO?: FileIO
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
  uploadProgress = ref<{ done: number; total: number } | null>(null),
  activeTab = ref('details')
const problem = ref<Problem | null>(null)
const form = ref({
  slug: '',
  title: '',
  statement: '',
  kind: 'program' as 'program' | 'output-only',
  fileIOEnabled: false,
  inputFile: '',
  outputFile: '',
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
    if (isNew.value) {
      problem.value = null
      form.value = {
        slug: '',
        title: '',
        statement: '',
        kind: 'program',
        fileIOEnabled: false,
        inputFile: '',
        outputFile: '',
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
        fileIOEnabled: Boolean(p.fileIO),
        inputFile: p.fileIO?.input || '',
        outputFile: p.fileIO?.output || '',
        limits: { ...p.limits },
      }
      tagsText.value = (p.tags || []).join(', ')
      testdata.value = readTestdata(p.testdata ?? emptyTestdata())
    }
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
    const fileIO =
      form.value.kind === 'program' && form.value.fileIOEnabled
        ? parseFileIO({
            input: form.value.inputFile,
            output: form.value.outputFile,
          })
        : null
    const fileIOError =
      form.value.kind !== 'program' || !form.value.fileIOEnabled
        ? ''
        : !form.value.inputFile.trim() || !form.value.outputFile.trim()
          ? '请填写输入和输出文件名。'
          : form.value.inputFile.trim() === form.value.outputFile.trim()
            ? '输入和输出文件名不能相同。'
            : !fileIO
              ? '文件名须以字母、数字或下划线开头，只能包含英文字母、数字、下划线、连字符和点，且不能包含连续的点。'
              : ''
    const testdataError = validateTestdata(testdata.value) || ''
    const validationError =
      titleError ||
      slugError ||
      statementError ||
      limitsError ||
      fileIOError ||
      testdataError
    if (validationError) {
      saveError.value = validationError
      activeTab.value =
        titleError || slugError
          ? 'details'
          : statementError
            ? 'statement'
            : fileIOError
              ? 'details'
              : 'testdata'
      return
    }
    uploadProgress.value = null
    const preparedTestdata = await prepareTestdata(
      testdata.value,
      (done, total) => {
        uploadProgress.value = { done, total }
      },
    )
    const payload = {
      ...(isNew.value ? { slug: form.value.slug } : {}),
      title: form.value.title.trim(),
      statement: form.value.statement,
      kind: form.value.kind,
      tags: tagsText.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      limits: form.value.limits,
      ...(fileIO ? { fileIO } : {}),
      testdata: preparedTestdata,
      ...(problem.value ? { revision: problem.value.revision } : {}),
    }
    const b = await api(
      isNew.value
        ? '/problems'
        : `/problems/${encodeURIComponent(slug.value)}/edit`,
      { method: 'POST', body: JSON.stringify(payload) },
    )
    problem.value = b.problem
    await router.push(
      `/problems/${encodeURIComponent(isNew.value ? form.value.slug : slug.value)}`,
    )
  } catch (e) {
    saveError.value = (e as Error).message
  } finally {
    saving.value = false
    uploadProgress.value = null
  }
}
watch([slug, () => route.path], () => {
  if (route.path.endsWith('/edit') || isNew.value) void load()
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
      </div>
      <button
        class="primary"
        :disabled="saving || loading || Boolean(error)"
        @click="save"
      >
        {{
          saving
            ? uploadProgress && uploadProgress.total > 0
              ? `上传测试数据 ${Math.floor((uploadProgress.done / uploadProgress.total) * 100)}%…`
              : '保存中…'
            : '保存题目'
        }}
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
          {{ tab.label }}
        </button>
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
          <div v-if="form.kind === 'program'" class="file-io wide">
            <label class="toggle"
              ><input v-model="form.fileIOEnabled" type="checkbox" />
              <span>文件 IO</span></label
            >
            <div v-if="form.fileIOEnabled" class="file-io-fields">
              <label
                >输入文件名<input
                  v-model.trim="form.inputFile"
                  required
                  maxlength="128"
                  placeholder="xxx.in"
              /></label>
              <label
                >输出文件名<input
                  v-model.trim="form.outputFile"
                  required
                  maxlength="128"
                  placeholder="xxx.out"
              /></label>
            </div>
          </div>
        </section>
        <section v-show="activeTab === 'statement'" class="statement-panel">
          <ProblemMarkdownEditor v-model="form.statement" />
        </section>
        <section v-show="activeTab === 'testdata'" class="panel testdata-panel">
          <TestdataWorkspace
            ref="workspace"
            v-model="testdata"
            v-model:limits="form.limits"
          />
        </section>
      </fieldset>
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
  max-width: 1920px;
  margin: 0 auto;
  padding: 12px 16px;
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
  margin-bottom: 10px;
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
  min-width: 0;
}
@media (max-width: 760px) {
  .details {
    grid-template-columns: 1fr;
  }
  .details .wide {
    grid-column: auto;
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
.file-io {
  min-width: 0;
  display: grid;
  gap: 8px;
}
.file-io .toggle {
  display: flex;
  align-items: center;
  gap: 8px;
}
.file-io label {
  min-width: 0;
}
.file-io .toggle input {
  width: auto;
  accent-color: var(--primary);
}
.file-io-fields {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 600px) {
  .file-io-fields {
    grid-template-columns: 1fr;
    min-width: 0;
  }
}
</style>
