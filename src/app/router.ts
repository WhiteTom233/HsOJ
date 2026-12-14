import type { RouteRecordRaw } from 'vue-router'
import { createRouter, createWebHistory } from 'vue-router'
import { loadSession, signInUrl } from '../sites/session'

const AppLayout = () => import('../layouts/AppLayout.vue')
const HomePage = () => import('../pages/HomePage.vue')
const ProblemsPage = () => import('../pages/ProblemsPage.vue')
const ProblemDetailPage = () => import('../pages/ProblemDetailPage.vue')
const ProblemSubmitPage = () => import('../pages/ProblemSubmitPage.vue')
const ProblemEditPage = () => import('../pages/ProblemEditPage.vue')
const SubmissionsPage = () => import('../pages/SubmissionsPage.vue')
const SubmissionDetailPage = () => import('../pages/SubmissionDetailPage.vue')
const SiteProfilePage = () => import('../pages/SiteProfilePage.vue')
const SiteCommunityPage = () => import('../pages/SiteCommunityPage.vue')
const SiteBatchPage = () => import('../pages/SiteBatchPage.vue')

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/home' },
  {
    path: '/login',
    component: HomePage,
    beforeEnter: (to) => {
      const candidate =
        typeof to.query.redirect === 'string' ? to.query.redirect : '/home'
      window.location.replace(signInUrl(candidate))
      return false
    },
  },
  { path: '/register', redirect: (to) => ({ path: '/home', query: to.query }) },
  {
    path: '/',
    component: AppLayout,
    children: [
      { path: 'home', component: HomePage, meta: { title: '首页' } },
      { path: 'problems', component: ProblemsPage, meta: { title: '题库' } },
      {
        path: 'problems/new',
        component: ProblemEditPage,
        meta: { title: '新建题目', private: true },
      },
      {
        path: 'problems/:slug/submit',
        component: ProblemSubmitPage,
        meta: { title: '提交代码', private: true },
      },
      {
        path: 'problems/:slug/edit',
        component: ProblemEditPage,
        meta: { title: '编辑题目', ownerOnly: true },
      },
      {
        path: 'problems/:slug',
        component: ProblemDetailPage,
        alias: '/problem/:slug',
        meta: { title: '题目详情' },
      },
      {
        path: 'submissions',
        component: SubmissionsPage,
        meta: { title: '提交记录' },
      },
      {
        path: 'submissions/:id',
        component: SubmissionDetailPage,
        meta: { title: '提交详情' },
      },
      {
        path: 'discussions',
        component: SiteCommunityPage,
        meta: { title: '讨论' },
      },
      {
        path: 'discussions/:id',
        component: SiteCommunityPage,
        meta: { title: '讨论详情' },
      },
      {
        path: 'me',
        component: SiteProfilePage,
        meta: { title: '个人资料', private: true },
      },
      {
        path: 'batches',
        component: SiteBatchPage,
        meta: { title: '批量测试', private: true },
      },
      {
        path: 'batches/new',
        component: SiteBatchPage,
        meta: { title: '新建批量测试', private: true },
      },
      {
        path: 'batches/:batchId',
        component: SiteBatchPage,
        meta: { title: '批量测试详情', private: true },
      },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/home' },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})
router.beforeEach(async (to) => {
  if (to.meta.private || to.meta.ownerOnly) {
    const user = await loadSession()
    if (!user) {
      window.location.replace(signInUrl(to.fullPath))
      return false
    }
    if (to.meta.ownerOnly && !user.isOwner) return '/home'
  }
  return true
})

export default router
