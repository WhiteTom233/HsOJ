<script setup lang="ts">
import { computed, ref } from 'vue'
import { testdataFileBytes } from '../../shared/contracts/testdata'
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
import { testdataFileBlob } from '../sites/testdata-transfer'
import FileManager from '../features/file-manager/FileManager.vue'
import {
  getFileManagerClipboard,
  clearFileManagerClipboard,
} from '../features/file-manager/clipboard'
import {
  fileEntries,
  expandPaths,
  applyFileOperation,
  joinPath,
} from '../sites/problem-file-tree'
import type { FileManagerEntry } from '../features/file-manager/types'
const recognition = ref<ReturnType<typeof recognizeTestdata> | null>(null)
const stagedFiles = ref<TestdataFile[] | null>(null)
const skipped = ref(0)
const importing = ref(false)
const pending = computed(
  () =>
    importing.value ||
    !!stagedFiles.value ||
    Boolean(preview.value && preview.value.content !== editorOriginal.value),
)
defineExpose({ pending })
const skippedPaths = ref<string[]>([])
const editorOriginal = ref<string | null>(null)

const props = defineProps<{ modelValue: Testdata; limits: TestdataLimits }>()
const emit = defineEmits<{
  'update:modelValue': [value: Testdata]
  'update:limits': [value: TestdataLimits]
}>()
const testdata = computed(() => props.modelValue)
const selected = ref<string[]>([]),
  currentFolder = ref(''),
  error = ref(''),
  preview = ref<TestdataFile | null>(null),
  dragging = ref(false)
