import '@agx-js/theme/agx.css'
import './style.css'
import { setExperienceLabels, en, zhCN } from '@agx-js/experience'
import { mountDevtoolsPanel } from '@agx-js/devtools'
import { defineAGXElements, type AGXProvider } from '@agx-js/web-components'
import { createPlaygroundAgent, type Transport } from './agent'
import { mountReact } from './react-app'
import { mountVue } from './vue-app'

const params = new URLSearchParams(location.search)
const transport = (params.get('transport') as Transport) ?? 'browser'
const lang = params.get('lang') ?? 'en'
const theme = params.get('theme') ?? ''

setExperienceLabels(lang === 'zh' ? zhCN : en)
if (theme) document.documentElement.dataset.agxTheme = theme

// ONE agent instance …
const agent = createPlaygroundAgent(transport)
void agent.connect().catch(() => undefined)

// … rendered by three UI technologies at the same time.
mountReact(document.getElementById('react-root')!, agent)
mountVue(document.getElementById('vue-root')!, agent)
defineAGXElements()
;(document.getElementById('wc-provider') as AGXProvider).agent = agent

mountDevtoolsPanel(agent)

// controls
const bind = (id: string, key: string, value: string) => {
  const el = document.getElementById(id) as HTMLSelectElement
  el.value = value
  el.addEventListener('change', () => {
    params.set(key, el.value)
    location.search = params.toString()
  })
}
bind('transport', 'transport', transport)
bind('lang', 'lang', lang)
bind('theme', 'theme', theme)
document.getElementById('reset')!.addEventListener('click', () => void agent.dispatch({ type: 'SESSION_RESET' }))

Object.assign(window, { agent })

// deep link: ?prompt=search%20AG-UI sends a message on load
const prompt = params.get('prompt')
if (prompt) setTimeout(() => void agent.sendMessage(prompt), 300)
