<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ContextMenu, {
  type ContextMenuItem,
} from '../../shared/components/ContextMenu.vue'
import {
  clearFileManagerClipboard,
  getFileManagerClipboard,
  setFileManagerClipboard,
  useFileManagerClipboard,
} from './clipboard'
import {
  directoryBreadcrumbs,
  formatFileManagerDate,
  formatFileManagerSize,
  selectFileManagerRows,
  sortFileManagerEntries,
} from './file-manager'
import type { FileManagerEntry } from './types'

const props = withDefaults(
  defineProps<{
    entries: FileManagerEntry[]
    directory: string
    /** Personal user id / problem slug scope. Clipboard never crosses spaces. */
    space: string
    loading?: boolean
    busy?: boolean
    density?: 'comfortable' | 'compact'
    draggable?: boolean
    /** Keeps server-paged order intact; useful when the backend sorts globally. */
    preserveOrder?: boolean
    /** Keeps row selection/navigation while disabling clipboard and edit shortcuts. */
    selectionOnly?: boolean
    selectedIds: string[]
    cutIds?: string[]
    actions?: ContextMenuItem[]
    emptyActions?: ContextMenuItem[]
    actionsForEntry?: (entry: FileManagerEntry | null) => ContextMenuItem[]
    /** Optional per-instance columns, ordered name/size/created/references. */
    configurableColumns?: boolean
    initialColumns?: Array<'size' | 'created' | 'references'>
    checkboxes?: boolean
  }>(),
  {
    loading: false,
    busy: false,
    density: 'comfortable',
    draggable: false,
    preserveOrder: false,
    selectionOnly: false,
    cutIds: () => [],
    actions: () => [],
    emptyActions: () => [],
    configurableColumns: false,
    initialColumns: () => ['size', 'created'],
    checkboxes: false,
  },
)

const emit = defineEmits<{
  'update:selectedIds': [ids: string[]]
  navigate: [path: string]
  action: [
    key: string,
    entries: FileManagerEntry[],
    anchor?: { x: number; y: number },
  ]
  dragstart: [event: DragEvent, entries: FileManagerEntry[]]
  drop: [event: DragEvent]
  clipboardMismatch: [sourceSpace: string, targetSpace: string]
}>()

