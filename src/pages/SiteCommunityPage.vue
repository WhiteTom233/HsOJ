<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { viewer, loadSession, signInUrl } from '../sites/session'
type Post = {
  id: string
  title: string
  content: string
  author: string
  createdAt: string
  hidden: boolean
  canEdit: boolean
  canDelete: boolean
  canModerate: boolean
  replyCount: number
}
type Reply = {
  id: string
  content: string
  author: string
  createdAt: string
  hidden: boolean
  canEdit: boolean
  canDelete: boolean
  canModerate: boolean
}
const route = useRoute(),
  router = useRouter(),
  kind = computed(() => 'discussions'),
  base = computed(() => '/discussions'),
  id = computed(() => String(route.params.id || '')),
  detail = computed(() => !!id.value)
const canPublish = computed(() => Boolean(viewer.value))
const canReply = computed(() => Boolean(viewer.value))
const posts = ref<Post[]>([]),
  post = ref<Post | null>(null),
  replies = ref<Reply[]>([]),
  offset = ref<number | null>(0),
  replyOffset = ref<number | null>(null),
  query = ref(''),
  error = ref(''),
  busy = ref(false),
  title = ref(''),
  content = ref(''),
  replyContent = ref(''),
  editId = ref(''),
  editTitle = ref(''),
  editContent = ref('')
