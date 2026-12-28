import { createRouter, createWebHashHistory } from 'vue-router'
import ShelfView from './views/ShelfView.vue'
import { formatPageTitle, siteConfig } from './config/site.ts'

if (!location.hash && location.search) {
  history.replaceState(history.state, '', `${location.pathname}#/${location.search}`)
}

// Hash routes work on static hosts and survive direct links and refreshes.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'shelf', component: ShelfView, meta: { title: siteConfig.name } },
    { path: '/library', name: 'library', component: () => import('./views/LibraryView.vue'), meta: { title: '我的电子书' } },
    { path: '/reading', name: 'reading', component: () => import('./views/ReadingView.vue'), meta: { title: '我的阅读' } },
    { path: '/read/:bookId', name: 'reader', component: () => import('./views/ReaderView.vue'), meta: { title: '阅读' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior(to, from, saved) {
    if (to.path === from.path) return false
    return to.name === 'reader' ? { top: 0 } : saved || { top: 0 }
  },
})

router.afterEach(to => { document.title = formatPageTitle(String(to.meta.title || siteConfig.name)) })