const root = ref<HTMLElement>()
const contextMenu = ref<InstanceType<typeof ContextMenu>>()
const columnsMenu = ref<HTMLElement>()
const columnsMenuOpen = ref(false)
const columnsMenuStyle = ref({ left: '8px', top: '8px' })
const visibleColumns = ref(new Set(props.initialColumns))
const selectionAnchor = ref<string | null>(null)
const menuEntries = ref<FileManagerEntry[]>([])
const sortedEntries = computed(() =>
  props.preserveOrder ? props.entries : sortFileManagerEntries(props.entries),
)
const breadcrumbs = computed(() => directoryBreadcrumbs(props.directory))
const selected = computed(() => new Set(props.selectedIds))
const clipboard = useFileManagerClipboard()
const currentCutIds = computed(() => {
  if (props.selectionOnly) return new Set<string>()
  if (props.cutIds.length > 0) return new Set(props.cutIds)
  const value = clipboard.value
  return value?.mode === 'cut' && value.space === props.space
    ? new Set(value.entries.map((entry) => entry.id))
    : new Set<string>()
})
const selectedEntries = computed(() =>
  sortedEntries.value.filter((entry) => selected.value.has(entry.id)),
)
const selectionCount = computed(() => selectedEntries.value.length)
const optionalColumns = ['size', 'created', 'references'] as const
const gridColumns = computed(() => {
  const extras: string[] = []
  const compact = props.density === 'compact'
  if (visibleColumns.value.has('size'))
    extras.push(compact ? 'minmax(62px, 76px)' : 'minmax(90px, 140px)')
  if (visibleColumns.value.has('created'))
    extras.push(compact ? 'minmax(100px, 132px)' : 'minmax(150px, 220px)')
  if (visibleColumns.value.has('references'))
    extras.push(compact ? 'minmax(72px, 110px)' : 'minmax(100px, 150px)')
  return `${compact ? 'minmax(96px, 1fr)' : 'minmax(180px, 1fr)'} ${extras.join(' ')}`
})
function toggleColumnsMenu(event: MouseEvent | KeyboardEvent) {
  if (!props.configurableColumns) return
  if (
    event instanceof KeyboardEvent &&
    event.key !== 'Enter' &&
    event.key !== ' '
  )
    return
  if (event instanceof KeyboardEvent) event.preventDefault()
  const rect =
    event.target instanceof HTMLElement
      ? event.target.getBoundingClientRect()
      : null
  const x = event instanceof MouseEvent ? event.clientX : (rect?.left ?? 8)
  const y = event instanceof MouseEvent ? event.clientY : (rect?.bottom ?? 8)
  columnsMenuStyle.value = {
    left: `${Math.max(8, Math.min(x, window.innerWidth - 190))}px`,
    top: `${Math.max(8, Math.min(y, window.innerHeight - 140))}px`,
  }
  columnsMenuOpen.value = !columnsMenuOpen.value
  void nextTick(() => columnsMenu.value?.focus())
}
function toggleColumn(column: (typeof optionalColumns)[number]) {
  const next = new Set(visibleColumns.value)
  if (next.has(column)) next.delete(column)
  else next.add(column)
  visibleColumns.value = next
}
function closeColumnsMenu(event: PointerEvent) {
  if (columnsMenu.value?.contains(event.target as Node)) return
  columnsMenuOpen.value = false
}
onMounted(() => window.addEventListener('pointerdown', closeColumnsMenu, true))
onBeforeUnmount(() =>
  window.removeEventListener('pointerdown', closeColumnsMenu, true),
)

watch(
  () => [props.directory, props.entries.map((entry) => entry.id).join('\0')],
  () => {
    selectionAnchor.value = null
    const ids = new Set(props.entries.map((entry) => entry.id))
    const kept = props.selectedIds.filter((id) => ids.has(id))
    if (kept.length !== props.selectedIds.length)
      emit('update:selectedIds', kept)
  },
)

function updateSelection(ids: Iterable<string>) {
  emit('update:selectedIds', [...new Set(ids)])
}

function selectEntry(
  entry: FileManagerEntry,
  event: MouseEvent | KeyboardEvent,
) {
  if (props.busy) return
  const result = selectFileManagerRows(
    selected.value,
    selectionAnchor.value,
    entry,
    sortedEntries.value,
    event,
  )
  selectionAnchor.value = result.anchor
  updateSelection(result.selected)
}

function toggleEntrySelection(entry: FileManagerEntry) {
  if (props.busy) return
  const next = new Set(selected.value)
  if (next.has(entry.id)) next.delete(entry.id)
  else next.add(entry.id)
  selectionAnchor.value = entry.id
  updateSelection(next)
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest(
      'input, textarea, select, button, [contenteditable="true"], [role="textbox"], .cm-editor, .cm-content, .monaco-editor, .markdown-editor, .code-editor',
    ),
  )
}

function visibleActionEntries(): FileManagerEntry[] {
  return selectedEntries.value
}

function executeAction(key: string, targets?: FileManagerEntry[]) {
  const entries = targets ?? menuEntries.value
  if (key === 'copy' || key === 'cut') {
    if (props.selectionOnly) return
    setFileManagerClipboard(props.space, key, entries)
    menuEntries.value = []
    return
  }
  if (key === 'paste') {
    if (props.selectionOnly) return
    const source = getFileManagerClipboard()
    if (!source) return
    if (source.space !== props.space) {
      emit('clipboardMismatch', source.space, props.space)
      return
    }
    emit('action', key, source.entries)
    menuEntries.value = []
    return
  }
  emit('action', key, entries)
  menuEntries.value = []
}

