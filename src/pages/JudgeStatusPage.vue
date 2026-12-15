<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type NodeStatus = {
  id: string
  workers: number | null
  cpuCores: number | null
  cpuModel: string | null
  memoryMiB: number | null
  running: number
  lastSeenAt: number
}
type Health = {
  native: {
    online: boolean
    queued: number
    running: number
    onlineNodes: number
    lastSeenAt: number | null
    nodes: NodeStatus[]
  }
}
const data = ref<Health['native'] | null>(null)
const error = ref('')
const loading = ref(true)
const updatedAt = ref<number | null>(null)
const refreshing = ref(false)
const totalWorkers = computed(() =>
  data.value?.nodes.some((node) => node.workers == null)
    ? null
    : (data.value?.nodes.reduce((sum, node) => sum + (node.workers ?? 0), 0) ??
      0),
)
let timer: ReturnType<typeof setInterval> | undefined
let controller: AbortController | undefined
const freshness = computed(() =>
  updatedAt.value
    ? `更新于 ${new Date(updatedAt.value).toLocaleTimeString()}`
    : '尚未获取数据',
)
async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  const requestController = new AbortController()
  controller = requestController
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    requestController.abort()
  }, 20_000)
  try {
    const response = await fetch('/api/health', {
      signal: requestController.signal,
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`服务返回 HTTP ${response.status}`)
    const result = (await response.json()) as Health
    if (!result.native || !Array.isArray(result.native.nodes))
      throw new Error('状态数据格式无效')
    data.value = result.native
    updatedAt.value = Date.now()
    error.value = ''
  } catch (e) {
    error.value = timedOut
      ? '请求超时（20 秒）'
      : e instanceof Error && e.name === 'AbortError'
        ? '请求已取消'
        : e instanceof Error
          ? e.message
          : '无法获取评测机状态'
  } finally {
    clearTimeout(timeout)
    if (controller === requestController) controller = undefined
    loading.value = false
    refreshing.value = false
  }
}
function onVisibility() {
  if (
    document.visibilityState === 'visible' &&
    (!updatedAt.value || !refreshing.value)
  )
    void refresh()
}
function memory(value: number | null) {
  return value == null
    ? '—'
    : `${(value / 1024).toFixed(value >= 10240 ? 0 : 1)} GiB`
}
onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') void refresh()
  }, 15_000)
  document.addEventListener('visibilitychange', onVisibility)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibility)
  controller?.abort()
})
</script>

