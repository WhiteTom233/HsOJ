<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import TestdataFiles from './TestdataFiles.vue'
import { pairPaths } from '../sites/testdata'
import { testdataFileBytes } from '../../shared/contracts/testdata'
import { testdataFileBlob } from '../sites/testdata-transfer'
import { isTestdataPath } from '../../shared/contracts/testdata'
import type {
  Testdata,
  TestdataCase,
  TestdataGroup,
  TestdataLimits,
} from '../../shared/contracts/testdata'

const model = defineModel<Testdata>({ required: true })
const filesPane = ref<InstanceType<typeof TestdataFiles> | null>(null)
defineExpose({
  hasPending: () =>
    Boolean(
      filesPane.value?.pending ||
      (editing.value &&
        (editing.value.input !== editing.value.beforeInput ||
          editing.value.output !== editing.value.beforeOutput)),
    ),
})
const limits = defineModel<TestdataLimits>('limits', { required: true })
const status = ref('')
const expanded = ref<Set<string>>(
  new Set(model.value.groups[0] ? [model.value.groups[0].id] : []),
)
const editing = ref<{
  groupId: string
  index: number
  inputPath: string
  outputPath: string
  input: string
  output: string
  beforeInput: string
  beforeOutput: string
} | null>(null)
const previewLimit = 10 * 1024 * 1024
const selected = ref(new Set<string>())
const batchTime = ref<number | undefined>(),
  batchMemory = ref<number | undefined>()
const split = ref(34),
  resizing = ref(false)