async function openContextMenu(event: MouseEvent, entry?: FileManagerEntry) {
  event.preventDefault()
  if (props.busy) return
  if (entry) {
    if (!selected.value.has(entry.id)) {
      updateSelection([entry.id])
      selectionAnchor.value = entry.id
      menuEntries.value = [entry]
      await nextTick()
    } else menuEntries.value = visibleActionEntries()
    contextMenu.value?.open(
      event.clientX,
      event.clientY,
      props.actionsForEntry?.(entry) ?? props.actions,
      root.value?.closest<HTMLElement>('dialog[open]') ?? 'body',
    )
  } else {
    menuEntries.value = visibleActionEntries()
    contextMenu.value?.open(
      event.clientX,
      event.clientY,
      props.actionsForEntry?.(null) ?? props.emptyActions,
      root.value?.closest<HTMLElement>('dialog[open]') ?? 'body',
    )
  }
}

function onContextAction(key: string, anchor: { x: number; y: number }) {
  const entries =
    key === 'paste'
      ? (getFileManagerClipboard()?.entries ?? [])
      : menuEntries.value
  if (key === 'delete') emit('action', key, entries, anchor)
  else executeAction(key)
  menuEntries.value = []
}

function currentEntry(
  target: EventTarget | null,
): FileManagerEntry | undefined {
  if (!(target instanceof Element)) return undefined
  const id = target.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId
  return sortedEntries.value.find((entry) => entry.id === id)
}

function focusRelativeRow(direction: -1 | 1) {
  const active = currentEntry(document.activeElement)
  const index = active
    ? sortedEntries.value.findIndex((entry) => entry.id === active.id)
    : -1
  const next =
    sortedEntries.value[
      Math.max(0, Math.min(sortedEntries.value.length - 1, index + direction))
    ]
  if (!next) return
  root.value
    ?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(next.id)}"]`)
    ?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (
    props.busy ||
    event.defaultPrevented ||
    event.isComposing ||
    isEditableTarget(event.target)
  )
    return
  const modifier = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (props.selectionOnly) {
    if (key === 'enter') {
      const entry = currentEntry(event.target)
      if (entry?.kind === 'directory') {
        event.preventDefault()
        emit('navigate', entry.path)
      }
      return
    }
    if (key === 'arrowdown' || key === 'arrowup') {
      event.preventDefault()
      focusRelativeRow(key === 'arrowdown' ? 1 : -1)
    }
    return
  }
  if (modifier && key === 'a') {
    event.preventDefault()
    selectionAnchor.value = sortedEntries.value[0]?.id ?? null
    updateSelection(sortedEntries.value.map((entry) => entry.id))
    return
  }
  if (modifier && (key === 'c' || key === 'x')) {
    const entries = visibleActionEntries()
    if (entries.length === 0) return
    event.preventDefault()
    setFileManagerClipboard(props.space, key === 'c' ? 'copy' : 'cut', entries)
    return
  }
  if (modifier && key === 'v') {
    event.preventDefault()
    executeAction('paste', [])
    return
  }
  if (key === 'f2' && selectionCount.value > 0) {
    event.preventDefault()
    executeAction('rename', visibleActionEntries())
    return
  }
  if (key === 'delete' && selectionCount.value > 0) {
    event.preventDefault()
    executeAction('delete', visibleActionEntries())
    return
  }
  if (key === 'enter') {
    const entry = currentEntry(event.target)
    if (entry?.kind === 'directory') {
      event.preventDefault()
      emit('navigate', entry.path)
    }
    return
  }
  if (key === 'arrowdown' || key === 'arrowup') {
    event.preventDefault()
    focusRelativeRow(key === 'arrowdown' ? 1 : -1)
  }
}

