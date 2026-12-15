<script setup lang="ts">
import { computed, useId } from 'vue'
import { MdEditor, config } from 'md-editor-v3'
import { katex } from '@mdit/plugin-katex'
import type Token from 'markdown-it/lib/token.mjs'
import 'katex/dist/katex.min.css'
import 'md-editor-v3/lib/style.css'
import { useTheme } from '../shared/theme/useTheme'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const id = useId().replace(/[^a-zA-Z0-9_-]/g, '-')
const { isDark } = useTheme()
const theme = computed(() => (isDark.value ? 'dark' : 'light'))
const language = 'zh-CN'

config({
  markdownItPlugins: (plugins) =>
    plugins.filter((plugin) => plugin.type !== 'image'),
  markdownItConfig(md) {
    md.set({ html: false, linkify: true, breaks: false, typographer: true })
    md.validateLink = (url: string) =>
      !/^\s*(?:javascript|vbscript|data):/i.test(url) &&
      /^(?:https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(url)
    md.use(katex, {
      throwOnError: false,
      trust: false,
      maxSize: 10,
      maxExpand: 1000,
    })
    md.renderer.rules.image = (tokens: Token[], idx: number) => {
      const token = tokens[idx]!
      return md.utils.escapeHtml(
        String(token.content || token.attrGet('alt') || ''),
      )
    }
  },
})
</script>

<template>
  <section
    class="markdown-workspace"
    aria-label="题面 Markdown 编辑器和实时预览"
  >
    <MdEditor
      :id="`${id}-editor`"
      :model-value="props.modelValue"
      :theme="theme"
      :language="language"
      :preview="true"
      :scroll-auto="true"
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
        'preview',
      ]"
      :no-upload-img="true"
      :no-mermaid="true"
      :no-echarts="true"
      :no-img-zoom-in="true"
      :no-katex="true"
      :no-highlight="true"
      :no-prettier="true"
      :style="{ height: 'min(64vh, 720px)', minHeight: '360px', width: '100%' }"
      @update:model-value="(value) => emit('update:modelValue', value)"
    />
  </section>
</template>

<style scoped>
.markdown-workspace {
  min-width: 0;
}
.markdown-workspace :deep(.md-editor) {
  min-width: 0;
}
@media (max-width: 760px) {
  .markdown-workspace :deep(.md-editor) {
    height: min(58vh, 620px) !important;
    min-height: 300px !important;
  }
}
</style>
