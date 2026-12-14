<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  Testdata,
  TestdataFile,
  TestdataLimits,
} from '../../shared/contracts/testdata'
import {
  MAX_TESTDATA_FILES,
  MAX_TESTDATA_BYTES,
  readImportFiles,
  naturalPathSort,
  safeTestdataPath,
} from '../sites/testdata'
import { recognizeTestdata } from '../sites/testdata-import'
const recognition = ref<ReturnType<typeof recognizeTestdata> | null>(null)
const stagedFiles = ref<TestdataFile[] | null>(null)
const skipped = ref(0)
const importing = ref(false)
const pending = computed(
  () =>
    importing.value ||
    !!stagedFiles.value ||
    Boolean(
      preview.value &&
      testdata.value.files.find((f) => f.path === preview.value!.path)
        ?.content !== preview.value.content,
    ),
)
defineExpose({ pending })
const skippedPaths = ref<string[]>([])

const props = defineProps<{ modelValue: Testdata; limits: TestdataLimits }>()
const emit = defineEmits<{
  'update:modelValue': [value: Testdata]
  'update:limits': [value: TestdataLimits]
}>()
const testdata = computed(() => props.modelValue)
const folders = computed(() =>
  [
    ...new Set(
      testdata.value.files.flatMap((f) => {
        const parts = f.path.split('/')
        return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
      }),
    ),
  ].sort(naturalPathSort),
)
const selected = ref<string[]>([]),
  currentFolder = ref(''),
  error = ref(''),
  preview = ref<TestdataFile | null>(null),
  dragging = ref(false)