function openEntry(entry: FileManagerEntry) {
  if (entry.kind === 'directory') emit('navigate', entry.path)
  else {
    emit('action', 'open', [entry])
    updateSelection([entry.id])
    selectionAnchor.value = entry.id
  }
}

function onDrop(event: DragEvent) {
  if (event.dataTransfer?.files.length) {
    event.preventDefault()
    emit('drop', event)
  }
}

function startDrag(event: DragEvent, entry: FileManagerEntry) {
  if (!props.draggable) {
    event.preventDefault()
    return
  }
  const entries = selected.value.has(entry.id)
    ? visibleActionEntries()
    : [entry]
  if (!selected.value.has(entry.id)) {
    updateSelection([entry.id])
    selectionAnchor.value = entry.id
  }
  emit('dragstart', event, entries)
}

function clearSelection(event: MouseEvent) {
  if (props.busy || !(event.target instanceof Element)) return
  if (
    event.target.closest(
      '.file-manager-row, .file-manager-toolbar, .file-manager-breadcrumbs, button, input, textarea, select',
    )
  )
    return
  selectionAnchor.value = null
  updateSelection([])
}

function clearCutAfterSuccessfulPaste(nonce: number) {
  const current = getFileManagerClipboard()
  if (current?.mode === 'cut') clearFileManagerClipboard(props.space, nonce)
}

defineExpose({ clearCutAfterSuccessfulPaste, selectedEntries })

onBeforeUnmount(() => {
  contextMenu.value?.close()
})
</script>

