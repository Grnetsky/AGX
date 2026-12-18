import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from 'react'
import type { Agent } from '@agx-js/core'
import type { GenerativeUIExperience, ToolExperience, MessageExperience } from '@agx-js/experience'

export interface ToolRendererProps {
  experience: ToolExperience
}

export interface UIRendererProps {
  experience: GenerativeUIExperience
}

export interface MessageRendererProps {
  experience: MessageExperience
}

/** Component overrides; anything omitted falls back to the default renderer. */
export interface AGXComponents {
  /** Custom renderers per tool name ("search_web") or wildcard ("db.*"). */
  tools?: Record<string, ComponentType<ToolRendererProps>>
  /** Custom generative UI components per UI type ("chart", "card"...). */
  ui?: Record<string, ComponentType<UIRendererProps>>
  /** Replace the whole message renderer. */
  Message?: ComponentType<MessageRendererProps>
  /** Replace the text renderer (default: built-in safe markdown). */
  Text?: ComponentType<{ text: string; streaming: boolean }>
}

interface AGXContextValue {
  agent: Agent
  components: AGXComponents
}

const AGXContext = createContext<AGXContextValue | null>(null)

export interface AgentProviderProps {
  agent: Agent
  components?: AGXComponents
  children?: ReactNode
}

export function AgentProvider({ agent, components, children }: AgentProviderProps) {
  const value = useMemo(() => ({ agent, components: components ?? {} }), [agent, components])
  return <AGXContext.Provider value={value}>{children}</AGXContext.Provider>
}

export function useAGXContext(): AGXContextValue {
  const ctx = useContext(AGXContext)
  if (!ctx) throw new Error('AGX: hooks and components must be used inside <AgentProvider agent={agent}>')
  return ctx
}

/** The Agent instance from context. */
export function useAgent(): Agent {
  return useAGXContext().agent
}

export function useAGXComponents(): AGXComponents {
  return useAGXContext().components
}

export function resolveByName<C>(map: Record<string, C> | undefined, name: string): C | undefined {
  if (!map) return undefined
  if (map[name]) return map[name]
  for (const [k, v] of Object.entries(map)) {
    if (k.endsWith('*') && name.startsWith(k.slice(0, -1))) return v
  }
  return map['*']
}