const splitEl = ref<HTMLElement | null>(null)
function resizeMove(event: PointerEvent) {
  if (!resizing.value || !splitEl.value) return
  const box = splitEl.value.getBoundingClientRect()
  split.value = Math.max(
    22,
    Math.min(58, ((event.clientX - box.left) / box.width) * 100),
  )
}
function stopResize() {
  resizing.value = false
}
onMounted(() => {
  window.addEventListener('pointermove', resizeMove)
  window.addEventListener('pointerup', stopResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', resizeMove)
  window.removeEventListener('pointerup', stopResize)
})
const fileBytes = (path: string) => {
  const file = model.value.files.find((item) => item.path === path)
  return file ? testdataFileBytes(file) : 0
}
watch(
  () => {
    const draft = editing.value
    return draft
      ? [
          Boolean(model.value.files.find((f) => f.path === draft.inputPath)),
          Boolean(model.value.files.find((f) => f.path === draft.outputPath)),
          Boolean(
            model.value.groups.find((g) => g.id === draft.groupId)?.cases[
              draft.index
            ],
          ),
        ]
      : null
  },
  (present) => {
    if (editing.value && present?.some((value) => !value)) {
      editing.value = null
      status.value = '关联文件或测试点已在文件树中移除，已关闭编辑器'
    }
  },
)
watch(
  () => model.value.groups,
  (groups) => {
    selected.value.clear()
    editing.value = null
    expanded.value = new Set(groups[0] ? [groups[0].id] : [])
  },
)

const totalCases = computed(() =>
  model.value.groups.reduce((n, g) => n + g.cases.length, 0),
)
const totalScore = computed(() =>
  model.value.groups.reduce((n, g) => n + Number(g.score || 0), 0),
)

function id() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `g-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
}
function addGroup() {
  if (model.value.groups.length >= 100) {
    status.value = '分组数量已达上限'
    return
  }
  const n = model.value.groups.length + 1
  model.value.groups.push({
    id: id(),
    name: `测试点 ${n}`,
    score: Math.max(0, 100 - totalScore.value),
    mode: 'sum',
    dependsOn: [],
    cases: [],
  })
  expanded.value.add(model.value.groups.at(-1)!.id)
}
function removeGroup(g: TestdataGroup) {
  if (
    !confirm(
      `永久删除“${g.name}”及其 ${g.cases.length} 个测试点？关联文件仍保留在左侧文件树中，可在那里单独删除。`,
    )
  )
    return
  if (editing.value?.groupId === g.id) finishEdit(false)
  model.value.groups = model.value.groups.filter((x) => x.id !== g.id)
  if (!model.value.groups.length) {
    model.value.groups = [
      {
        id: id(),
        name: '测试点',
        score: 100,
        mode: 'sum',
        dependsOn: [],
        cases: [],
      },
    ]
    expanded.value = new Set([model.value.groups[0]!.id])
  }
  model.value.groups.forEach((x) => {
    x.dependsOn = x.dependsOn.filter((dep) => dep !== g.id)
  })
  selected.value.clear()
  status.value = `已删除分组“${g.name}”`
}
function addCases(g: TestdataGroup, cases: TestdataCase[]) {
  const remaining = 500 - totalCases.value
  if (remaining <= 0) {
    status.value = '测试点数量已达上限 500'
    return
  }
  const additions = cases.filter((c) => c.input && c.output).slice(0, remaining)
  g.cases.push(...additions)
  status.value =
    additions.length < cases.length
      ? `已加入 ${additions.length} 个完整测试点；未配对文件请到文件树补齐`
      : `已加入 ${additions.length} 个测试点`
}
function onDrop(event: DragEvent, g: TestdataGroup) {
  const raw = event.dataTransfer?.getData('application/x-hsoj-paths')
  if (!raw) return
  event.preventDefault()
  try {
    const paths = JSON.parse(raw)
    if (Array.isArray(paths) && paths.every((x) => typeof x === 'string')) {
      const expandedPaths =
        paths.length === 1
          ? (() => {
              const path = paths[0]!
              const stem = path.replace(/\.(in|out|ans)$/i, '').toLowerCase()
              return [
                ...new Set([
                  ...paths,
                  ...model.value.files
                    .map((f) => f.path)
                    .filter(
                      (p) =>
                        p.replace(/\.(in|out|ans)$/i, '').toLowerCase() ===
                        stem,
                    ),
                ]),
              ]
            })()
          : paths
      addCases(g, pairPaths(expandedPaths))
    }
  } catch {
    status.value = '无法读取拖入的文件路径'
  }
}
function onCaseFileDrop(
  event: DragEvent,
  g: TestdataGroup,
  i: number,
  kind: 'input' | 'output',
) {
  event.preventDefault()
  event.stopPropagation()
  try {
    const raw = event.dataTransfer?.getData('application/x-hsoj-paths')
    const paths = raw ? (JSON.parse(raw) as string[]) : []
    const path = paths.find((p) =>
      kind === 'input' ? /\.in$/i.test(p) : /\.(out|ans)$/i.test(p),
    )
    if (path) replacePath(g, i, kind, path)
  } catch {
    status.value = '无法读取拖入的文件路径'
  }
}
async function beginEdit(g: TestdataGroup, index: number) {
  if (editing.value) finishEdit(false)
  const c = g.cases[index]!
  const inputFile = model.value.files.find((f) => f.path === c.input)
  const outputFile = model.value.files.find((f) => f.path === c.output)
  if (!inputFile || !outputFile) return
  if (
    testdataFileBytes(inputFile) > previewLimit ||
    testdataFileBytes(outputFile) > previewLimit
  ) {
    status.value = '单个文件超过 10 MiB，只能下载后编辑，再从文件树替换'
    return
  }
  try {
    const [inputBlob, outputBlob] = await Promise.all([
      testdataFileBlob(inputFile),
      testdataFileBlob(outputFile),
    ])
    const input = await inputBlob.text(),
      output = await outputBlob.text()
    editing.value = {
      groupId: g.id,
      index,
      inputPath: c.input,
      outputPath: c.output,
      input,
      output,
      beforeInput: input,
      beforeOutput: output,
    }
  } catch (error) {
    status.value = `无法载入测试点文件：${(error as Error).message}`
  }
}
function finishEdit(save: boolean) {
  const draft = editing.value
  if (!draft) return
  if (save) {
    for (const [path, text, before] of [
      [draft.inputPath, draft.input, draft.beforeInput],
      [draft.outputPath, draft.output, draft.beforeOutput],
    ] as const) {
      if (text === before) continue
      const file = model.value.files.find((f) => f.path === path)
      if (file) {
        file.content = text
        delete file.chunks
        delete file.localBlob
      }
    }
  }
  editing.value = null
  status.value = save
    ? '测试点内容已更新；保存题目时一并提交'
    : '已放弃本次编辑'
}
function toggleCase(key: string) {
  selected.value.has(key) ? selected.value.delete(key) : selected.value.add(key)
}
function caseKey(g: TestdataGroup, i: number) {
  return `${g.id}:${i}`
}
function deleteSelected() {
  if (!selected.value.size) return
  if (
    !confirm(
      `永久删除选中的 ${selected.value.size} 个测试点？关联文件仍保留在左侧文件树中，可在那里单独删除。`,
    )
  )
    return
  if (editing.value) finishEdit(false)
  for (const g of model.value.groups)
    g.cases = g.cases.filter((_, i) => !selected.value.has(caseKey(g, i)))
  const count = selected.value.size
  selected.value.clear()
  status.value = `已删除 ${count} 个测试点`
}
function clearAll() {
  if (
    !totalCases.value ||
    !confirm(
      `清空全部 ${totalCases.value} 个测试点？关联文件仍保留在左侧文件树中，可在那里单独删除。`,
    )
  )
    return
  if (editing.value) finishEdit(false)
  const first = model.value.groups[0]!
  model.value.groups = [{ ...first, score: 100, cases: [], dependsOn: [] }]
  selected.value.clear()
  status.value = '已清空全部测试点；文件保留在左侧文件树中'
}
function applyCaseLimits() {
  if (!selected.value.size) return
  for (const g of model.value.groups)
    g.cases.forEach((c, i) => {
      if (selected.value.has(caseKey(g, i))) {
        if (batchTime.value) c.timeMs = batchTime.value
        else delete c.timeMs
        if (batchMemory.value) c.memoryMb = batchMemory.value
        else delete c.memoryMb
      }
    })
  status.value = `已应用到 ${selected.value.size} 个测试点；留空表示继承分组或题目限制`
}
function addManualCase(g: TestdataGroup) {
  if (totalCases.value >= 500) {
    status.value = '测试点数量已达上限 500'
    return
  }
  const base = prompt('新测试点文件名（不含扩展名）')?.trim()
  if (!base) return
  const input = `${base}.in`,
    output = `${base}.out`
  if (!isTestdataPath(input) || !isTestdataPath(output)) {
    status.value = '文件名无效，请输入安全的相对路径'
    return
  }
  if (
    model.value.files.some((f) =>
      [input, output].some((p) => f.path.toLowerCase() === p.toLowerCase()),
    )
  ) {
    status.value = '文件路径已存在，请使用其他名称'
    return
  }
  model.value.files.push(
    { path: input, content: '' },
    { path: output, content: '' },
  )
  g.cases.push({ input, output })
  status.value = `已新建 ${input} 和 ${output}`
}
function replacePath(
  g: TestdataGroup,
  i: number,
  kind: 'input' | 'output',
  path: string,
) {
  if (path) {
    g.cases[i]![kind] = path
    if (editing.value?.groupId === g.id && editing.value.index === i) {
      editing.value = null
    }
  }
}
function removeCase(g: TestdataGroup, i: number) {
  if (
    !confirm(
      `永久删除测试点 #${i + 1}？关联文件仍保留在左侧文件树中，可在那里单独删除。`,
    )
  )
    return
  if (editing.value?.groupId === g.id) finishEdit(false)
  g.cases.splice(i, 1)
  selected.value.clear()
  status.value = '测试点已删除；关联文件仍在文件树中'
}
async function downloadSelected() {
  const rows = model.value.groups.flatMap((g) =>
    g.cases.flatMap((c, i) =>
      selected.value.has(caseKey(g, i)) ? [{ g, c, i }] : [],
    ),
  )
  if (!rows.length) return
  try {
    const JSZip = (await import('jszip')).default,
      zip = new JSZip()
    for (const { c } of rows)
      for (const path of [c.input, c.output]) {
        const file = model.value.files.find((f) => f.path === path)
        if (file) zip.file(path, await testdataFileBlob(file))
      }
    const blob = await zip.generateAsync({ type: 'blob' }),
      url = URL.createObjectURL(blob),
      a = document.createElement('a')
    a.href = url
    a.download = 'testdata.zip'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) {
    status.value = `下载测试点失败：${(error as Error).message}`
  }
}
function moveGroup(index: number, delta: number) {
  const next = index + delta
  if (next < 0 || next >= model.value.groups.length) return
  const arr = model.value.groups
  ;[arr[index], arr[next]] = [arr[next]!, arr[index]!]
}
function toggleDep(group: TestdataGroup, dep: string) {
  group.dependsOn = group.dependsOn.includes(dep)
    ? group.dependsOn.filter((x) => x !== dep)
    : [...group.dependsOn, dep]
}
</script>