<template>
  <section
    ref="root"
    class="file-manager"
    :class="{
      'file-manager--busy': busy,
      'file-manager--compact': density === 'compact',
    }"
    :aria-busy="loading || busy"
    tabindex="0"
    @keydown="onKeydown"
    @dragover.prevent
    @drop="onDrop"
    @click="clearSelection"
    @contextmenu.prevent="openContextMenu($event)"
  >
    <div class="file-manager-toolbar">
      <slot name="toolbar" />
    </div>
    <nav
      class="file-manager-breadcrumbs"
      :aria-label="'文件路径'"
    >
      <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
        <span v-if="index > 0" class="file-manager-separator" aria-hidden="true"
          >/</span
        >
        <button
          type="button"
          class="file-manager-crumb"
          :class="{
            'file-manager-crumb--current': index === breadcrumbs.length - 1,
          }"
          :aria-current="
            index === breadcrumbs.length - 1 ? 'location' : undefined
          "
          :disabled="busy"
          @click.stop="emit('navigate', crumb.path)"
        >
          {{ crumb.name || '根目录' }}
        </button>
      </template>
    </nav>

    <div
      class="file-manager-table"
      role="table"
      :aria-label="'文件列表'"
    >
      <div
        class="file-manager-row file-manager-row--head"
        role="row"
        :style="{ gridTemplateColumns: gridColumns }"
        @contextmenu.prevent.stop="toggleColumnsMenu"
      >
        <span role="columnheader" class="file-manager-name-header"
          >{{ '名称'
          }}<button
            v-if="configurableColumns"
            type="button"
            class="file-manager-column-trigger"
            :aria-label="'显示列'"
            :aria-expanded="columnsMenuOpen"
            @click.stop="toggleColumnsMenu"
            @contextmenu.prevent.stop="toggleColumnsMenu"
          >
            ⋯
          </button></span
        >
        <span v-if="visibleColumns.has('size')" role="columnheader">{{
          '大小'
        }}</span>
        <span v-if="visibleColumns.has('created')" role="columnheader">{{
          '创建时间'
        }}</span>
        <span v-if="visibleColumns.has('references')" role="columnheader">{{
          '引用数'
        }}</span>
        <Teleport to="body">
          <div
            v-if="columnsMenuOpen"
            ref="columnsMenu"
            class="file-manager-columns-menu"
            role="menu"
            tabindex="-1"
            :style="columnsMenuStyle"
            @keydown.esc.stop="columnsMenuOpen = false"
          >
            <button
              v-for="column in optionalColumns"
              :key="column"
              type="button"
              role="menuitemcheckbox"
              :aria-checked="visibleColumns.has(column)"
              @click.stop="toggleColumn(column)"
            >
              {{
                ({ size: '大小', created: '创建时间', references: '引用数' }[column])
              }}<span aria-hidden="true">{{
                visibleColumns.has(column) ? '✓' : ''
              }}</span>
            </button>
          </div>
        </Teleport>
      </div>
      <template v-if="loading && sortedEntries.length === 0" />
      <div
        v-else-if="!loading && sortedEntries.length === 0"
        class="file-manager-status muted"
      >
        {{ '此目录没有文件' }}
      </div>
      <template v-else>
        <div
          v-for="entry in sortedEntries"
          :key="entry.id"
          class="file-manager-row"
          :class="{
            'file-manager-row--selected': selected.has(entry.id),
            'file-manager-row--cut': currentCutIds.has(entry.id),
          }"
          :data-entry-id="entry.id"
          :data-entry-path="entry.path"
          :data-file-path="entry.path"
          :data-entry-kind="entry.kind"
          role="row"
          :style="{ gridTemplateColumns: gridColumns }"
          :aria-selected="selected.has(entry.id)"
          tabindex="0"
          :draggable="draggable"
          @click.stop="selectEntry(entry, $event)"
          @dblclick.stop="openEntry(entry)"
          @contextmenu.stop="openContextMenu($event, entry)"
          @dragstart="startDrag($event, entry)"
        >
          <span class="file-manager-name" role="cell">
            <input
              v-if="checkboxes"
              type="checkbox"
              class="file-manager-checkbox"
              :checked="selected.has(entry.id)"
              :disabled="busy"
              :aria-label="entry.name"
              @click.stop
              @dblclick.stop
              @change="toggleEntrySelection(entry)"
            >
            <svg
              v-if="entry.kind === 'directory'"
              class="file-manager-icon"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2.5 5.25A1.75 1.75 0 0 1 4.25 3.5h3.2l1.8 1.8h6.5A1.75 1.75 0 0 1 17.5 7v7.75a1.75 1.75 0 0 1-1.75 1.75h-11A2.25 2.25 0 0 1 2.5 14.25v-9Z"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linejoin="round"
              />
              <path
                d="M3 7.25h14"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
            <svg
              v-else
              class="file-manager-icon"
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M5 2.75h6.25L15.5 7v10.25H5a1.5 1.5 0 0 1-1.5-1.5v-11A2 2 0 0 1 5.5 2.75Z"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linejoin="round"
              />
              <path
                d="M11 3v4.5h4.25M7 10.25h5.5M7 13.25h5.5"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span class="file-manager-name-text">{{ entry.name }}</span>
            <span class="file-manager-row-extra"
              ><slot name="row-extra" :entry="entry"
            /></span>
          </span>
          <span
            v-if="visibleColumns.has('size')"
            class="file-manager-size muted"
            role="cell"
          >
            {{
              entry.kind === 'directory'
                ? '—'
                : formatFileManagerSize(entry.size)
            }}
          </span>
          <span
            v-if="visibleColumns.has('created')"
            class="file-manager-created muted"
            role="cell"
          >
            {{ formatFileManagerDate(entry.createdAt) }}
          </span>
          <span
            v-if="visibleColumns.has('references')"
            class="file-manager-references"
            role="cell"
            ><slot name="references" :entry="entry"
          /></span>
        </div>
      </template>
    </div>
    <ContextMenu ref="contextMenu" @select="onContextAction" />
  </section>
</template>

