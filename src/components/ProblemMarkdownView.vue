<script setup lang="ts">
import { computed } from 'vue'
import { renderMarkdown } from '../sites/markdown'

const props = defineProps<{ source: string }>()
const html = computed(() => renderMarkdown(props.source || ''))
</script>

<template>
  <article class="problem-markdown markdown-body" v-html="html" />
</template>

<style>
.problem-markdown {
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.problem-markdown pre {
  overflow: auto;
  padding: 14px;
  border-radius: 8px;
  background: var(--surface-muted);
}
.problem-markdown code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}
.problem-markdown :not(pre) > code {
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--surface-muted);
}
.problem-markdown table {
  border-collapse: collapse;
  width: 100%;
}
.problem-markdown th,
.problem-markdown td {
  border: 1px solid var(--border);
  padding: 7px 10px;
}
.problem-markdown th {
  background: var(--surface-muted);
}
.problem-markdown img {
  max-width: 100%;
}
.problem-markdown a {
  color: var(--primary);
}
</style>
