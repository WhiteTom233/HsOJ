<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import {
  standards,
  optimizations,
  type CompilerStandard,
  type CompilerOptimization,
} from '../../shared/contracts/compiler'
import { loadSession, signInUrl } from '../sites/session'

type Problem = {
  slug: string
  title: string
  statement: string
  kind?: string
  sampleCases?: { input: string; output: string }[]
}
type Health = { native?: { online: boolean; queued: number; running: number } }
const route = useRoute()
const slug = computed(() => String(route.params.slug ?? ''))
const problem = ref<Problem | null>(null),
  health = ref<Health | null>(null)
const loading = ref(true),
  submitting = ref(false),
  loadError = ref(''),
  error = ref('')
const session = ref<Awaited<ReturnType<typeof loadSession>>>(null)
const source = ref(''),
  standard = ref<CompilerStandard>('c++17'),
  optimization = ref<CompilerOptimization>('-O2')
const outputOnly = computed(() => problem.value?.kind === 'output-only')
const draftKey = computed(
  () => `hsoj-draft:${session.value?.userId ?? 'anonymous'}:${slug.value}`,
)
let generation = 0,
  attempt = 0,
  idempotencyKey = '',
  fingerprint = ''
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch('/api' + path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) {
    const e = new Error(
      b?.error?.message || `请求失败 (${r.status})`,
    ) as Error & { status?: number; code?: string; retryAt?: number }
    e.status = r.status
    e.code = b?.error?.code ?? b?.code
    e.retryAt = b?.retryAt ?? b?.error?.retryAt
    throw e
  }
  return b
}
async function load() {
  const run = ++generation
  loading.value = true
  loadError.value = ''
  error.value = ''
  problem.value = null
  try {
    session.value = await loadSession(true)
    const result = await api(`/problems/${encodeURIComponent(slug.value)}`)
    if (run !== generation) return
    problem.value = result.problem
    try {
      health.value = await api('/health')
    } catch {
      health.value = null
    }
    source.value = sessionStorage.getItem(draftKey.value) || ''
  } catch (e) {
    if (run === generation) loadError.value = (e as Error).message
  } finally {
    if (run === generation) loading.value = false
  }
}
function saveDraft() {
  sessionStorage.setItem(draftKey.value, source.value)
}
async function submit() {
  if (
    !problem.value ||
    !session.value ||
    !source.value.trim() ||
    submitting.value
  )
    return
  submitting.value = true
  error.value = ''
  const currentAttempt = ++attempt
  const currentSlug = slug.value
  try {
    const language = outputOnly.value ? 'output-only' : 'cpp-native'
    let answer = source.value
    if (outputOnly.value) {
      try {
        const parsed: unknown = JSON.parse(answer)
        if (
          typeof parsed === 'string' ||
          (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string'))
        )
          answer = JSON.stringify(parsed)
        else answer = JSON.stringify(answer)
      } catch {
        answer = JSON.stringify(answer)
      }
    }
    const key = JSON.stringify([
      currentSlug,
      language,
      answer,
      ...(outputOnly.value ? [] : [standard.value, optimization.value]),
    ])
    if (!idempotencyKey || fingerprint !== key) {
      idempotencyKey = crypto.randomUUID()
      fingerprint = key
    }
    const result = await api('/submissions', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({
        problem: currentSlug,
        language,
        source: answer,
        ...(!outputOnly.value
          ? { standard: standard.value, optimization: optimization.value }
          : {}),
      }),
    })
    if (currentAttempt !== attempt || currentSlug !== slug.value) return
    idempotencyKey = ''
    fingerprint = ''
    location.href = `/submissions/${encodeURIComponent(result.submission.id)}`
  } catch (e) {
    const failure = e as Error & {
      status?: number
      code?: string
      retryAt?: number
    }
    if (currentAttempt !== attempt) return
    error.value = failure.message
  } finally {
    if (currentAttempt === attempt) submitting.value = false
  }
}
watch(slug, () => {
  idempotencyKey = ''
  fingerprint = ''
  void load()
})
onMounted(() => {
  void load()
})
onUnmounted(() => {
  generation++
  attempt++
})
</script>
<template>
  <section class="submit-page">
    <RouterLink class="back-link" :to="`/problems/${encodeURIComponent(slug)}`"
      >返回题目</RouterLink
    >
    <p v-if="loading">正在载入题目…</p>
    <div v-else-if="loadError" class="card status-card" role="alert">
      {{ loadError }} <button class="secondary" @click="load">重试</button>
    </div>
    <template v-else-if="problem">
      <header class="page-heading">
        <div>
          <h1>{{ problem.title }}</h1>
          <p class="muted mono">{{ problem.slug }}</p>
        </div>
      </header>
      <div class="submit-layout">
        <section class="card problem-panel">
          <article class="markdown statement">{{ problem.statement }}</article>
          <section
            v-for="(sample, i) in problem.sampleCases || []"
            :key="i"
            class="sample"
          >
            <h2>样例 {{ i + 1 }}</h2>
            <div class="sample-grid">
              <div>
                <b>输入</b>
                <pre>{{ sample.input || '（空）' }}</pre>
              </div>
              <div>
                <b>输出</b>
                <pre>{{ sample.output || '（空）' }}</pre>
              </div>
            </div>
          </section>
        </section>
        <section class="card submit-card" aria-label="提交评测">
          <p v-if="error" class="status-card" role="alert">{{ error }}</p>
          <p v-if="!outputOnly" class="availability">
            <strong>{{
              health?.native?.online
                ? '原生评测机在线'
                : health?.native
                  ? '评测机暂时离线'
                  : '评测机状态暂不可用'
            }}</strong><span v-if="health?.native">
              · {{ health.native.queued }} 项排队 ·
              {{ health.native.running }} 项评测中</span
            >
          </p>
          <div v-if="!outputOnly" class="compiler-options">
            <label
              >语言<select disabled>
                <option>C++（原生编译）</option>
              </select></label
            ><label
              >标准<select v-model="standard">
                <option v-for="item in standards" :key="item" :value="item">
                  {{ item.replace('c++', 'C++') }}
                </option>
              </select></label
            ><label
              >优化<select v-model="optimization">
                <option v-for="item in optimizations" :key="item" :value="item">
                  {{ item }}
                </option>
              </select></label
            >
          </div>
          <label class="source-label"
            >{{ outputOnly ? '提交答案' : 'C++ 源代码'
            }}<textarea
              v-model="source"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
              @input="saveDraft"
              :placeholder="
                outputOnly
                  ? '单个测试点填写答案；多个测试点填写 JSON 字符串数组'
                  : '// 在这里编写 C++ 代码'
              "
            />
          </label>
          <p class="muted">
            {{
              outputOnly
                ? '可直接填写单个答案；多个测试点请填写 JSON 字符串数组。'
                : '源代码将在 HsOJ 上由原生编译器编译并评测。'
            }}
          </p>
          <div class="submit-actions">
            <p class="muted">提交内容和评测结果将公开显示。</p>
            <button
              v-if="session"
              class="primary"
              :disabled="!source.trim() || submitting"
              @click="submit"
            >
              {{ submitting ? '提交中…' : '提交评测' }}</button><a
              v-else
              class="primary sign-in"
              :href="signInUrl(route.fullPath)"
              target="_top"
              >登录后提交</a
            >
          </div>
        </section>
      </div>
    </template>
  </section>
