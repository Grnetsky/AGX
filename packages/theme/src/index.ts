/**
 * @agx-js/theme — design tokens + helpers. The stylesheet lives in `@agx-js/theme/agx.css`.
 */

export interface AGXThemeTokens {
  accent?: string
  accentContrast?: string
  bg?: string
  surface?: string
  surface2?: string
  border?: string
  text?: string
  textMuted?: string
  success?: string
  warning?: string
  danger?: string
  radius?: string
  radiusSm?: string
  gap?: string
  font?: string
  fontMono?: string
  fontSize?: string
  userBubble?: string
  userText?: string
}

const VAR_NAMES: Record<keyof AGXThemeTokens, string> = {
  accent: '--agx-accent',
  accentContrast: '--agx-accent-contrast',
  bg: '--agx-bg',
  surface: '--agx-surface',
  surface2: '--agx-surface-2',
  border: '--agx-border',
  text: '--agx-text',
  textMuted: '--agx-text-muted',
  success: '--agx-success',
  warning: '--agx-warning',
  danger: '--agx-danger',
  radius: '--agx-radius',
  radiusSm: '--agx-radius-sm',
  gap: '--agx-gap',
  font: '--agx-font',
  fontMono: '--agx-font-mono',
  fontSize: '--agx-font-size',
  userBubble: '--agx-user-bubble',
  userText: '--agx-user-text',
}

/** Converts tokens to a CSS custom-property map (usable as an inline style object). */
export function themeToCSSVariables(tokens: AGXThemeTokens): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(tokens)) {
    if (v !== undefined) out[VAR_NAMES[k as keyof AGXThemeTokens]] = v
  }
  return out
}

/** Applies tokens on an element (or document root). */
export function applyTheme(tokens: AGXThemeTokens, element?: { style: { setProperty(n: string, v: string): void } }): void {
  const el = element ?? (globalThis as { document?: { documentElement: { style: { setProperty(n: string, v: string): void } } } }).document?.documentElement
  if (!el) return
  for (const [name, value] of Object.entries(themeToCSSVariables(tokens))) el.style.setProperty(name, value)
}

export const presets = {
  indigo: { accent: '#4f46e5' },
  violet: { accent: '#7c3aed' },
  emerald: { accent: '#059669' },
  rose: { accent: '#e11d48' },
  slate: { accent: '#334155' },
} satisfies Record<string, AGXThemeTokens>