<template>
  <section class="testdata-workspace" aria-label="测试数据工作台">
    <div class="td-limits">
      <label
        >时间限制
        <span
          ><input
            v-model.number="limits.timeMs"
            type="number"
            min="1"
            step="1"
          />
          ms</span
        ></label
      >
      <label
        >内存限制
        <span
          ><input
            v-model.number="limits.memoryMb"
            type="number"
            min="1"
            step="1"
          />
          MiB</span
        ></label
      >
      <label class="td-check"
        ><input v-model="model.subtasks" type="checkbox" /> 启用子任务</label
      >
    </div>
    <div
      ref="splitEl"
      class="td-split"
      :style="{ '--left-width': `${split}%` }"
    >
      <aside class="td-files">
        <TestdataFiles
          ref="filesPane"
          v-model="model"
          v-model:limits="limits"
        />
      </aside>
      <button
        class="td-divider"
        type="button"
        aria-label="调整面板宽度"
        @pointerdown="resizing = true"
      ></button>
      <section class="td-groups">
        <header class="td-toolbar">
          <div>
            <strong>测试点分组</strong
            ><span class="td-muted"
              >{{ totalCases }} 个测试点 · {{ totalScore }} / 100 分</span
            >
          </div>
          <div class="td-actions">
            <input
              v-model.number="batchTime"
              class="td-batch-limit"
              type="number"
              min="1"
              placeholder="时间 ms（继承）"
              aria-label="所选测试点时间限制"
            />
            <input
              v-model.number="batchMemory"
              class="td-batch-limit"
              type="number"
              min="1"
              placeholder="内存 MiB（继承）"
              aria-label="所选测试点内存限制"
            />
            <button
              class="small-button"
              type="button"
              :disabled="!selected.size"
              @click="applyCaseLimits"
            >
              应用限制
            </button>
            <button
              type="button"
              class="small-button"
              :disabled="!selected.size"
              @click="downloadSelected"
            >
              下载所选
            </button>
            <button
              type="button"
              class="small-button danger"
              :disabled="!selected.size"
              @click="deleteSelected"
            >
              删除所选
            </button>
            <button type="button" class="secondary" @click="addGroup">
              ＋ 新建分组
            </button>
            <button
              type="button"
              class="small-button danger"
              :disabled="!totalCases"
              @click="clearAll"
            >
              清空测试点
            </button>
          </div>
        </header>
        <p v-if="status" class="td-status" role="status">{{ status }}</p>
        <div class="td-group-list">
          <article
            v-for="(group, gi) in model.groups"
            :key="group.id"
            class="td-group"
            @dragover.prevent
            @drop.stop="onDrop($event, group)"
          >
            <header class="td-group-head">
              <button
                class="td-expand"
                type="button"
                :aria-expanded="expanded.has(group.id)"
                @click="
                  expanded.has(group.id)
                    ? expanded.delete(group.id)
                    : expanded.add(group.id)
                "
              >
                {{ expanded.has(group.id) ? '▾' : '▸' }}
              </button>
              <input
                v-model="group.name"
                class="td-name"
                aria-label="分组名称"
              />
              <label class="td-score"
                >分数
                <input
                  v-model.number="group.score"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
              /></label>
              <span class="td-muted">{{ group.cases.length }} 点</span>
              <button
                type="button"
                class="small-button"
                :disabled="gi === 0"
                title="上移分组"
                @click="moveGroup(gi, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="small-button"
                :disabled="gi === model.groups.length - 1"
                title="下移分组"
                @click="moveGroup(gi, 1)"
              >
                ↓
              </button>
              <button
                class="small-button danger"
                type="button"
                @click="removeGroup(group)"
              >
                删除
              </button>
            </header>
            <div v-if="expanded.has(group.id)" class="td-group-body">
              <div class="td-config">
                <label
                  >计分方式
                  <select v-model="group.mode">
                    <option value="sum">总和（sum）</option>
                    <option value="min">最小值（min）</option>
                  </select></label
                >
                <label
                  >时间覆盖（ms）<input
                    :value="group.timeMs ?? ''"
                    type="number"
                    min="1"
                    placeholder="继承题目限制"
                    @input="
                      ($event.target as HTMLInputElement).value
                        ? (group.timeMs = Number(
                            ($event.target as HTMLInputElement).value,
                          ))
                        : delete group.timeMs
                    "
                /></label>
                <label
                  >内存覆盖（MiB）<input
                    :value="group.memoryMb ?? ''"
                    type="number"
                    min="1"
                    placeholder="继承题目限制"
                    @input="
                      ($event.target as HTMLInputElement).value
                        ? (group.memoryMb = Number(
                            ($event.target as HTMLInputElement).value,
                          ))
                        : delete group.memoryMb
                    "
                /></label>
              </div>
              <fieldset v-if="model.subtasks" class="td-deps">
                <legend>依赖分组</legend>
                <label
                  v-for="other in model.groups.filter((x) => x.id !== group.id)"
                  :key="other.id"
                  ><input
                    type="checkbox"
                    :checked="group.dependsOn.includes(other.id)"
                    @change="toggleDep(group, other.id)"
                  />{{ other.name }}</label
                ><span v-if="model.groups.length < 2" class="td-muted"
                  >暂无其他分组</span
                >
              </fieldset>
              <div class="td-case-tools">
                <span class="td-muted"
                  >将左侧文件树中的 .in / .out / .ans 拖到此处以加入</span
                >
                <div>
                  <button
                    class="small-button"
                    type="button"
                    @click="addManualCase(group)"
                  >
                    ＋ 新建测试点
                  </button>
                  <button
                    class="small-button"
                    type="button"
                    :disabled="!group.cases.length"
                    @click="
                      selected = new Set([
                        ...selected,
                        ...group.cases.map((_, i) => caseKey(group, i)),
                      ])
                    "
                  >
                    全选本组
                  </button>
                </div>
              </div>
              <div v-if="!group.cases.length" class="td-empty">
                拖入文件或从文件树选择测试数据
              </div>
              <div
                v-for="(item, ci) in group.cases"
                :key="caseKey(group, ci)"
                class="td-case"
                :class="{
                  editing:
                    editing?.groupId === group.id && editing.index === ci,
                }"
                @dragover.prevent
                @drop.stop="onDrop($event, group)"
              >
                <input
                  type="checkbox"
                  :checked="selected.has(caseKey(group, ci))"
                  :aria-label="`选择测试点 ${ci + 1}`"
                  @change="toggleCase(caseKey(group, ci))"
                />
                <button
                  type="button"
                  class="td-case-title"
                  @click="
                    editing?.groupId === group.id && editing.index === ci
                      ? finishEdit(true)
                      : beginEdit(group, ci)
                  "
                >
                  <b>#{{ ci + 1 }}</b
                  ><span>{{ item.input }}</span
                  ><span>{{ item.output }}</span
                  ><span
                    >{{ fileBytes(item.input) }} /
                    {{ fileBytes(item.output) }} 字节</span
                  >
                </button>
                <template
                  v-if="editing?.groupId === group.id && editing.index === ci"
                  ><div class="td-edit">
                    <label
                      >输入文件<select
                        :value="item.input"
                        @change="
                          replacePath(
                            group,
                            ci,
                            'input',
                            ($event.target as HTMLSelectElement).value,
                          )
                        "
                      >
                        <option
                          v-for="f in model.files.filter((x) =>
                            /\.in$/i.test(x.path),
                          )"
                          :key="f.path"
                          :value="f.path"
                        >
                          {{ f.path }}
                        </option>
                      </select></label
                    ><label
                      >输出文件<select
                        :value="item.output"
                        @change="
                          replacePath(
                            group,
                            ci,
                            'output',
                            ($event.target as HTMLSelectElement).value,
                          )
                        "
                      >
                        <option
                          v-for="f in model.files.filter((x) =>
                            /\.(out|ans)$/i.test(x.path),
                          )"
                          :key="f.path"
                          :value="f.path"
                        >
                          {{ f.path }}
                        </option>
                      </select></label
                    ><label
                      @dragover.prevent
                      @drop="onCaseFileDrop($event, group, ci, 'input')"
                      >输入<textarea
                        v-model="editing.input"
                        spellcheck="false"
                      ></textarea></label
                    ><label
                      @dragover.prevent
                      @drop="onCaseFileDrop($event, group, ci, 'output')"
                      >输出<textarea
                        v-model="editing.output"
                        spellcheck="false"
                      ></textarea></label
                    ><label
                      >时间覆盖（ms）<input
                        :value="item.timeMs ?? ''"
                        type="number"
                        min="1"
                        placeholder="继承分组/题目"
                        @input="
                          ($event.target as HTMLInputElement).value
                            ? (item.timeMs = Number(
                                ($event.target as HTMLInputElement).value,
                              ))
                            : delete item.timeMs
                        " /></label
                    ><label
                      >内存覆盖（MiB）<input
                        :value="item.memoryMb ?? ''"
                        type="number"
                        min="1"
                        placeholder="继承分组/题目"
                        @input="
                          ($event.target as HTMLInputElement).value
                            ? (item.memoryMb = Number(
                                ($event.target as HTMLInputElement).value,
                              ))
                            : delete item.memoryMb
                        "
                    /></label>
                    <div class="td-actions">
                      <button
                        class="primary"
                        type="button"
                        @click="finishEdit(true)"
                      >
                        保存编辑</button
                      ><button
                        class="small-button"
                        type="button"
                        @click="finishEdit(false)"
                      >
                        取消
                      </button>
                    </div>
                  </div></template
                >
                <button
                  type="button"
                  v-else
                  class="small-button danger"
                  title="删除测试点"
                  @click="removeCase(group, ci)"
                >
                  删除
                </button>
              </div>
            </div>
          </article>
          <div v-if="!model.groups.length" class="td-empty">
            还没有分组。新建分组后，将文件拖到分组中。
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.testdata-workspace {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.td-limits {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}
.td-limits > label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  font-weight: 650;
}
.td-limits label span {
  display: flex;
  align-items: center;
  gap: 5px;
}
.td-limits input[type='number'] {
  width: 90px;
  padding: 6px;
}
.td-limits .td-check {
  font-weight: 500;
}
.td-check input {
  accent-color: var(--primary);
}
.td-split {
  display: grid;
  grid-template-columns: minmax(230px, var(--left-width)) 8px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  min-height: 420px;
}
.td-files,
.td-groups {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  padding: 12px;
}
.td-files {
  position: sticky;
  top: 12px;
  max-height: 72vh;
  overflow: auto;
}
.td-divider {
  width: 8px;
  height: 100%;
  min-height: 420px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: col-resize;
  touch-action: none;
}
.td-divider:hover {
  background: var(--primary-soft);
}
.td-toolbar,
.td-toolbar > div,
.td-actions,
.td-group-head,
.td-case-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.td-toolbar {
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.td-toolbar > div:first-child {
  display: flex;
  gap: 10px;
  align-items: baseline;
}
.td-actions {
  flex-wrap: wrap;
}
.td-muted {
  color: var(--muted);
  font-size: 0.82rem;
}
.td-status {
  margin: 9px 0 0;
  color: var(--primary);
  font-size: 0.84rem;
}
.td-group-list {
  display: grid;
  gap: 8px;
  padding-top: 10px;
}
.td-group {
  border: 1px solid var(--border);
  border-radius: 9px;
  overflow: hidden;
}
.td-group:has(.td-empty) {
  border-style: dashed;
}
.td-group-head {
  justify-content: flex-start;
  flex-wrap: wrap;
  padding: 8px;
  background: var(--surface-raised);
}
.td-expand,
.td-case-title {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.td-expand {
  width: 26px;
  font-size: 1.05rem;
}
.td-name {
  min-width: 110px;
  max-width: 220px;
  flex: 1;
  padding: 6px;
}
.td-score {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 0.8rem;
}
.td-score input {
  width: 68px;
  padding: 5px;
}
.td-group-body {
  display: grid;
  gap: 10px;
  padding: 10px;
}
.td-config {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
}
.td-config label {
  font-size: 0.8rem;
  color: var(--muted);
}
.td-config input,
.td-config select {
  padding: 6px;
  font-size: 0.85rem;
}
.td-deps {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--muted);
  font-size: 0.82rem;
}
.td-deps label {
  display: flex;
  align-items: center;
  gap: 4px;
}
.td-case-tools {
  justify-content: space-between;
  flex-wrap: wrap;
  min-width: 0;
}
.td-empty {
  padding: 14px;
  text-align: center;
  color: var(--muted);
  font-size: 0.86rem;
}
.td-case {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  border-top: 1px solid var(--border);
  padding: 7px 4px;
}
.td-case-title {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
  align-items: center;
  gap: 14px;
  flex: 1;
  text-align: left;
  font-size: 0.84rem;
}
.td-case-title span {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 0.77rem;
}
.td-edit {
  flex-basis: 100%;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.td-edit textarea {
  min-height: 180px;
  width: 100%;
  resize: vertical;
  font-family: ui-monospace, monospace;
  font-size: 0.82rem;
}
.td-edit .td-actions {
  grid-column: 1/-1;
  justify-content: flex-end;
}
.td-case.editing {
  background: var(--surface-muted);
}
.td-batch-limit {
  width: 125px;
  padding: 5px;
  font-size: 0.78rem;
}
@media (max-width: 760px) {
  .td-split {
    grid-template-columns: 1fr;
  }
  .td-divider {
    display: none;
  }
  .td-files {
    position: static;
    max-height: 300px;
  }
  .td-edit {
    grid-template-columns: 1fr;
  }
}
</style>
