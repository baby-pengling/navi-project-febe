export const SHAPES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'] as const
export type AgentShape = typeof SHAPES[number]
const LEGACY_SHAPES: Record<string, AgentShape> = { dome: 'A', cloud: 'B', square: 'C', bean: 'D', star: 'E' }
export const TEXTURES = ['basic', 'jelly', 'fluffy', 'glow', 'clay', 'ice', 'gem', 'icecream', 'knit', 'donut', 'metal', 'balloon'] as const
export type AgentTexture = typeof TEXTURES[number]

export const COLOR_PAIRS = [
  { id: 'purple', main: '#7165FF', primary: '#7165FF', dot: '#D5FF63' },
  { id: 'coral', main: '#FF756B', primary: '#BD4138', dot: '#FFD657' },
  { id: 'blue', main: '#7799FF', primary: '#355CBF', dot: '#FFFFFF' },
  { id: 'mint', main: '#67D5B9', primary: '#087662', dot: '#4C3BFF' },
  { id: 'yellow', main: '#FFCE55', primary: '#866000', dot: '#7165FF' },
  { id: 'pink', main: '#F5ADBF', primary: '#A33C62', dot: '#4269EF' },
  { id: 'teal', main: '#006C63', primary: '#006C63', dot: '#FF756B' }
] as const
export type AgentColor = typeof COLOR_PAIRS[number]['id']
export type AgentAppearance = { shape: AgentShape; color: AgentColor; texture: AgentTexture }
export const DEFAULT_APPEARANCE: AgentAppearance = { shape: 'A', color: 'purple', texture: 'basic' }

export function hasSavedAppearance(metadata: Record<string, unknown> | undefined): boolean {
  return (SHAPES.some((shape) => shape === metadata?.navi_agent_shape) || typeof metadata?.navi_agent_shape === 'string' && metadata.navi_agent_shape in LEGACY_SHAPES)
    && COLOR_PAIRS.some((pair) => pair.id === metadata?.navi_agent_color)
}

export function readAppearance(metadata: Record<string, unknown> | undefined): AgentAppearance {
  const shape = SHAPES.find((value) => value === metadata?.navi_agent_shape) ?? LEGACY_SHAPES[String(metadata?.navi_agent_shape)] ?? DEFAULT_APPEARANCE.shape
  const color = COLOR_PAIRS.find((value) => value.id === metadata?.navi_agent_color)?.id ?? DEFAULT_APPEARANCE.color
  const texture = TEXTURES.find((value) => value === metadata?.navi_agent_texture) ?? DEFAULT_APPEARANCE.texture
  return { shape, color, texture }
}

export function applyAppearance(appearance: AgentAppearance): void {
  const pair = COLOR_PAIRS.find((value) => value.id === appearance.color) ?? COLOR_PAIRS[0]
  const soft = (hex: string, opacity: number) => {
    const value = parseInt(hex.slice(1), 16)
    const mix = (shift: number) => Math.round(255 + (((value >> shift) & 255) - 255) * opacity)
    return `rgb(${mix(16)}, ${mix(8)}, ${mix(0)})`
  }
  const root = document.documentElement
  root.style.setProperty('--navi-primary', pair.main)
  const rgb = parseInt(pair.main.slice(1), 16)
  const luminance = (0.2126 * ((rgb >> 16) & 255) + 0.7152 * ((rgb >> 8) & 255) + 0.0722 * (rgb & 255)) / 255
  root.style.setProperty('--navi-on-primary', luminance > 0.65 ? '#19191C' : '#FFFFFF')
  root.style.setProperty('--navi-mascot-main', pair.main)
  root.style.setProperty('--navi-soft', soft(pair.main, 0.14))
  root.style.setProperty('--navi-dot', pair.dot)
  root.style.setProperty('--navi-dot-soft', soft(pair.dot, 0.38))
  root.style.setProperty('--navi-selected', soft(pair.main, 0.07))
  root.dataset.naviShape = appearance.shape
  root.dataset.naviTexture = appearance.texture
  root.dispatchEvent(new Event('navi-appearance-change'))
}
