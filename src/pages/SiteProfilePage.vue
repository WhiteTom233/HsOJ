<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { viewer, loadSession } from '../sites/session'
const name = ref('')
const error = ref('')
const saved = ref(false)
const busy = ref(false)
onMounted(async () => {
  const actor = await loadSession()
  name.value = actor?.displayName ?? ''
})
async function save() {
  error.value = ''
  saved.value = false
  busy.value = true
  try {
    const response = await fetch('/api/me', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ displayName: name.value.trim() }),
    })
    const data = await response.json()
    if (!response.ok)
      throw new Error(data?.error?.message || data?.error || `保存失败 (${response.status})`)
    await loadSession(true)
    name.value = viewer.value?.displayName ?? name.value
    saved.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="profile-page">
    <h1>个人资料</h1>
    <form @submit.prevent="save">
      <label for="display-name">公开昵称</label>
      <input
        id="display-name"
        v-model="name"
        maxlength="40"
        required
        autocomplete="nickname"
      />
      <p>此昵称会显示在讨论中。</p>
      <button type="submit" :disabled="busy || !name.trim()">
        {{ busy ? '保存中…' : '保存昵称' }}
      </button>
      <span v-if="saved" role="status">已保存</span>
      <p v-if="error" role="alert">{{ error }}</p>
      <a
        class="signout-link"
        href="/signout-with-chatgpt?return_to=%2Fhome"
        target="_top"
        >退出登录</a
      >
    </form>
  </section>
</template>
<style scoped>
.profile-page {
  max-width: 680px;
  margin: 1.5rem auto;
  padding: 1.25rem;
  color: var(--text);
}
form {
  display: grid;
  gap: 0.7rem;
  max-width: 420px;
}
input {
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: inherit;
}
button {
  justify-self: start;
  padding: 0.55rem 0.9rem;
  border: 0;
  border-radius: 6px;
  background: #2563eb;
  color: white;
  cursor: pointer;
}
button:disabled {
  opacity: 0.6;
  cursor: wait;
}
.signout-link {
  justify-self: start;
  margin-top: 0.35rem;
  color: var(--muted);
  font-size: 14px;
  text-decoration: underline;
  text-underline-offset: 3px;
}
p {
  margin: 0;
  color: var(--muted);
}
</style>
