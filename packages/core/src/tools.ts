/**
 * Client-side ("frontend") tools.
 *
 * The agent may call tools that are executed in the client: reading local
 * state, asking the user via generative UI, navigating the app...
 * AGX executes them, handles optional human approval and automatically
 * continues the run with the result.
 */

import type { AgentState, ToolCallState } from './state'

export interface ToolExecutionContext {
  toolCallId: string
  signal: AbortSignal
  getState(): AgentState
  toolCall: ToolCallState
  /** Report progress (0..1) and an optional message; surfaces as an activity. */
  reportProgress(progress: number | undefined, message?: string): void
}

export interface ToolRenderSpec {
  /** Generative UI type, e.g. 'form', 'confirm', 'select', or a custom component name. */
  type: string
  schema?: unknown
  props?: Record<string, unknown>
}

export interface ClientTool<Args = any, Result = unknown> {
  name: string
  description?: string
  /** JSON schema of the arguments (sent to the agent). */
  parameters?: Record<string, unknown>
  /** Executes the tool. If omitted, the tool waits for a TOOL_RESULT command (e.g. from UI). */
  handler?: (args: Args, ctx: ToolExecutionContext) => Result | Promise<Result>
  /** Ask a human before executing. */
  requiresApproval?: boolean | ((args: Args) => boolean)
  approvalMessage?: string | ((args: Args) => string)
  /** Render generative UI instead of (or before) executing; submission becomes the tool result. */
  render?: ToolRenderSpec | ((args: Args) => ToolRenderSpec)
  /** Continue the run automatically with the result (default true). */
  followUp?: boolean
  /** Timeout for the handler in ms. */
  timeout?: number
}

export function defineTool<Args = any, Result = unknown>(tool: ClientTool<Args, Result>): ClientTool<Args, Result> {
  return tool
}
