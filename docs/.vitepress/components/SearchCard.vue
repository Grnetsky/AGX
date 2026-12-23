<script setup lang="ts">
import { computed } from 'vue'
import type { ToolExperience } from '@agx-js/experience'

// 自定义工具组件只接收一个 prop：这个工具调用的 Experience
const props = defineProps<{ experience: ToolExperience }>()
const t = computed(() => props.experience)

const query = computed(() => (t.value.arguments as { query?: string } | undefined)?.query ?? '')
const results = computed<{ title: string; url: string }[]>(() => {
  let r = t.value.result as unknown
  if (typeof r === 'string') {
    try {
      r = JSON.parse(r)
    } catch {
      return []
    }
  }
  return (r as { results?: { title: string; url: string }[] } | undefined)?.results ?? []
})
</script>

<template>
  <div class="search-card" :data-status="t.status">
    <div class="search-card__head">
      <span class="search-card__icon">🔍</span>
      <span v-if="t.isStreamingArgs">正在生成查询…</span>
      <span v-else>搜索 <b>{{ query }}</b></span>
      <span class="search-card__badge">{{ t.statusLabel }}</span>
    </div>
    <div v-if="t.isRunning" class="search-card__skeleton"><i /><i /><i /></div>
    <ul v-else-if="results.length" class="search-card__list">
      <li v-for="r in results" :key="r.url">
        <a :href="r.url" target="_blank" rel="noreferrer">{{ r.title }}</a>
        <small>{{ r.url }}</small>
      </li>
    </ul>
    <div v-if="t.error" class="search-card__error">
      {{ t.error.message }}
      <button v-if="t.canRetry" @click="t.retry()">重试</button>
    </div>
  </div>
</template>

<style scoped>
.search-card {
  border: 1px solid var(--vp-c-brand-soft);
  background: linear-gradient(135deg, var(--vp-c-brand-soft), transparent 60%);
  border-radius: 10px;
  padding: 10px 12px;
  margin: 6px 0;
  font-size: 14px;
}
.search-card__head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.search-card__badge {
  margin-left: auto;
  font-size: 12px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
}
.search-card__skeleton i {
  display: block;
  height: 10px;
  margin-top: 8px;
  border-radius: 4px;
  background: var(--vp-c-divider);
  animation: pulse 1s infinite alternate;
}
.search-card__skeleton i:nth-child(2) { width: 80%; }
.search-card__skeleton i:nth-child(3) { width: 60%; }
@keyframes pulse { to { opacity: 0.4; } }
.search-card__list {
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
}
.search-card__list li {
  display: flex;
  flex-direction: column;
  padding: 4px 0;
  margin: 0;
  border-top: 1px dashed var(--vp-c-divider);
}
.search-card__list small {
  color: var(--vp-c-text-3);
}
.search-card__error {
  color: var(--vp-c-danger-1);
  margin-top: 6px;
}
</style>