<template>
  <section class="status-page">
    <header class="page-heading">
      <div>
        <h1>评测机状态</h1>
      </div>
      <div class="refresh-area">
        <span
          :class="[
            'freshness',
            { warning: error },
          ]"
          role="status"
          >{{ error ? `获取失败：${error}` : freshness }}</span><button
          type="button"
          :disabled="refreshing"
          @click="refresh"
        >
          {{ refreshing ? '刷新中…' : '刷新状态' }}
        </button>
      </div>
    </header>
    <div v-if="loading && !data" class="notice">正在读取评测机状态…</div>
    <div v-else-if="error && !data" class="notice notice-error">
      无法获取评测机状态：{{ error }}
      <button class="retry-button" @click="refresh">重试</button>
    </div>
    <template v-else>
      <div v-if="error && data" class="notice notice-error">
        暂时无法更新，以下为上次成功获取的数据。
      </div>
      <div class="metrics">
        <article class="metric">
          <span>在线节点</span><strong>{{ data?.nodes.length ?? '—' }}</strong>
        </article>
        <article class="metric">
          <span>总并发</span><strong>{{ totalWorkers ?? '—' }}</strong>
        </article>
        <article class="metric">
          <span>运行中任务</span><strong>{{ data?.running ?? '—' }}</strong>
        </article>
        <article class="metric">
          <span>等待队列</span><strong>{{ data?.queued ?? '—' }}</strong>
        </article>
      </div>
      <section class="nodes-section">
        <div class="section-heading">
          <div>
            <h2>评测节点</h2>
          </div>
        </div>
        <div v-if="!data?.nodes.length" class="empty">
          <strong>当前没有在线评测节点</strong>
          <p>节点上线并开始上报后，会显示在这里。</p>
        </div>
        <div v-else class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>节点</th>
                <th>并发 / 核心</th>
                <th>处理器</th>
                <th>内存</th>
                <th class="numeric">运行中</th>
                <th>最近上报</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="node in data.nodes" :key="node.id">
                <td>
                  <span class="node-id" :title="node.id">{{
                    node.id
                  }}</span><span class="online-dot" aria-label="在线"></span>
                </td>
                <td class="number">
                  {{ node.workers ?? '—' }} <span class="subtle">/</span>
                  {{ node.cpuCores ?? '—' }}
                </td>
                <td class="model" :title="node.cpuModel || ''">
                  {{ node.cpuModel || '—' }}
                </td>
                <td class="number">{{ memory(node.memoryMiB) }}</td>
                <td class="numeric number">{{ node.running }}</td>
                <td class="number">
                  {{ new Date(node.lastSeenAt).toLocaleTimeString() }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.status-page {
  padding: 8px 0 40px;
  color: var(--text);
}
.page-heading,
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
h1 {
  margin: 7px 0 8px;
  font-size: 30px;
  letter-spacing: -0.035em;
}
.page-heading p,
.section-heading p {
  margin: 0;
  color: var(--muted);
  font-size: 14px;
}
.refresh-area {
  display: flex;
  align-items: center;
  gap: 14px;
}
.freshness {
  color: var(--muted);
  font-size: 12px;
}
.warning {
  color: #b45309;
}
button {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  padding: 9px 14px;
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
}
button:hover:not(:disabled) {
  border-color: var(--primary);
  color: var(--primary);
}
button:disabled {
  opacity: 0.6;
  cursor: wait;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin: 30px 0 36px;
}
.metric {
  display: grid;
  gap: 8px;
  padding: 19px 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}
.metric span,
.metric small {
  color: var(--muted);
  font-size: 13px;
}
.metric strong {
  font-size: 30px;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.metric small {
  font-size: 12px;
}
.nodes-section {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  overflow: hidden;
}
.section-heading {
  padding: 20px 22px;
  border-bottom: 1px solid var(--border);
}
.section-heading h2 {
  margin: 0 0 5px;
  font-size: 17px;
}
.section-heading > span {
  color: var(--muted);
  font-size: 12px;
}
.notice {
  margin-top: 24px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--muted);
  background: var(--surface);
}
.notice-error {
  color: #b45309;
  border-color: #f0d5a8;
}
.empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 54px 20px;
  text-align: center;
}
.empty-icon {
  color: var(--muted);
  font-size: 28px;
}
.empty strong {
  font-size: 14px;
}
.empty p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
}
.table-wrap {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
th,
td {
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  font-size: 13px;
}
th {
  color: var(--muted);
  font-size: 14px;
  font-weight: 650;
}
tbody tr:last-child td {
  border-bottom: 0;
}
th:nth-child(1) {
  width: 19%;
}
th:nth-child(2) {
  width: 15%;
}
th:nth-child(3) {
  width: 30%;
}
th:nth-child(4) {
  width: 13%;
}
th:nth-child(5) {
  width: 10%;
}
th:nth-child(6) {
  width: 13%;
}
.node-id,
.model {
  overflow-wrap: anywhere;
  white-space: normal;
}
.online-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-left: 7px;
  border-radius: 50%;
  background: #22a06b;
  vertical-align: middle;
}
.number,
.numeric {
  font-variant-numeric: tabular-nums;
}
.numeric {
  text-align: right;
}
.subtle {
  color: var(--muted);
}
:root[data-theme='dark'] .warning,
:root[data-theme='dark'] .notice-error {
  color: #f4bd68;
}
@media (max-width: 760px) {
  .status-page {
  }
  .page-heading {
    align-items: flex-start;
    flex-direction: column;
  }
  .refresh-area {
    width: 100%;
    justify-content: space-between;
  }
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin: 22px 0 28px;
  }
  .metric {
    padding: 15px;
  }
  .metric strong {
    font-size: 26px;
  }
  .table-wrap {
    overflow: visible;
  }
  table,
  tbody,
  tr,
  td {
    display: block;
  }
  thead {
    display: none;
  }
  tbody {
    display: grid;
    gap: 0;
  }
  tbody tr {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border);
  }
  tbody tr:last-child {
    border: 0;
  }
  td,
  td:first-child,
  td:nth-child(n) {
    width: auto;
    padding: 0;
    border: 0;
    font-size: 14px;
  }
  td:before {
    display: block;
    margin-bottom: 2px;
    color: var(--muted);
    font-size: 12px;
  }
  td:nth-child(2):before {
    content: '并发 / 逻辑核心';
  }
  td:nth-child(3):before {
    content: '处理器';
  }
  td:nth-child(4):before {
    content: '内存';
  }
  td:nth-child(5):before {
    content: '运行中';
  }
  td:nth-child(6):before {
    content: '最近上报';
  }
  td:first-child {
    grid-column: 1/-1;
    font-size: 14px;
  }
  td:nth-child(3) {
    grid-column: 1/-1;
  }
  .numeric {
    text-align: left;
  }
  td:nth-child(5):before {
  }
}
</style>
