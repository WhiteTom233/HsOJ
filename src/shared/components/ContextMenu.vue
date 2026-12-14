<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

export type ContextMenuItem = {
  key: string
  label: string
  icon?: string
  disabled?: boolean
  danger?: boolean
  separatorAfter?: boolean
}

/**
 * 右键菜单：宿主监听 @contextmenu 后调用 open(x, y, items)；
 * Teleport 到 body，视口内自动翻转，Esc / 点击外部 / 滚动关闭。
 * 单例行为由宿主控制（每次 open 覆盖上一份）。
 */
const visible = ref(false),
  x = ref(0),
  y = ref(0),
  items = ref<ContextMenuItem[]>([]),
  menu = ref<HTMLDivElement>(),
  teleportTarget = ref<HTMLElement | 'body'>('body')

const emit = defineEmits<{ select: [key: string, anchor: { x: number; y: number }] }>()

function open(
  clientX: number,
  clientY: number,
  next: ContextMenuItem[],
  target: HTMLElement | 'body' = 'body',
) {
  teleportTarget.value = target
  items.value = next
  x.value = clientX
  y.value = clientY
  visible.value = true
  void nextTick(() => {
    const el = menu.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.right > window.innerWidth) x.value = Math.max(4, window.innerWidth - rect.width - 8)
    if (rect.bottom > window.innerHeight) y.value = Math.max(4, window.innerHeight - rect.height - 8)
  })
}

function close() {
  visible.value = false
}

function pick(item: ContextMenuItem) {
  if (item.disabled) return
  const target = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : menu.value?.querySelector<HTMLElement>(`[role="menuitem"]:focus`)
  const rect = target?.getBoundingClientRect()
  const anchor = rect ? { x: rect.right, y: rect.bottom } : { x: x.value, y: y.value }
  close()
  emit('select', item.key, anchor)
}

function onWindowDown(event: MouseEvent) {
  if (!visible.value) return
  if (menu.value?.contains(event.target as Node)) return
  close()
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') close()
}

defineExpose({ open, close })

onMounted(() => {
  window.addEventListener('pointerdown', onWindowDown, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', close)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onWindowDown, true)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('resize', close)
})
</script>

<template>
  <Teleport :to="teleportTarget">
    <div
      v-if="visible"
      ref="menu"
      class="context-menu"
      role="menu"
      :style="{ left: `${x}px`, top: `${y}px` }"
      @contextmenu.prevent
      @pointerdown.stop
    >
      <button
        v-for="item in items"
        :key="item.key"
        type="button"
        role="menuitem"
        class="context-menu__item"
        :class="{ 'context-menu__item--danger': item.danger }"
        :disabled="item.disabled"
        @click="pick(item)"
      >
        <span
          v-if="item.icon"
          aria-hidden="true"
        >{{ item.icon }}</span>{{ item.label }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.context-menu {
  position: fixed;
  z-index: 300;
  min-width: 180px;
  padding: 4px;
  border: 1px solid var(--border, #d8e0eb);
  border-radius: 8px;
  background: var(--surface-raised, #fff);
  color: var(--text, #172033);
  box-shadow: var(--shadow, 0 8px 24px rgba(0, 0, 0, 0.16));
  display: flex;
  flex-direction: column;
}

.context-menu__item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.context-menu__item span {
  width: 1.2em;
  text-align: center;
  opacity: 0.7;
}

.context-menu__item:hover:not(:disabled) {
  background: var(--surface-muted, #eef2f7);
}

.context-menu__item:disabled {
  opacity: 0.45;
  cursor: default;
}

.context-menu__item--danger {
  color: #d9480f;
}
</style>
