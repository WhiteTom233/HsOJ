<script setup lang="ts">
import { computed, useId } from 'vue'
import { MdEditor } from 'md-editor-v3'
import 'md-editor-v3/lib/style.css'
import { useTheme } from '../shared/theme/useTheme'
import ProblemMarkdownView from './ProblemMarkdownView.vue'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const id = useId().replace(/[^a-zA-Z0-9_-]/g, '-')
const { isDark } = useTheme()
const theme = computed(() => (isDark.value ? 'dark' : 'light'))
const language = 'zh-CN'
</script>

<template>
  <section
    class="markdown-workspace"
    aria-label="题面 Markdown 编辑器和实时预览"
  >
    <div class="pane source-pane">
      <h2 :id="`${id}-source-label`">Markdown 源码</h2>
      <div class="pane-scroll source-scroll">
        <MdEditor
          :id="`${id}-editor`"
          :model-value="props.modelValue"
          :theme="theme"
          :language="language"
          :preview="false"
          :toolbars="[
            'bold',
            'underline',
            'italic',
            'strikeThrough',
            'title',
            'sub',
            'sup',
            'quote',
            'unorderedList',
            'orderedList',
            'task',
            'codeRow',
            'code',
            'link',
            'table',
            'revoke',
            'next',
          ]"
          :no-upload-img="true"
          :no-mermaid="true"
          :no-katex="true"
          :no-highlight="true"
          :sanitize="() => ''"
          :no-prettier="true"
          :style="{ height: '100%', width: '100%' }"
          :aria-labelledby="`${id}-source-label`"
          @update:model-value="(value) => emit('update:modelValue', value)"
        />
      </div>
    </div>
    <div class="pane preview-pane">
      <h2 :id="`${id}-preview-label`">实时预览</h2>
      <div
        class="pane-scroll preview-scroll"
        :aria-labelledby="`${id}-preview-label`"
      >
        <ProblemMarkdownView :source="props.modelValue" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.markdown-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: min(64vh, 720px);
  min-height: 360px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}
.pane h2 {
  flex: none;
  margin: 0;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.9rem;
}
.pane-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}
.source-scroll :deep(.md-editor) {
  height: 100% !important;
  min-width: 0;
}
.source-scroll :deep(.cm-scroller) {
  overflow: auto !important;
  scrollbar-gutter: stable;
}
.source-scroll :deep(.md-editor-preview-wrapper),
.source-scroll :deep(.md-editor-resize-operate) {
  display: none !important;
}
.preview-scroll {
  padding: 12px;
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .markdown-workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .pane {
    height: min(58vh, 620px);
    min-height: 300px;
  }
}
</style>
