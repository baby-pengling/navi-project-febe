import type { CSSProperties } from 'react'

/// Color tokens from the Figma file's variables (`NaviTheme` in Swift).
export const T = {
  purple: 'var(--navi-primary, #7165FF)', // User-selected primary
  onPrimary: 'var(--navi-on-primary, #FFFFFF)',
  ink: '#19191C', // Black/Main
  dark: '#2E434E', // Dark
  grayMain: '#6B7B86', // Gray/Main
  primaryText: '#455E6A', // Primary/Main
  blue: '#3366CC', // Blue/Main
  blueLight: '#E8F0FF', // Blue/Light
  /** Floating widget surface behind its white cards. */
  widgetBackground: '#FAFAFA', // White/Bg
  /** Selected day column in the month grid. */
  selectedCell: 'var(--navi-selected, #F6F5FF)',
  grayText: '#75737A', // Gray/Text
  graySecondary: '#94A0AA', // Gray/Secondary
  border: '#DBD9E0', // Gray/Border
  borderLight: '#E6EAEE', // Gray/Border-light
  lavender: 'var(--navi-soft, #ECEAFF)', // Background
  lime: 'var(--navi-dot, #D5FF63)', // Accent
  limeLight: 'var(--navi-dot-soft, #ECFFBA)', // Accent light
  green: '#2EA366', // Green/Main
  greenLight: '#E3F8E2', // Green/Light
  red: '#E5404F', // Red/Main
  redLight: '#FFE3E5', // Red/Light
  cardWhite: '#FFFFFF', // White/White
  offWhite: '#F8F9FA',
  /** Row fill inside cards (todo rows, mail rows, settings rows). */
  itemBackground: '#F8FAFB', // White/Item
  /** Main-window canvas behind the white cards. */
  canvas: '#FAFAFA', // White/Main
  /** Darker than `border` on purpose: white text on #DBD9E0 is too faint. */
  disabled: '#A9A7AF',
  /** macOS windowBackgroundColor stand-in for onboarding. */
  background: '#FAFAFA'
} as const

/// Parses `#RRGGBB` category colors; falls back to the brand purple for malformed values.
export function naviHex(hex: string): string {
  const digits = hex.startsWith('#') ? hex.slice(1) : hex
  return /^[0-9a-fA-F]{6}$/.test(digits) ? `#${digits}` : '#7165FF'
}

/// `color` at `opacity` over white (category tag washes).
export function wash(hex: string, opacity: number): string {
  if (hex.startsWith('var(')) return `color-mix(in srgb, ${hex} ${opacity * 100}%, white)`
  const color = naviHex(hex)
  const value = parseInt(color.slice(1), 16)
  const mix = (channel: number) => Math.round(255 + (channel - 255) * opacity)
  return `rgb(${mix((value >> 16) & 0xff)}, ${mix((value >> 8) & 0xff)}, ${mix(value & 0xff)})`
}

/// True for pale colors (Google's pastel calendar colors) that need dark text on top.
export function isLightColor(hex: string): boolean {
  if (hex.startsWith('var(')) return false
  const value = parseInt(naviHex(hex).slice(1), 16)
  const [r, g, b] = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45
}

/// `color` darkened toward black by `amount` (0…1).
export function shade(hex: string, amount: number): string {
  if (hex.startsWith('var(')) return `color-mix(in srgb, ${hex} ${(1 - amount) * 100}%, black)`
  const value = parseInt(naviHex(hex).slice(1), 16)
  const mix = (channel: number) => Math.round(channel * (1 - amount))
  return `rgb(${mix((value >> 16) & 0xff)}, ${mix((value >> 8) & 0xff)}, ${mix(value & 0xff)})`
}

/// Readable text color for a tinted surface: the tint itself, or a dark shade of a pale one.
export const tintText = (hex: string) => (isLightColor(hex) ? shade(hex, 0.62) : hex)
/// Background wash for a tinted block: pale colors are already light, so they wash less.
export const tintFill = (hex: string, opacity = 0.14) => (isLightColor(hex) ? wash(hex, 0.75) : wash(hex, opacity))

type Weight = 'thin' | 'light' | 'regular' | 'medium' | 'semibold' | 'bold' | 'heavy' | 'black'
const weights: Record<Weight, number> = {
  thin: 100,
  light: 300,
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  heavy: 800,
  black: 900
}

/// The Figma type styles on the bundled Paperlogy / Pretendard / Bagel Fat One (`NaviFont`).
export const F = {
  /** Figma H2/H3/H6: "Paperlogy 7 Bold". */
  title: (size: number): CSSProperties => ({ fontFamily: 'Paperlogy', fontWeight: 700, fontSize: size }),
  /** Figma H4: "Paperlogy 6 SemiBold" — card and section titles. */
  heading: (size: number): CSSProperties => ({ fontFamily: 'Paperlogy', fontWeight: 600, fontSize: size }),
  paperlogy: (size: number, weight: Weight = 'regular'): CSSProperties => ({
    fontFamily: 'Paperlogy',
    fontWeight: weights[weight],
    fontSize: size
  }),
  /** The "navi" wordmark accent inside titles. */
  wordmark: (size: number): CSSProperties => ({ fontFamily: 'Bagel Fat One', fontWeight: 400, fontSize: size }),
  body: (size: number, weight: Weight = 'regular'): CSSProperties => ({
    fontFamily: 'Pretendard',
    fontWeight: weights[weight],
    fontSize: size
  }),
  /** Tag / badge labels. Figma's Yde Street B isn't bundled; Paperlogy 7 Bold stands in. */
  tag: (size: number): CSSProperties => ({ fontFamily: 'Paperlogy', fontWeight: 700, fontSize: size }),
  /** Dashboard date chips. Figma's Geist Mono isn't bundled; the system monospace stands in. */
  mono: (size: number): CSSProperties => ({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontWeight: 700,
    fontSize: size
  })
}
