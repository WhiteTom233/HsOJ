<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { MAX_SOURCE_BYTES } from '../../shared/contracts/limits'
import {
  standards,
  optimizations,
  type CompilerStandard,
  type CompilerOptimization,
} from '../../shared/contracts/compiler'
import { signInUrl, viewer } from '../sites/session'
const props = defineProps<{
  problem: { slug: string; kind?: string; hasTestdata?: boolean }
}>()
const route = useRoute(),
  standard = ref<CompilerStandard>('c++17'),
  optimization = ref<CompilerOptimization>('-O2'),
  error = ref(''),
  submitting = ref(false),
  input = ref<HTMLInputElement | null>(null),
  answer = ref('')
let fileSeq = 0,
  attempt = 0,
  key = '',
  fingerprint = ''
const outputOnly = computed(() => props.problem.kind === 'output-only'),
  draftKey = computed(
    () =>
      `hsoj-draft:${viewer.value?.userId ?? 'anonymous'}:${props.problem.slug}`,
  )
function saveDraft() {
  if (outputOnly.value)
    try {
      sessionStorage.setItem(draftKey.value, answer.value)
    } catch {}
}
async function choose(e: Event) {
  const el = e.target as HTMLInputElement,
    f = el.files?.[0]
  el.value = ''
  const seq = ++fileSeq
  if (!f) return
  if (!viewer.value) {
    location.href = signInUrl(route.fullPath)
    return
  }
  if (!f.name.toLowerCase().endsWith('.cpp')) {
    error.value = '请选择 .cpp 源代码文件。'
    return
  }
  if (f.size > MAX_SOURCE_BYTES) {
    error.value = '源代码文件不能超过 100 KiB。'
    return
  }
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(
      await f.arrayBuffer(),
    )
    if (seq !== fileSeq) return
    if (!source.trim()) throw Error('源代码文件不能为空。')
    await send(source, seq)
  } catch (x) {
    if (seq === fileSeq)
      error.value =
        (x instanceof TypeError
          ? '源代码文件必须是有效的 UTF-8 文本。'
          : (x as Error).message) || '源代码文件必须是有效的 UTF-8 文本。'
  }
}
async function send(source: string, seq = fileSeq) {
  if (!viewer.value) {
    location.href = signInUrl(route.fullPath)
    return
  }
  if (submitting.value || props.problem.hasTestdata === false) return
  submitting.value = true
  error.value = ''
  const run = ++attempt,
    slug = props.problem.slug,
    lang = outputOnly.value ? 'output-only' : 'cpp-native'
  let payload = source
  if (outputOnly.value) {
    try {
      const parsed: unknown = JSON.parse(source)
      payload =
        typeof parsed === 'string' ||
        (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string'))
          ? JSON.stringify(parsed)
          : JSON.stringify(source)
    } catch {
      payload = JSON.stringify(source)
    }
  }
  const fp = JSON.stringify([
    slug,
    lang,
    payload,
    ...(outputOnly.value ? [] : [standard.value, optimization.value]),
  ])
  if (fp !== fingerprint) {
    key = crypto.randomUUID()
    fingerprint = fp
  }
  try {
    const r = await fetch('/api/submissions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({
        problem: slug,
        language: lang,
        source: payload,
        ...(!outputOnly.value
          ? { standard: standard.value, optimization: optimization.value }
          : {}),
      }),
    })
    const b = await r.json().catch(() => ({}))
    if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
    if (run === attempt && slug === props.problem.slug && seq === fileSeq)
      location.href = `/submissions/${encodeURIComponent(b.submission.id)}`
  } catch (e) {
    if (run === attempt && slug === props.problem.slug)
      error.value = (e as Error).message
  } finally {
    if (run === attempt) submitting.value = false
  }
}
watch(
  [outputOnly, draftKey],
  () => {
    if (outputOnly.value && viewer.value)
      try {
        answer.value = sessionStorage.getItem(draftKey.value) || ''
      } catch {}
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  attempt++
  fileSeq++
})
</script>
<template>
  <div class="inline-submit">
    <template v-if="!outputOnly">
      <label
        >版本<select v-model="standard" :disabled="submitting">
          <option v-for="x in standards" :key="x" :value="x">
            {{ x.replace('c++', 'C++') }}
          </option>
        </select></label
      >
      <label
        >优化<select v-model="optimization" :disabled="submitting">
          <option v-for="x in optimizations" :key="x">{{ x }}</option>
        </select></label
      >
      <a
        v-if="!viewer"
        class="primary sign-in"
        :href="signInUrl(route.fullPath)"
        target="_top"
        >登录后提交</a
      >
      <button
        v-else
        class="primary"
        :disabled="submitting || problem.hasTestdata === false"
        @click="input?.click()"
      >
        {{ submitting ? '提交中…' : '提交评测' }}
      </button>
      <input ref="input" type="file" accept=".cpp" hidden @change="choose" />
    </template>
    <template v-else>
      <template v-if="!viewer"
        ><a
          class="primary sign-in"
          :href="signInUrl(route.fullPath)"
          target="_top"
          >登录后提交</a
        ></template
      >
      <template v-else
        ><label class="answer-label"
          >答案<textarea
            v-model="answer"
            :disabled="submitting"
            placeholder="单个测试点填写答案；多个测试点填写 JSON 字符串数组"
            @input="saveDraft"
          /></label
        ><button
          class="primary"
          :disabled="
            submitting || !answer.trim() || problem.hasTestdata === false
          "
          @click="send(answer)"
        >
          {{ submitting ? '提交中…' : '提交评测' }}
        </button></template
      >
    </template>
    <span v-if="error" role="alert">{{ error }}</span>
  </div>
</template>
<style scoped>
.inline-submit {
  display: flex;
  align-items: end;
  gap: 8px;
  flex-wrap: wrap;
}
.inline-submit label {
  display: grid;
  gap: 4px;
  color: var(--muted);
  font-size: 14px;
}
.inline-submit select {
  appearance: none;
  padding: 8px 26px 8px 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background-color: var(--surface);
  color: var(--text);
  background-image:
    linear-gradient(45deg, transparent 50%, currentColor 50%),
    linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position:
    calc(100% - 12px) 50%,
    calc(100% - 8px) 50%;
  background-size: 4px 4px;
  background-repeat: no-repeat;
}
.sign-in {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}
.sign-in {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}
.answer-label {
  flex-basis: 100%;
}
.answer-label textarea {
  width: 100%;
  min-height: 100px;
  box-sizing: border-box;
  padding: 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-muted);
  color: var(--text);
}
.inline-submit span {
  flex-basis: 100%;
  color: var(--danger, #b42318);
}
@media (max-width: 600px) {
  .inline-submit {
    align-items: stretch;
  }
}
</style>