let loadGeneration = 0
async function api(path: string, init: RequestInit = {}) {
  const r = await fetch('/api' + path, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(b?.error?.message || `请求失败 (${r.status})`)
  return b
}
function endpoint(suffix = '') {
  return `/${kind.value}${suffix}`
}
async function load(append = false) {
  const generation = ++loadGeneration
  error.value = ''
  try {
    await loadSession()
    if (detail.value) {
      const start = append ? replyOffset.value : 0
      const b = await api(
        endpoint(
          `/${encodeURIComponent(id.value)}?offset=${start ?? 0}&limit=50`,
        ),
      )
      if (generation !== loadGeneration) return
      post.value = b.post
      replies.value = append
        ? [...replies.value, ...(b.replies || [])]
        : b.replies || []
      replyOffset.value = b.nextOffset
    } else {
      const start = append ? offset.value : 0
      if (start === null) return
      const b = await api(
        endpoint(
          `?offset=${start}&limit=30&q=${encodeURIComponent(query.value.trim())}`,
        ),
      )
      if (generation !== loadGeneration) return
      posts.value = append
        ? [...posts.value, ...(b.posts || [])]
        : b.posts || []
      offset.value = b.nextOffset
    }
  } catch (e) {
    if (generation === loadGeneration) error.value = (e as Error).message
  }
}
onMounted(async () => {
  await load()
  if (location.hash === '#composer') {
    await nextTick()
    document.getElementById('composer')?.scrollIntoView({ behavior: 'smooth' })
  }
})
watch([kind, id], () => {
  post.value = null
  replies.value = []
  void load()
})
async function create() {
  busy.value = true
  error.value = ''
  try {
    const b = await api(endpoint(), {
      method: 'POST',
      body: JSON.stringify({ title: title.value, content: content.value }),
    })
    await router.push(`${base.value}/${b.post.id}`)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function reply() {
  busy.value = true
  try {
    await api(endpoint(`/${encodeURIComponent(id.value)}/replies`), {
      method: 'POST',
      body: JSON.stringify({ content: replyContent.value }),
    })
    replyContent.value = ''
    await load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function savePost() {
  if (!post.value) return
  busy.value = true
  try {
    await api(endpoint(`/${encodeURIComponent(post.value.id)}/edit`), {
      method: 'POST',
      body: JSON.stringify({
        title: editTitle.value,
        content: editContent.value,
      }),
    })
    editId.value = ''
    await load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function action(path: string, body: unknown = {}, returnToList = false) {
  busy.value = true
  try {
    await api(endpoint(path), { method: 'POST', body: JSON.stringify(body) })
    if (returnToList) await router.push('/discussions')
    else await load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
function deletePost() {
  if (!post.value || !window.confirm('确定删除这条讨论吗？此操作无法撤销。'))
    return
  void action(`/${encodeURIComponent(post.value.id)}/delete`, {}, true)
}
function setPostVisibility() {
  if (post.value)
    void action(`/${encodeURIComponent(post.value.id)}/visibility`, {
      hidden: !post.value.hidden,
    })
}
function deleteReply(reply: Reply) {
  void action(
    `/${encodeURIComponent(id.value)}/replies/${encodeURIComponent(reply.id)}/delete`,
  )
}
function setReplyVisibility(reply: Reply) {
  void action(
    `/${encodeURIComponent(id.value)}/replies/${encodeURIComponent(reply.id)}/visibility`,
    { hidden: !reply.hidden },
  )
}
function edit(p: Post) {
  editId.value = p.id
  editTitle.value = p.title
  editContent.value = p.content
}
function editReply(r: Reply) {
  const value = window.prompt('编辑回复', r.content)
  if (value !== null)
    void action(
      `/${encodeURIComponent(id.value)}/replies/${encodeURIComponent(r.id)}/edit`,
      { content: value },
    )
}
</script>
<template>
  <section class="community-page">
    <nav class="breadcrumbs">
      <RouterLink to="/discussions">讨论</RouterLink>
    </nav>
    <header class="page-heading">
      <div>
        <h1>{{ detail ? '讨论详情' : '讨论' }}</h1>
        <p class="muted">公开阅读与交流</p>
      </div>
      <RouterLink v-if="detail" class="secondary" :to="base"
        >返回列表</RouterLink
      >
    </header>
    <p v-if="error" class="error-message" role="alert">{{ error }}</p>
    <template v-if="!detail">
      <form
        v-if="canPublish"
        id="composer"
        class="card composer"
        @submit.prevent="create"
      >
        <h2>发起讨论</h2>
        <label>标题<input v-model="title" required maxlength="200" /></label
        ><label
          >正文<textarea
            v-model="content"
            required
            rows="6"
            maxlength="30000"
          ></textarea></label
        ><button
          class="primary"
          :disabled="busy || !title.trim() || !content.trim()"
        >
          {{ busy ? '发布中…' : '发布' }}
        </button>
      </form>
      <p v-else class="muted">登录后即可发起讨论。</p>
      <form class="search-row" @submit.prevent="load(false)">
        <label
          >搜索内容<input
            v-model="query"
            type="search"
            maxlength="120"
            placeholder="搜索标题和正文" /></label
        ><button class="secondary">搜索</button>
      </form>
      <div class="post-list">
        <article v-for="p in posts" :key="p.id" class="card post-card">
          <h2>
            <RouterLink :to="`${base}/${p.id}`">{{ p.title }}</RouterLink>
          </h2>
          <p class="excerpt">{{ p.content }}</p>
          <small
            >{{ p.author }} · {{ new Date(p.createdAt).toLocaleString() }} ·
            {{ p.replyCount }} 条回复</small
          ><span v-if="p.hidden">（已隐藏）</span>
        </article>
        <p v-if="!posts.length" class="empty-state">暂无内容</p>
      </div>
      <button
        v-if="offset !== null"
        class="secondary"
        :disabled="busy"
        @click="load(true)"
      >
        加载更多
      </button>
    </template>
    <template v-else-if="post">
      <article class="card post-detail">
        <template v-if="editId === post.id"
          ><input v-model="editTitle" aria-label="标题" /><textarea
            v-model="editContent"
            rows="10"
            aria-label="正文"
          ></textarea
          ><button class="primary" @click="savePost">保存</button></template
        ><template v-else
          ><h2>{{ post.title }}</h2>
          <p class="meta">
            {{ post.author }} · {{ new Date(post.createdAt).toLocaleString() }}
          </p>
          <div class="content">{{ post.content }}</div></template
        >
        <div class="actions">
          <button
            v-if="post.canEdit && editId !== post.id"
            class="secondary"
            @click="edit(post)"
          >
            编辑</button
          ><button v-if="post.canDelete" class="secondary" @click="deletePost">
            删除</button
          ><button
            v-if="post.canModerate"
            class="secondary"
            @click="setPostVisibility"
          >
            {{ post.hidden ? '恢复公开' : '隐藏' }}
          </button>
        </div>
      </article>
      <section class="replies">
        <h2>回复与评论</h2>
        <article v-for="r in replies" :key="r.id" class="card reply">
          <p class="meta">
            {{ r.author }} · {{ new Date(r.createdAt).toLocaleString() }}
          </p>
          <p class="content">{{ r.content }}</p>
          <div class="actions">
            <button v-if="r.canEdit" class="secondary" @click="editReply(r)">
              编辑</button
            ><button
              v-if="r.canDelete"
              class="secondary"
              @click="deleteReply(r)"
            >
              删除</button
            ><button
              v-if="r.canModerate"
              class="secondary"
              @click="setReplyVisibility(r)"
            >
              {{ r.hidden ? '恢复公开' : '隐藏' }}
            </button>
          </div>
        </article>
        <button
          v-if="replyOffset !== null"
          class="secondary"
          :disabled="busy"
          @click="load(true)"
        >
          加载更多回复
        </button>
        <form v-if="canReply" class="card composer" @submit.prevent="reply">
          <label
            >写回复<textarea
              v-model="replyContent"
              rows="4"
              required
              maxlength="10000"
            ></textarea></label
          ><button class="primary" :disabled="busy || !replyContent.trim()">
            回复
          </button>
        </form>
        <p v-else class="muted">登录后即可参与回复。</p>
      </section>
    </template>
  </section>
</template>
<style scoped>
.community-page {
  max-width: 900px;
  margin: auto;
  padding: 22px 0;
}
.breadcrumbs {
  margin-bottom: 14px;
  color: var(--muted);
}
.breadcrumbs a {
  margin-right: 8px;
}
.page-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.composer,
.post-card,
.post-detail,
.reply {
  padding: 16px;
  margin: 14px 0;
}
.composer label {
  display: grid;
  gap: 6px;
  margin: 12px 0;
}
.composer input,
.composer textarea,
.post-detail input,
.post-detail textarea {
  width: 100%;
  font: inherit;
  padding: 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-raised);
}
.post-card h2,
.post-detail h2 {
  margin-top: 0;
}
.post-card a {
  color: inherit;
}
.excerpt {
  white-space: pre-wrap;
  max-height: 5em;
  overflow: hidden;
}
.meta,
small {
  color: var(--muted);
}
.content {
  white-space: pre-wrap;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}
.empty-state {
  text-align: center;
  padding: 28px;
  color: var(--muted);
}
@media (max-width: 600px) {
  .community-page {
    padding: 14px;
  }
  .page-heading {
    align-items: flex-start;
  }
}
</style>