const rows = computed(() =>
  testdata.value.files
    .filter((f) =>
      f.path.includes('/')
        ? f.path.slice(0, f.path.lastIndexOf('/')) === currentFolder.value
        : currentFolder.value === '',
    )
    .sort((a, b) => naturalPathSort(a.path, b.path)),
)
const refs = computed(() => {
  const result: Record<string, number> = {}
  for (const group of testdata.value.groups)
    for (const c of group.cases)
      for (const p of [c.input, c.output])
        if (p) result[p] = (result[p] || 0) + 1
  return result
})
function update(
  files: TestdataFile[],
  groups = testdata.value.groups,
  subtasks = testdata.value.subtasks,
) {
  emit('update:modelValue', { ...testdata.value, files, groups, subtasks })
}
function replace(path: string, content: string) {
  update(
    testdata.value.files.map((f) => (f.path === path ? { ...f, content } : f)),
  )
  preview.value = null
}
function rename(path: string) {
  const next = prompt('新文件路径', path)
  if (!next || next === path) return
  const extension = /\.(in|out|ans)$/i.exec(path)?.[1]?.toLowerCase()
  if (
    extension &&
    /\.(in|out|ans)$/i.exec(next)?.[1]?.toLowerCase() !== extension
  ) {
    error.value = '不能在重命名时更改 .in、.out 或 .ans 文件类型'
    return
  }
  if (
    !safeTestdataPath(next) ||
    testdata.value.files.some(
      (f) => f.path.toLowerCase() === next.toLowerCase(),
    )
  ) {
    error.value = '路径不安全或已存在'
    return
  }
  update(
    testdata.value.files.map((f) =>
      f.path === path ? { ...f, path: next } : f,
    ),
    testdata.value.groups.map((g) => ({
      ...g,
      cases: g.cases.map((c) => ({
        ...c,
        input: c.input === path ? next : c.input,
        output: c.output === path ? next : c.output,
      })),
    })),
  )
}
function remove(paths: string[]) {
  if (!paths.length) return
  const referenced = paths.filter((p) => refs.value[p])
  if (
    !confirm(
      `永久删除 ${paths.length} 个文件？${referenced.length ? `其中 ${referenced.length} 个仍被测试组引用，相关引用也会删除。` : ''}`,
    )
  )
    return
  const set = new Set(paths)
  update(
    testdata.value.files.filter((f) => !set.has(f.path)),
    testdata.value.groups.map((g) => ({
      ...g,
      cases: g.cases.filter((c) => !set.has(c.input) && !set.has(c.output)),
    })),
  )
  selected.value = []
  preview.value = null
}
async function importFiles(input: FileList | File[]) {
  error.value = ''
  importing.value = true
  try {
    const files = Array.from(input)
    const skippedEntries: string[] = []
    const accepted = await readImportFiles(files, (path) =>
      skippedEntries.push(path),
    )
    if (!accepted.length) throw Error('没有找到可导入的数据或配置文件')
    const existing = new Set(
      testdata.value.files.map((f) => f.path.toLowerCase()),
    )
    const duplicates = accepted.filter((f) =>
      existing.has(f.path.toLowerCase()),
    )
    if (duplicates.length)
      throw Error(
        `以下路径已存在，请先重命名或删除后再导入：${duplicates
          .slice(0, 5)
          .map((f) => f.path)
          .join('、')}`,
      )
    if (testdata.value.files.length + accepted.length > MAX_TESTDATA_FILES)
      throw Error('文件数量超过 1100')
    const selectedPaths = new Set(
      files.map(
        (f) =>
          (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
          f.name,
      ),
    )
    const explicitlySelected = accepted.filter((f) => selectedPaths.has(f.path))
    recognition.value = recognizeTestdata(
      explicitlySelected.length ? explicitlySelected : accepted,
      props.limits,
    )
    stagedFiles.value = accepted
    skippedPaths.value = skippedEntries
    skipped.value = skippedEntries.length
  } catch (e) {
    error.value = e instanceof Error ? e.message : '导入失败'
  } finally {
    importing.value = false
  }
}
function cancelImport() {
  stagedFiles.value = null
  recognition.value = null
  skipped.value = 0
  skippedPaths.value = []
}
function applyImport() {
  if (!stagedFiles.value || !recognition.value) return
  if (!recognition.value.groups.some((group) => group.cases.length)) {
    error.value = '没有识别到可导入的测试用例'
    return
  }
  if (
    testdata.value.files.length + stagedFiles.value.length >
    MAX_TESTDATA_FILES
  ) {
    error.value = '文件数量超过 1100'
    return
  }
  const combinedBytes = [...testdata.value.files, ...stagedFiles.value].reduce(
    (total, file) => total + new TextEncoder().encode(file.content).byteLength,
    0,
  )
  if (combinedBytes > MAX_TESTDATA_BYTES) {
    error.value = '文件总大小超过 8 MiB 限制'
    return
  }
  const changed = new Map(stagedFiles.value.map((f) => [f.path, f.content]))
  update(
    [
      ...testdata.value.files.filter((f) => !changed.has(f.path)),
      ...stagedFiles.value,
    ].sort((a, b) => naturalPathSort(a.path, b.path)),
    recognition.value.groups,
    recognition.value.subtasks,
  )
  emit('update:limits', recognition.value.limits)
  cancelImport()
}
function addStagedFiles() {
  if (!stagedFiles.value) return
  if (
    testdata.value.files.length + stagedFiles.value.length >
    MAX_TESTDATA_FILES
  ) {
    error.value = '文件数量超过 1100'
    return
  }
  const paths = new Set(
    testdata.value.files.map((file) => file.path.toLowerCase()),
  )
  const duplicate = stagedFiles.value.find((file) =>
    paths.has(file.path.toLowerCase()),
  )
  if (duplicate) {
    error.value = `路径已存在：${duplicate.path}`
    return
  }
  const combinedBytes = [...testdata.value.files, ...stagedFiles.value].reduce(
    (total, file) => total + new TextEncoder().encode(file.content).byteLength,
    0,
  )
  if (combinedBytes > MAX_TESTDATA_BYTES) {
    error.value = '文件总大小超过 8 MiB 限制'
    return
  }
  update(
    [...testdata.value.files, ...stagedFiles.value].sort((a, b) =>
      naturalPathSort(a.path, b.path),
    ),
  )
  cancelImport()
}
function recognizeSelected() {
  const paths = selected.value.length ? new Set(selected.value) : null
  const files = testdata.value.files.filter(
    (f) =>
      !paths ||
      paths.has(f.path) ||
      /(?:^|\/)(?:config|task|problem)\.(?:ini|cfg|conf|yaml|yml|json)$/i.test(
        f.path,
      ),
  )
  if (!files.length) {
    error.value = '没有可识别的文件'
    return
  }
  recognition.value = recognizeTestdata(files, props.limits)
  stagedFiles.value = []
  skipped.value = 0
}

function createFile() {
  const path = prompt('文件路径')
  if (!path) return
  if (
    !safeTestdataPath(path) ||
    testdata.value.files.some(
      (f) => f.path.toLowerCase() === path.toLowerCase(),
    )
  ) {
    error.value = '路径不安全或已存在'
    return
  }
  update(
    [...testdata.value.files, { path, content: '' }].sort((a, b) =>
      naturalPathSort(a.path, b.path),
    ),
  )
}
async function download(paths: string[]) {
  if (paths.length > 1) {
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    for (const path of paths) {
      const file = testdata.value.files.find((f) => f.path === path)
      if (file) zip.file(file.path, file.content)
    }
    const blob = await zip.generateAsync({ type: 'blob' })
    const a = window.document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'testdata.zip'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    return
  }
  for (const path of paths) {
    const file = testdata.value.files.find((f) => f.path === path)
    if (!file) continue
    const a = window.document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([file.content], { type: 'text/plain;charset=utf-8' }),
    )
    a.download = path.split('/').pop() || path
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
}
function onDrop(e: DragEvent) {
  dragging.value = false
  const raw = e.dataTransfer?.getData('application/x-hsoj-paths')
  if (raw) {
    try {
      const paths = JSON.parse(raw) as string[]
      selected.value = paths.filter((p) =>
        testdata.value.files.some((f) => f.path === p),
      )
      return
    } catch {}
  }
  if (e.dataTransfer?.files.length) void importFiles(e.dataTransfer.files)
}
function dragPaths(event: DragEvent, paths: string[]) {
  event.dataTransfer?.setData('application/x-hsoj-paths', JSON.stringify(paths))
  event.dataTransfer?.setData('text/plain', paths.join('\n'))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy'
}
</script>

<template>
  <section
    class="files-pane"
    @dragover.prevent="dragging = true"
    @dragleave="dragging = false"
    @drop.prevent="onDrop"
  >
    <header>
      <strong>测试数据文件</strong
      ><span>{{ testdata.files.length }} / {{ MAX_TESTDATA_FILES }}</span
      ><button type="button" @click="createFile">新建</button
      ><label class="button"
        >上传文件<input
          type="file"
          multiple
          @change="
            (e) => {
              const t = e.target as HTMLInputElement
              if (t.files) void importFiles(t.files)
              t.value = ''
            }
          " /></label
      ><label class="button"
        >上传文件夹<input
          type="file"
          multiple
          webkitdirectory
          @change="
            (e) => {
              const t = e.target as HTMLInputElement
              if (t.files) void importFiles(t.files)
              t.value = ''
            }
          " /></label
      ><label class="button"
        >导入 ZIP<input
          type="file"
          accept=".zip,application/zip"
          multiple
          @change="
            (e) => {
              const t = e.target as HTMLInputElement
              if (t.files) void importFiles(t.files)
              t.value = ''
            }
          " /></label
      ><button
        type="button"
        :disabled="!selected.length"
        @click="download(selected)"
      >
        下载所选</button
      ><button
        type="button"
        :disabled="!selected.length"
        @click="remove(selected)"
      >
        删除所选</button
      ><button
        type="button"
        :disabled="!testdata.files.length || !!stagedFiles"
        @click="recognizeSelected"
      >
        批量识别导入
      </button>
    </header>
    <p v-if="error" class="error">{{ error }}</p>
    <aside
      v-if="recognition && stagedFiles"
      class="import-review"
      aria-live="polite"
    >
      <strong>批量识别导入预览：{{ recognition.format }}</strong>
      <span
        >{{ stagedFiles.length }} 个文件，识别到
        {{ recognition.groups.reduce((n, g) => n + g.cases.length, 0) }}
        个用例，{{ recognition.groups.length }} 个分组</span
      >
      <span v-if="skipped">已跳过 {{ skipped }} 个不支持的文件类型</span>
      <ul class="recognized-groups" v-if="recognition.groups.length">
        <li v-for="group in recognition.groups" :key="group.name">
          {{ group.name }}：{{ group.cases.length }} 组用例（{{ group.score }}
          分）
        </li>
      </ul>
      <span>总大小限制：8 MiB；最多 {{ MAX_TESTDATA_FILES }} 个文件</span>
      <ul v-if="recognition.warnings.length">
        <li v-for="warning in recognition.warnings" :key="warning">
          {{ warning }}
        </li>
      </ul>
      <p v-if="recognition.groups.some((g) => g.cases.length)">
        确认将替换当前全部测试分组；文件不会覆盖已有同名文件。
      </p>
      <p v-else class="error">未识别到用例，无法应用分组。</p>
      <button type="button" @click="cancelImport">取消</button>
      <button
        type="button"
        @click="addStagedFiles"
        :disabled="!stagedFiles.length"
      >
        仅加入文件
      </button>
      <button
        type="button"
        class="primary"
        @click="applyImport"
        :disabled="!recognition.groups.some((g) => g.cases.length)"
      >
        确认导入并替换分组
      </button>
    </aside>
    <div v-if="dragging" class="drop-hint">拖放文件或文件夹到此处</div>
    <div class="file-layout">
      <nav>
        <button
          type="button"
          :class="{ active: !currentFolder }"
          @click="currentFolder = ''"
        >
          全部文件</button
        ><button
          type="button"
          v-for="folder in folders"
          :key="folder"
          :class="{ active: currentFolder === folder }"
          draggable="true"
          @dragstart="
            dragPaths(
              $event,
              testdata.files
                .filter((f) => f.path.startsWith(folder + '/'))
                .map((f) => f.path),
            )
          "
          @click="currentFolder = folder"
        >
          📁 {{ folder }}
        </button>
      </nav>
      <div class="file-list">
        <div
          v-for="file in rows"
          :key="file.path"
          class="file-row"
          draggable="true"
          @dragstart="
            dragPaths(
              $event,
              selected.includes(file.path) ? selected : [file.path],
            )
          "
        >
          <input v-model="selected" type="checkbox" :value="file.path" /><button
            type="button"
            class="filename"
            @click="preview = { ...file }"
          >
            {{ file.path.split('/').pop() }}</button
          ><small>{{ refs[file.path] || 0 }} 引用</small
          ><button type="button" @click="rename(file.path)">重命名</button
          ><button type="button" @click="remove([file.path])">删除</button>
        </div>
        <p v-if="!rows.length" class="muted">此目录没有文件</p>
      </div>
    </div>
    <div v-if="preview" class="editor">
      <div>
        <strong>{{ preview.path }}</strong><button
          type="button"
          @click="preview = null"
        >
          关闭</button
        ><button type="button" @click="replace(preview.path, preview.content)">
          保存
        </button>
      </div>
      <textarea v-model="preview.content" spellcheck="false" />
    </div>
  </section>
</template>

<style scoped>
.import-review {
  display: grid;
  gap: 5px;
  margin: 8px 0;
  padding: 8px;
  border: 1px solid #e5e8eb;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.recognized-groups {
  margin: 0;
  padding-left: 18px;
  max-height: 72px;
  overflow: auto;
}
.import-review button {
  width: fit-content;
}
.files-pane {
  border: 1px solid #d7dce2;
  border-radius: 6px;
  background: #fff;
  padding: 12px;
  color: #263238;
}
.files-pane header,
.editor > div {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.files-pane header strong {
  margin-right: auto;
}
.files-pane button,
.button {
  border: 1px solid #cbd2d9;
  border-radius: 4px;
  background: #fff;
  padding: 5px 8px;
  color: #263238;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.button input {
  display: none;
}
.file-layout {
  display: grid;
  grid-template-columns: minmax(70px, 30%) minmax(0, 1fr);
  min-height: 190px;
  margin-top: 10px;
  border-top: 1px solid #e5e8eb;
}
.files-pane {
  min-width: 0;
  padding: 8px;
}
.file-list,
nav {
  min-width: 0;
  padding: 5px;
}
.file-row {
  flex-wrap: wrap;
  gap: 4px;
  font-size: 12px;
}
.filename {
  min-width: 0;
  overflow-wrap: anywhere;
}
nav {
  padding: 8px;
  border-right: 1px solid #e5e8eb;
}
nav button {
  display: block;
  width: 100%;
  text-align: left;
  border: 0;
}
.active {
  background: #edf3f8 !important;
}
.file-list {
  padding: 8px;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px;
  border-bottom: 1px solid #f0f1f2;
}
.filename {
  border: 0 !important;
  margin-right: auto;
}
.file-row small,
.muted {
  color: #68737d;
}
.editor {
  border-top: 1px solid #ddd;
  padding-top: 8px;
}
.editor textarea {
  width: 100%;
  height: 230px;
  margin-top: 8px;
  resize: vertical;
  font: 13px/1.5 monospace;
}
.error {
  color: #b42318;
}
.drop-hint {
  padding: 12px;
  text-align: center;
  background: #edf5ff;
  border: 1px dashed #4685c4;
}
.files-pane header button:disabled {
  opacity: 0.5;
}
</style>
