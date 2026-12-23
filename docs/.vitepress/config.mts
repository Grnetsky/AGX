import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'

const pkg = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url))

export default defineConfig({
  lang: 'zh-CN',
  title: 'AGX',
  description: 'Agent Experience Layer —— 把 Agent 协议、状态与交互逻辑从 UI 框架中解耦',
  cleanUrls: true,
  lastUpdated: true,
  // 方法论笔记和 PDF 不属于站点内容
  srcExclude: ['AI分析项目与修改代码的方法论.md', '**/*.pdf'],
  rewrites: { 'technical/README.md': 'technical/index.md' },
  // technical/ 中有指向仓库根 README 的链接，站点外的链接不算死链
  ignoreDeadLinks: [/README$/, /^\.\.\/\.\.\//],

  head: [['link', { rel: 'icon', href: '/logo.svg' }]],

  markdown: {
    lineNumbers: false,
    theme: { light: 'github-light', dark: 'github-dark' },
    config(md) {
      // 行内代码里的 {{ }} 不应被 Vue 当作插值（代码块默认已处理）
      const render = md.renderer.rules.code_inline!
      md.renderer.rules.code_inline = (tokens, idx, options, env, self) =>
        render(tokens, idx, options, env, self).replace(/^<code/, '<code v-pre')
    },
  },

  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: '指南', link: '/guide/introduction', activeMatch: '/guide/' },
      { text: '包文档', link: '/packages/', activeMatch: '/packages/' },
      { text: '实现原理', link: '/technical/', activeMatch: '/technical/' },
      { text: '在线演示', link: '/guide/playground' },
      { text: '设计规范', link: '/spec' },
    ],

    sidebar: {
      '/guide/': [
        {
          text: '开始',
          items: [
            { text: '介绍', link: '/guide/introduction' },
            { text: '快速开始', link: '/guide/getting-started' },
            { text: '核心概念', link: '/guide/concepts' },
            { text: '在线演示', link: '/guide/playground' },
          ],
        },
        {
          text: '实践',
          items: [
            { text: '自定义工具调用 UI', link: '/guide/custom-tool-ui' },
            { text: '前端工具与人工审批', link: '/guide/frontend-tools' },
          ],
        },
        { text: '包文档 →', link: '/packages/' },
      ],
      '/packages/': [
        {
          text: '包文档',
          items: [
            { text: '总览', link: '/packages/' },
            { text: '@agx-js/core', link: '/packages/core' },
            { text: '@agx-js/protocol-agui', link: '/packages/protocol-agui' },
            { text: '@agx-js/experience', link: '/packages/experience' },
            { text: '@agx-js/react', link: '/packages/react' },
            { text: '@agx-js/vue', link: '/packages/vue' },
            { text: '@agx-js/web-components', link: '/packages/web-components' },
            { text: '@agx-js/devtools', link: '/packages/devtools' },
            { text: '@agx-js/theme', link: '/packages/theme' },
          ],
        },
      ],
      '/technical/': [
        {
          text: '实现原理',
          items: [
            { text: '目录', link: '/technical/' },
            { text: '01 架构总览', link: '/technical/01-architecture' },
            { text: '02 状态模型', link: '/technical/02-state-model' },
            { text: '03 事件与 Reducer', link: '/technical/03-events-and-reducer' },
            { text: '04 Agent 运行时', link: '/technical/04-agent-runtime' },
            { text: '05 Store / Selector / Middleware', link: '/technical/05-store-selectors-middleware' },
            { text: '06 AG-UI 协议适配', link: '/technical/06-protocol-agui' },
            { text: '07 Experience 层', link: '/technical/07-experience-layer' },
            { text: '08 渲染器', link: '/technical/08-renderers' },
            { text: '09 DevTools / Replay / 测试', link: '/technical/09-devtools-replay-testing' },
            { text: '10 基础算法', link: '/technical/10-algorithms' },
            { text: '11 扩展指南', link: '/technical/11-extending' },
            { text: '12 设计取舍', link: '/technical/12-design-decisions' },
          ],
        },
      ],
    },

    outline: { level: [2, 3], label: '本页目录' },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            noResultsText: '没有找到结果',
            resetButtonTitle: '清除',
            footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
          },
        },
      },
    },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdated: { text: '最后更新' },
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '外观',
    footer: { message: 'Released under the MIT License.', copyright: 'AGX — Agent Experience Layer' },
  },

  vite: {
    resolve: {
      // 直接指向源码：修改任何包，文档站里的在线演示都会热更新
      alias: {
        '@agx-js/core': pkg('core'),
        '@agx-js/protocol-agui': pkg('protocol-agui'),
        '@agx-js/experience': pkg('experience'),
        '@agx-js/vue': pkg('vue'),
        '@agx-js/devtools': pkg('devtools'),
        '@agx-js/theme/agx.css': fileURLToPath(new URL('../../packages/theme/agx.css', import.meta.url)),
      },
    },
    ssr: { noExternal: [/^@agx-js\//] },
  },
})
