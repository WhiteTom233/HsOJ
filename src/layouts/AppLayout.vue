<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { useTheme } from '../shared/theme/useTheme'
import { loadSession, signInUrl, viewer } from '../sites/session'

const route = useRoute()
const { isDark, cycleTheme } = useTheme()
const menuOpen = ref(false)
void loadSession()
const links = [
  { label: '首页', to: '/home' },
  { label: '题库', to: '/problems' },
  { label: '讨论', to: '/discussions' },
  { label: '批量测试', to: '/batches' },
  { label: '提交记录', to: '/submissions' },
]
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-inner">
        <RouterLink class="brand" to="/home" aria-label="HsOJ 首页">
          <svg class="brand-mark" viewBox="0 0 36 36" aria-hidden="true">
            <rect width="36" height="36" rx="10" fill="currentColor" />
            <path
              d="m14 10-6 8 6 8m8-16 6 8-6 8m-1-18-6 20"
              fill="none"
              stroke="white"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <span>HsOJ</span>
        </RouterLink>
        <nav class="top-navigation" aria-label="主导航">
          <RouterLink
            v-for="item in links"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            >{{ item.label }}</RouterLink
          >
        </nav>
        <div class="toolbar">
          <RouterLink
            v-if="viewer"
            class="profile-link"
            to="/me"
            aria-label="个人资料"
            title="个人资料"
          >
            <span class="user-avatar">{{
              viewer.displayName.slice(0, 1).toUpperCase()
            }}</span><span class="user-name">{{ viewer.displayName }}</span>
          </RouterLink>
          <a
            v-else
            class="login-link"
            :href="signInUrl(route.fullPath)"
            target="_top"
            >登录</a
          >
          <button
            class="icon-button theme-button"
            type="button"
            @click="cycleTheme"
            :aria-label="isDark ? '切换到浅色主题' : '切换到深色主题'"
            :title="isDark ? '切换到浅色主题' : '切换到深色主题'"
          >
            <svg v-if="isDark" viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path
                d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"
              />
            </svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M20.5 15.5A8.5 8.5 0 0 1 8.5 3.5 8.5 8.5 0 1 0 20.5 15.5Z"
              />
            </svg>
          </button>
          <button
            class="icon-button mobile-menu-button"
            type="button"
            :aria-expanded="menuOpen"
            aria-label="打开导航"
            @click="menuOpen = !menuOpen"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
        </div>
      </div>
      <nav v-if="menuOpen" class="mobile-navigation" aria-label="移动主导航">
        <RouterLink
          v-for="item in links"
          :key="item.to"
          :to="item.to"
          @click="menuOpen = false"
          >{{ item.label }}</RouterLink
        >
      </nav>
    </header>
    <main
      :class="[
        'content',
        {
          'content-wide':
            route.path.endsWith('/edit') || route.path.endsWith('/new'),
        },
      ]"
    >
      <RouterView />
    </main>
    <footer class="site-footer">
      <span class="footer-brand">HsOJ</span><span>程序设计练习与评测</span
      ><span class="footer-separator">·</span
      ><RouterLink to="/judge-status">评测机状态</RouterLink>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.topbar-inner {
  height: 68px;
  max-width: 1220px;
  margin: auto;
  padding: 0 24px;
  display: flex;
  align-items: center;
  gap: 42px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #173b78;
  font-size: 21px;
  font-weight: 800;
  letter-spacing: -0.04em;
  white-space: nowrap;
}
.brand-mark {
  width: 36px;
  height: 36px;
  color: #2563eb;
}
.top-navigation {
  height: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
}
.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  height: 100%;
  padding: 0 13px;
  color: var(--muted);
  font-size: 15px;
  font-weight: 550;
  white-space: nowrap;
  transition: color 0.16s;
}
.nav-item:hover,
.nav-item.router-link-active {
  color: var(--primary);
}
.nav-item.router-link-active:after {
  position: absolute;
  right: 13px;
  bottom: 0;
  left: 13px;
  height: 2px;
  border-radius: 3px 3px 0 0;
  background: var(--primary);
  content: '';
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 13px;
}
.login-link {
  display: grid;
  place-items: center;
  min-width: 72px;
  height: 38px;
  padding: 0 15px;
  border: 1px solid #2563eb;
  border-radius: 8px;
  background: #2563eb;
  color: white;
  font-size: 14px;
  font-weight: 650;
}
.login-link:hover {
  background: #1d4ed8;
}
.profile-link {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--text);
  text-decoration: none;
}
.user-avatar {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 50%;
  background: var(--primary-soft);
  color: var(--primary);
  font-size: 14px;
  font-weight: 700;
}
.user-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
}
.icon-button {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.icon-button:hover {
  background: var(--surface-muted);
  color: var(--text);
}
.icon-button svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.mobile-menu-button,
.mobile-navigation {
  display: none;
}
.content {
  max-width: 1220px;
  min-height: calc(100vh - 130px);
  margin: 0 auto;
  padding: 0 24px;
}
.content-wide {
  max-width: 1960px;
  padding: 0 8px;
}
.site-footer {
  display: flex;
  justify-content: center;
  gap: 8px;
  padding: 20px 16px 26px;
  color: var(--muted);
  font-size: 13px;
}
.footer-brand {
  color: var(--primary);
  font-weight: 750;
}
.site-footer a {
  color: var(--muted);
  text-decoration: none;
}
.site-footer a:hover {
  color: var(--primary);
}
.footer-separator {
  color: var(--border);
}
:root[data-theme='dark'] .brand {
  color: #f1f6ff;
}
@media (max-width: 860px) {
  .topbar-inner {
    height: 64px;
    gap: 24px;
    padding: 0 20px;
  }
  .top-navigation {
    gap: 0;
  }
  .nav-item {
    padding: 0 9px;
    font-size: 14px;
  }
  .nav-item.router-link-active:after {
    right: 9px;
    left: 9px;
  }
  .user-name {
    display: none;
  }
  .content {
    padding: 0 20px;
  }
}
@media (max-width: 650px) {
  .topbar-inner {
    height: 62px;
    gap: 12px;
    padding: 0 16px;
  }
  .brand {
    gap: 8px;
    font-size: 19px;
  }
  .brand-mark {
    width: 33px;
    height: 33px;
  }
  .top-navigation {
    display: none;
  }
  .toolbar {
    margin-left: auto;
    gap: 7px;
  }
  .mobile-menu-button {
    display: grid;
  }
  .mobile-navigation {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 8px 16px 14px;
    border-top: 1px solid var(--border);
  }
  .mobile-navigation a {
    padding: 11px 12px;
    border-radius: 7px;
    color: var(--text);
    font-size: 15px;
  }
  .mobile-navigation a.router-link-active {
    background: var(--primary-soft);
    color: var(--primary);
  }
  .content {
    padding: 0 16px;
  }
  .content-wide {
    max-width: 1960px;
    padding: 0 8px;
  }
  .site-footer {
    padding-bottom: 20px;
  }
}
</style>
