import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import { defineAsyncComponent, defineComponent, h, onMounted, watchEffect } from 'vue'
import { useData } from 'vitepress'
import '@agx-js/theme/agx.css'
import './custom.css'

// 在线演示依赖 requestAnimationFrame / localStorage，只在客户端加载
const LiveDemo = defineAsyncComponent(() => import('../components/LiveDemo.vue'))

const Layout = defineComponent({
  setup() {
    const { isDark } = useData()
    // 让 AGX 主题跟随 VitePress 的明暗切换
    onMounted(() => {
      watchEffect(() => {
        document.documentElement.dataset.agxTheme = isDark.value ? 'dark' : 'light'
      })
    })
    return () => h(DefaultTheme.Layout)
  },
})

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component('LiveDemo', LiveDemo)
  },
} satisfies Theme