const testdataSpace = `testdata-${Math.random().toString(36).slice(2)}`
const entries = computed(() => fileEntries(testdata.value, currentFolder.value))
const managerActions = computed(() => [
  { key: 'mkdir', label: '新建文件夹' },
  { key: 'new-file', label: '新建文本测试文件' },
  { key: 'upload', label: '上传文件' },
  { key: 'upload-folder', label: '上传文件夹' },
  { key: 'upload-zip', label: '导入 ZIP' },
  { key: 'paste', label: '粘贴' },
])
function actionsForEntry(entry: FileManagerEntry | null) {
  if (!entry) return managerActions.value
  return [
    { key: 'open', label: '打开/编辑' },
    { key: 'copy', label: '复制' },
    { key: 'cut', label: '剪切' },
    { key: 'download', label: '下载' },
    { key: 'move', label: '移动到…' },
    { key: 'rename', label: '重命名' },
    { key: 'properties', label: '属性/引用' },
    { key: 'import', label: '识别导入' },
    { key: 'delete', label: '永久删除' },
  ]
}
function performOperation(
  op: Parameters<typeof applyFileOperation>[1],
): boolean {
  try {
    emit('update:modelValue', applyFileOperation(testdata.value, op))
    error.value = ''
    selected.value = []
    return true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '文件操作失败'
    return false
  }
}
function pathsOf(items: FileManagerEntry[]) {
  return expandPaths(
    testdata.value,
    items.map((item) => item.id),
  )
}
function onManagerAction(key: string, items: FileManagerEntry[]) {
  const rowPaths = items.map((item) => item.path)
  const paths = pathsOf(items)
  if (key === 'open') {
    if (items[0]?.kind === 'directory') {
      currentFolder.value = items[0].path
      selected.value = []
      return
    }
    const f = testdata.value.files.find((x) => x.path === paths[0])
    if (f) void openFile(f)
    return
  }
  if (key === 'new-file') {
    const name = prompt('文件名')
    if (!name) return
    if (name.includes('/') || !safeTestdataPath(name)) {
      error.value = '文件名无效'
      return
    }
    const path = joinPath(currentFolder.value, name)
    if (
      testdata.value.files.some(
        (f) => f.path.toLowerCase() === path.toLowerCase(),
      ) ||
      entries.value.some((e) => e.path.toLowerCase() === path.toLowerCase())
    ) {
      error.value = '路径已存在'
      return
    }
    const file = { path, content: '', createdAt: new Date().toISOString() }
    emit('update:modelValue', {
      ...testdata.value,
      files: [...testdata.value.files, file],
    })
    selected.value = []
    preview.value = { ...file }
    editorOriginal.value = ''
    return
  }
  if (key === 'mkdir') {
    const name = prompt('文件夹名')
    if (name)
      performOperation({
        type: 'mkdir',
        path: joinPath(currentFolder.value, name),
      })
    return
  }
  if (key === 'rename') {
    const path = rowPaths[0]
    if (!path) return
    const name = prompt('新名称', path.split('/').pop())
    if (name) {
      const succeeded = performOperation({
        type: 'rename',
        path,
        to: joinPath(
          path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
          name,
        ),
      })
      if (
        succeeded &&
        preview.value &&
        (preview.value.path === path ||
          preview.value.path.startsWith(path + '/'))
      ) {
        preview.value = null
        editorOriginal.value = null
      }
    }
    return
  }
  if (key === 'delete') {
    if (!confirm(`永久删除所选 ${rowPaths.length} 项？`)) return
    performOperation({ type: 'delete', paths: rowPaths })
    if (preview.value && paths.includes(preview.value.path)) {
      preview.value = null
      editorOriginal.value = null
    }
    return
  }
  if (key === 'download') {
    void download(paths)
    return
  }
  if (key === 'import') {
    selected.value = paths
    recognizeSelected()
    return
  }
  if (key === 'move') {
    const directory = prompt('目标文件夹路径', currentFolder.value)
    if (directory !== null) {
      performOperation({ type: 'move', paths: rowPaths, directory })
      if (preview.value && paths.includes(preview.value.path)) {
        preview.value = null
        editorOriginal.value = null
      }
    }
    return
  }
  if (key === 'properties') {
    error.value = `${paths[0] || '所选项目'} · ${paths.length} 个文件 · ${paths.reduce((n, p) => n + (refs.value[p] || 0), 0)} 个引用`
    return
  }
  if (key === 'paste') {
    const clip = getFileManagerClipboard()
    if (!clip) return
    if (clip.space !== testdataSpace) {
      error.value = '剪贴板不属于当前测试数据'
      return
    }
    const succeeded = performOperation({
      type: clip.mode === 'cut' ? 'move' : 'copy',
      paths: clip.entries.map((e) => e.path),
      directory: currentFolder.value,
    })
    if (succeeded && clip.mode === 'cut')
      clearFileManagerClipboard(clip.space, clip.nonce)
    return
  }
  if (key === 'upload' || key === 'upload-folder' || key === 'upload-zip')
    document.getElementById(`testdata-${key}`)?.click()
}
function managerDrag(event: DragEvent, items: FileManagerEntry[]) {
  const paths = pathsOf(items)
  event.dataTransfer?.setData('application/x-hsoj-paths', JSON.stringify(paths))
  event.dataTransfer?.setData('text/plain', paths.join('\n'))
}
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
    testdata.value.files.map((f) => {
      if (f.path !== path) return f
      const { localBlob: _localBlob, chunks: _chunks, ...rest } = f
      return { ...rest, content }
    }),
  )
  preview.value = null
  editorOriginal.value = null
}
async function openFile(file: TestdataFile) {
  if (testdataFileBytes(file) > 10 * 1024 * 1024) {
    error.value = '文件较大，无法在线预览；请使用下载操作获取完整文件。'
    return
  }
  try {
    const blob = await testdataFileBlob(file)
    const content = await blob.text()
    preview.value = { ...file, content }
    editorOriginal.value = content
    error.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法打开文件'
  }
}
function recognizeAndSelect() {
  selected.value = expandPaths(testdata.value, selected.value)
  recognizeSelected()
}
async function importFiles(input: FileList | File[]) {
  error.value = ''
  importing.value = true
  try {
    const files = Array.from(input)
    const skippedEntries: string[] = []
    const parsed = await readImportFiles(files, (path) =>
      skippedEntries.push(path),
    )
    const accepted = parsed.map((file) => ({
      ...file,
      path: joinPath(currentFolder.value, file.path),
      createdAt: new Date().toISOString(),
    }))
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
    (total, file) => total + testdataFileBytes(file),
    0,
  )
  if (combinedBytes > MAX_TESTDATA_BYTES) {
    error.value = '文件总大小超过 1 GiB 限制'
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
    (total, file) => total + testdataFileBytes(file),
    0,
  )
  if (combinedBytes > MAX_TESTDATA_BYTES) {
    error.value = '文件总大小超过 1 GiB 限制'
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

async function download(paths: string[]) {
  if (paths.length > 1) {
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    for (const path of paths) {
      const file = testdata.value.files.find((f) => f.path === path)
      if (file) zip.file(file.path, await testdataFileBlob(file))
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
    a.href = URL.createObjectURL(await testdataFileBlob(file))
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
</script>

<template>
  <section
    class="files-pane"
    @drop.prevent="onDrop"
    @dragover.prevent="dragging = true"
    @dragleave="dragging = false"
  >
    <header>
      <strong>测试数据文件</strong
      ><span>{{ testdata.files.length }} / {{ MAX_TESTDATA_FILES }}</span
      ><button type="button" @click="onManagerAction('new-file', [])">
        新建</button
      ><label class="button"
        >上传文件<input
          id="testdata-upload"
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
          id="testdata-upload-folder"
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
          id="testdata-upload-zip"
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
        @click="download(expandPaths(testdata, selected))"
      >
        下载所选</button
      ><button
        type="button"
        :disabled="!selected.length"
        @click="
          onManagerAction(
            'delete',
            entries.filter((e) => selected.includes(e.id)),
          )
        "
      >
        删除所选</button
      ><button
        type="button"
        :disabled="!testdata.files.length || !!stagedFiles"
        @click="recognizeAndSelect"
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
      <span>总大小限制：1 GiB；最多 {{ MAX_TESTDATA_FILES }} 个文件</span>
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
      <FileManager
        :entries="entries"
        :directory="currentFolder"
        :space="testdataSpace"
        density="compact"
        :draggable="true"
        :selected-ids="selected"
        :actions-for-entry="actionsForEntry"
        :empty-actions="managerActions"
        configurable-columns
        :initial-columns="[]"
        @update:selected-ids="selected = $event"
        @navigate="currentFolder = $event"
        @action="onManagerAction"
        @dragstart="managerDrag"
      >
        <template #references="{ entry }">{{ refs[entry.path] || 0 }}</template>
      </FileManager>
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
  border: 1px solid var(--border);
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
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  padding: 12px;
  color: var(--text);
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
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  padding: 5px 8px;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.button input {
  display: none;
}
.file-layout {
  display: block;
  min-width: 0;
  width: 100%;
  min-height: 190px;
  margin-top: 10px;
  border-top: 1px solid var(--border);
}
.files-pane {
  min-width: 0;
  padding: 8px;
}
.error {
  color: #b42318;
}
.drop-hint {
  padding: 12px;
  text-align: center;
  background: var(--primary-soft);
  border: 1px dashed var(--primary);
}
.files-pane header button:disabled {
  opacity: 0.5;
}
</style>

<style scoped>
.editor textarea {
  width: 100%;
  min-height: 220px;
  font: 13px/1.5 monospace;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
}
</style>