</template>
<style scoped>
.submit-page {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.submit-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 16px;
}
.problem-panel,
.submit-card {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.statement {
  overflow-wrap: anywhere;
}
.sample {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.sample h2 {
  font-size: 1rem;
}
.sample-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sample-grid > div {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.sample-grid b {
  display: block;
  padding: 6px 9px;
  background: var(--surface-muted);
}
.sample pre {
  margin: 0;
  padding: 9px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.availability,
.muted {
  color: var(--muted);
}
.compiler-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.compiler-options label,
.source-label {
  display: grid;
  gap: 6px;
  font-weight: 600;
}
.compiler-options select {
  width: 100%;
  padding: 9px;
}
textarea {
  width: 100%;
  min-height: clamp(360px, 55vh, 680px);
  box-sizing: border-box;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--text);
  font:
    14px/1.55 ui-monospace,
    SFMono-Regular,
    monospace;
  resize: vertical;
}
.submit-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sign-in {
  display: inline-flex;
  text-decoration: none;
}
@media (max-width: 850px) {
  .submit-layout {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 600px) {
  .compiler-options {
    grid-template-columns: 1fr 1fr;
  }
  .sample-grid {
    grid-template-columns: 1fr;
  }
  .submit-actions {
    align-items: stretch;
    flex-direction: column;
  }
  .submit-actions .primary {
    text-align: center;
  }
}
</style>