<style scoped>
.file-manager {
  min-width: 0;
  outline: none;
  border-radius: 8px;
}
.file-manager:focus-visible {
  box-shadow: 0 0 0 2px var(--primary);
}
.file-manager--busy {
  cursor: progress;
}
.file-manager-toolbar {
  min-height: 0;
}
.file-manager-breadcrumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 36px;
  padding: 2px 8px;
  border-bottom: 1px solid var(--border);
}
.file-manager-crumb {
  padding: 4px 6px;
  border: 0;
  border-radius: 5px;
  color: var(--text-muted);
  background: transparent;
  cursor: pointer;
}
.file-manager-crumb:hover:not(:disabled),
.file-manager-crumb--current {
  color: var(--text);
  background: var(--surface-muted);
}
.file-manager-crumb:disabled {
  opacity: 0.6;
  cursor: progress;
}
.file-manager-separator {
  color: var(--text-muted);
}
.file-manager-table {
  position: relative;
  min-width: 0;
  overflow-x: auto;
}
.file-manager-row {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(90px, 140px) minmax(
      150px,
      220px
    );
  align-items: center;
  gap: 12px;
  min-height: 38px;
  padding: 4px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  text-align: left;
  cursor: default;
}
.file-manager-row--head {
  position: sticky;
  top: 0;
  z-index: 1;
  min-height: 34px;
  color: var(--text-muted);
  background: var(--surface);
  font-size: 12px;
  font-weight: 600;
}
.file-manager-name-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
}
.file-manager-column-trigger {
  flex: none;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  color: var(--text-muted);
  background: transparent;
  cursor: pointer;
}
.file-manager-column-trigger:hover,
.file-manager-column-trigger:focus-visible {
  color: var(--text);
  background: var(--surface-muted);
}
.file-manager-columns-menu {
  position: fixed;
  z-index: 400;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-raised, var(--surface));
  box-shadow: var(--shadow, 0 8px 24px #0002);
}
.file-manager-columns-menu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 4px;
  color: var(--text);
  background: transparent;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.file-manager-columns-menu button:hover,
.file-manager-columns-menu button:focus-visible {
  background: var(--surface-muted);
}
.file-manager-references {
  min-width: 0;
}
.file-manager-row:not(.file-manager-row--head):hover {
  background: var(--surface-muted);
}
.file-manager-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}
.file-manager-row--selected,
.file-manager-row--selected:hover {
  background: var(--primary-soft);
}
.file-manager-row--cut {
  opacity: 0.5;
}
.file-manager-name {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.file-manager-checkbox {
  flex: none;
  margin: 0;
  cursor: pointer;
  accent-color: var(--primary);
}
.file-manager-icon {
  width: 18px;
  height: 18px;
  flex: none;
}
.file-manager-name-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-manager-row-extra {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.file-manager--compact .file-manager-breadcrumbs {
  min-height: 28px;
  gap: 4px;
  padding-block: 1px;
}
.file-manager--compact .file-manager-crumb {
  padding: 2px 4px;
}
.file-manager--compact .file-manager-row {
  grid-template-columns: minmax(96px, 1fr) minmax(62px, 76px) minmax(
      100px,
      132px
    );
  gap: 8px;
  min-height: 28px;
  padding: 2px 6px;
  line-height: 20px;
}
.file-manager--compact .file-manager-row--head {
  min-height: 26px;
  font-size: 11px;
}
.file-manager--compact .file-manager-name {
  gap: 6px;
}
.file-manager--compact .file-manager-icon {
  width: 16px;
  height: 16px;
}
.file-manager-size,
.file-manager-created {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.file-manager-status {
  padding: 18px 10px;
}
@media (max-width: 640px) {
  .file-manager-row {
    grid-template-columns: minmax(130px, 1fr) 75px 120px;
    gap: 8px;
    padding-inline: 6px;
  }
  .file-manager-created {
    font-size: 11px;
  }
  .file-manager--compact .file-manager-row {
    grid-template-columns: minmax(130px, 1fr) 70px minmax(100px, 1fr);
    min-height: 32px;
  }
}
</style>
