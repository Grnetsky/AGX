<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, ref, nextTick } from 'vue'
import type { Agent } from '@agx-js/core'
import { AgentProvider, AgentChat, AgentStatus, AgentTask } from '@agx-js/vue'
import { createDemoAgent, DEMO_PROMPTS, type AGXEvent } from './demo-agent'
import SearchCard from './SearchCard.vue'

const props = withDefaults(
  defineProps<{
    /** 是否显示右侧 AGX 事件流 */
    showEvents?: boolean
    /** 是否用自定义组件替换 search_web 工具卡片 */
    customTools?: boolean
    height?: string
  }>(),
  { showEvents: true, customTools: false, height: '520px' },
)

const agent = shallowRef<Agent>()
const events = ref<{ seq: number; type: string; source: string; time: string }[]>([])
const logEl = ref<HTMLElement>()
let off: (() => void) | undefined
let n = 0

const components = props.customTools ? { tools: { search_web: SearchCard } } : {}

onMounted(() => {
  const a = createDemoAgent(`docs-demo-${Math.random().toString(36).slice(2, 8)}`)
  off = a.onEvent((e: AGXEvent) => {
    if (!props.showEvents) return
    events.value.push({
      seq: n++,
      type: e.type,
      source: e.source,
      time: new Date(e.timestamp).toLocaleTimeString('zh-CN', { hour12: false }),
    })
    if (events.value.length > 300) events.value.splice(0, events.value.length - 300)
    void nextTick(() => {
      if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
    })
  })
  void a.connect().catch(() => undefined)
  agent.value = a
})

onBeforeUnmount(() => {
  off?.()
  agent.value?.destroy()
})

function send(text: string) {
  void agent.value?.sendMessage(text)
}
function reset() {
  events.value = []
  void agent.value?.dispatch({ type: 'SESSION_RESET' })
}

const color = (t: string) =>
  t.startsWith('TOOL') ? 'tool' : t.startsWith('TEXT') || t.startsWith('MESSAGE') ? 'text' : t.startsWith('RUN') ? 'run' : t.startsWith('INTERRUPT') ? 'int' : ''
</script>

<template>
  <div class="live-demo" :style="{ '--demo-h': height }">
    <div class="live-demo__bar">
      <button v-for="p in DEMO_PROMPTS" :key="p.text" class="live-demo__chip" @click="send(p.text)">{{ p.label }}</button>
      <button class="live-demo__chip live-demo__chip--ghost" @click="reset">↺ 重置</button>
    </div>
    <div class="live-demo__body" :class="{ 'live-demo__body--split': showEvents }">
      <div class="live-demo__chat">
        <AgentProvider v-if="agent" :agent="agent" :components="components">
          <div class="live-demo__status"><AgentStatus /></div>
          <AgentTask />
          <AgentChat />
        </AgentProvider>
        <div v-else class="live-demo__loading">加载中…</div>
      </div>
      <div v-if="showEvents" class="live-demo__events">
        <div class="live-demo__events-title">AGX 事件流 <span>{{ events.length }}</span></div>
        <div ref="logEl" class="live-demo__log">
          <div v-for="e in events" :key="e.seq" class="live-demo__event" :data-kind="color(e.type)">
            <span class="t">{{ e.time }}</span>
            <span class="n">{{ e.type }}</span>
            <span class="s">{{ e.source }}</span>
          </div>
          <div v-if="!events.length" class="live-demo__empty">点击上方按钮，观察 Agent 事件如何流入 AGX</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-demo {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  margin: 16px 0;
  background: var(--vp-c-bg);
}
.live-demo__bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}
.live-demo__chip {
  font-size: 13px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  cursor: pointer;
  transition: border-color 0.2s;
}
.live-demo__chip:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}
.live-demo__chip--ghost {
  margin-left: auto;
  border-style: dashed;
}
.live-demo__body {
  display: grid;
  grid-template-columns: 1fr;
  height: var(--demo-h);
}
.live-demo__body--split {
  grid-template-columns: minmax(0, 1fr) 280px;
}
.live-demo__chat {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  padding: 8px 12px;
}
.live-demo__chat :deep(.agx-chat) {
  flex: 1;
  min-height: 0;
}
.live-demo__status {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
}
.live-demo__loading,
.live-demo__empty {
  color: var(--vp-c-text-3);
  font-size: 13px;
  padding: 16px;
}
.live-demo__events {
  border-left: 1px solid var(--vp-c-divider);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--vp-c-bg-alt);
}
.live-demo__events-title {
  font-size: 12px;
  font-weight: 600;
  padding: 8px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
  display: flex;
  justify-content: space-between;
}
.live-demo__log {
  flex: 1;
  overflow: auto;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  padding: 4px 0;
}
.live-demo__event {
  display: grid;
  grid-template-columns: 58px 1fr auto;
  gap: 6px;
  padding: 1px 10px;
  line-height: 1.7;
}
.live-demo__event .t,
.live-demo__event .s {
  color: var(--vp-c-text-3);
}
.live-demo__event .n {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live-demo__event[data-kind='tool'] .n { color: #d97706; }
.live-demo__event[data-kind='text'] .n { color: var(--vp-c-brand-1); }
.live-demo__event[data-kind='run'] .n { color: #16a34a; }
.live-demo__event[data-kind='int'] .n { color: #dc2626; }
@media (max-width: 760px) {
  .live-demo__body--split {
    grid-template-columns: 1fr;
    grid-template-rows: 1fr 160px;
  }
  .live-demo__events {
    border-left: none;
    border-top: 1px solid var(--vp-c-divider);
  }
}
</style>
