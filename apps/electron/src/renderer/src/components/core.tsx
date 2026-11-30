import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { F, T, naviHex, wash } from '@/lib/theme'
import { DEFAULT_APPEARANCE, SHAPES, TEXTURES, type AgentShape, type AgentTexture } from '@/lib/appearance'
import { addDays, addMonths, format, isSameDay, startOfMonth, startOfWeek } from '@/lib/dates'
import type { NaviCategory } from '@/data/types'

// Port of DesignSystem/NaviComponents.swift.

const iconURLs = import.meta.glob<string>('../assets/icons/*.svg', { eager: true, import: 'default', query: '?url' })
const CUSTOM_LETTER_PATHS: Partial<Record<AgentShape, string>> = {
  A: 'M58 9 C72 9 84 17 91 30 L103 54 C111 69 104 84 91 91 C79 97 67 91 58 85 C49 92 36 97 24 91 C10 83 9 67 17 52 L30 28 C37 16 46 9 58 9 Z',
  I: 'M57 10 H63 C79 10 88 21 88 36 V66 C88 83 78 93 62 93 H58 C42 93 32 83 32 66 V36 C32 21 42 10 57 10 Z',
  J: 'M35 12 H83 C96 12 104 22 104 34 C104 44 98 49 91 54 V68 C91 86 78 95 57 95 H37 C23 95 16 87 16 76 C16 65 23 57 35 54 V48 C23 48 16 40 16 30 C16 20 24 12 35 12 Z',
  L: 'M41 8 C58 8 70 20 70 37 V42 C87 43 97 55 97 71 C97 84 87 92 73 92 H35 C21 92 13 82 13 68 V37 C13 20 25 8 41 8 Z',
  T: 'M33 12 H87 C102 12 109 23 109 35 C109 47 102 55 91 58 H88 V77 C88 89 79 95 67 95 H53 C41 95 32 89 32 77 V58 H29 C18 55 11 47 11 35 C11 23 18 12 33 12 Z',
  Y: 'M19 12 C31 3 47 6 58 17 C70 6 87 3 100 12 C112 21 114 37 105 52 L87 70 V79 C87 90 78 96 66 96 H50 C38 96 31 89 31 78 V67 L14 50 C4 35 7 21 19 12 Z',
  Z: 'M34 14 H83 C96 14 104 24 104 36 C104 46 98 53 88 61 L83 65 C95 66 103 74 103 83 C103 92 95 96 83 96 H34 C21 96 16 88 16 78 C16 67 21 60 32 51 L38 46 H34 C22 46 16 39 16 30 C16 21 23 14 34 14 Z'
}

export function asset(name: string): string {
  return iconURLs[`../assets/icons/${name}.svg`] ?? ''
}

/// A Figma "Icon" component glyph: a template SVG in a square slot, tinted by `color`.
export function NaviIcon({ name, size = 15, width, height, style }: {
  name: string
  size?: number
  width?: number
  height?: number
  style?: CSSProperties
}) {
  const url = `url("${asset(name)}")`
  return (
    <span
      aria-hidden
      className="navi-icon"
      style={{ width: width ?? size, height: height ?? size, WebkitMaskImage: url, maskImage: url, ...style }}
    />
  )
}

/// A full-color asset (logos, mascot, filled star).
export function NaviImage({ name, width, height, style, alt = '' }: {
  name: string
  width?: number
  height?: number
  style?: CSSProperties
  alt?: string
}) {
  return (
    <img
      src={asset(name)}
      alt={alt}
      draggable={false}
      style={{ width, height, objectFit: 'contain', flexShrink: 0, display: 'block', ...style }}
    />
  )
}

export function NaviLogoMark({ width }: { width: number }) {
  return <svg aria-label="navi" role="img" viewBox="0 0 30 30" width={width} height={width} style={{ display: 'block', flexShrink: 0 }}>
    <path d="M15 0C23.2842 0 30 6.7158 30 15c0 .4335-.0184.8627-.0541 1.2869-.1693 1.9914-2.5445 2.5201-3.9408 1.0901-.5937-.608-.8496-1.4568-.8438-2.3067v-.0703c0-5.6119-4.5492-10.1611-10.1611-10.1611S4.8389 9.3881 4.8389 15 9.3881 25.1611 15 25.1611c1.0666 0 2.095-.1642 3.061-.4689 1.0782-.3401 2.3008-.1854 3.0907.6236 1.1094 1.1363.9083 3.0174-.5654 3.6093A14.96 14.96 0 0 1 15 30C6.7157 30 0 23.2843 0 15S6.7158 0 15 0Z" fill={T.purple} />
    <circle cx="25.8317" cy="23.5478" r="2.90323" fill={T.lime} />
  </svg>
}

export function NaviMascot({ width, shape, texture, main, dot }: { width: number; shape?: AgentShape; texture?: AgentTexture; main?: string; dot?: string }) {
  const mascotRef = useRef<SVGSVGElement>(null)
  const eyesRef = useRef<SVGGElement>(null)
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [currentShape, setCurrentShape] = useState<AgentShape>(() => {
    const stored = document.documentElement.dataset.naviShape
    return SHAPES.find((item) => item === stored) ?? DEFAULT_APPEARANCE.shape
  })
  const [currentTexture, setCurrentTexture] = useState<AgentTexture>(() => TEXTURES.find((item) => item === document.documentElement.dataset.naviTexture) ?? DEFAULT_APPEARANCE.texture)
  const requestedShape = shape ?? currentShape
  const [displayShape, setDisplayShape] = useState<AgentShape>(requestedShape)
  const [morphing, setMorphing] = useState(false)

  useEffect(() => {
    if (requestedShape === displayShape) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDisplayShape(requestedShape)
      return
    }
    setMorphing(false)
    const frame = requestAnimationFrame(() => setMorphing(true))
    const swap = window.setTimeout(() => setDisplayShape(requestedShape), 160)
    const finish = window.setTimeout(() => setMorphing(false), 460)
    return () => { cancelAnimationFrame(frame); clearTimeout(swap); clearTimeout(finish) }
  }, [requestedShape])

  useEffect(() => {
    const update = () => {
      if (!shape) setCurrentShape(SHAPES.find((item) => item === document.documentElement.dataset.naviShape) ?? DEFAULT_APPEARANCE.shape)
      if (!texture) setCurrentTexture(TEXTURES.find((item) => item === document.documentElement.dataset.naviTexture) ?? DEFAULT_APPEARANCE.texture)
    }
    document.documentElement.addEventListener('navi-appearance-change', update)
    return () => document.documentElement.removeEventListener('navi-appearance-change', update)
  }, [shape, texture])

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    let pointer = { x: 0, y: 0 }
    const moveEyes = () => {
      const rect = mascotRef.current?.getBoundingClientRect()
      if (!rect || !eyesRef.current || rect.width === 0) return
      const dx = pointer.x - (rect.left + rect.width / 2)
      const dy = pointer.y - (rect.top + rect.height / 2)
      const distance = Math.hypot(dx, dy) || 1
      const amount = Math.min(distance / 110, 1) * 3.5
      eyesRef.current.setAttribute('transform', `translate(${(dx / distance * amount).toFixed(2)} ${(dy / distance * amount).toFixed(2)})`)
      frame = 0
    }
    const onMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(moveEyes)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(frame)
    }
  }, [])

  const bounce = () => {
    const element = mascotRef.current
    if (!element) return
    element.classList.remove('navi-bounce')
    void element.getBoundingClientRect()
    element.classList.add('navi-bounce')
  }

  const material = texture ?? currentTexture
  const letter = displayShape
  const narrowLetterPath = CUSTOM_LETTER_PATHS[letter]
  const letterProps = { x: 58, y: 87, textAnchor: 'middle' as const, textLength: 70, lengthAdjust: 'spacingAndGlyphs' as const, fontFamily: 'Arial Rounded MT Bold, Trebuchet MS, system-ui, sans-serif', fontSize: 84, fontWeight: 900, strokeWidth: 22, strokeLinejoin: 'round' as const, paintOrder: 'stroke fill' as const }
  return <svg ref={mascotRef} onPointerDown={bounce} onAnimationEnd={() => mascotRef.current?.classList.remove('navi-bounce')} role="img" aria-label={`navi 캐릭터, ${material} 재질`} className={`navi-mascot shape-current navi-texture-${material}${morphing ? ' navi-morphing' : ''}`} viewBox="0 0 120 100" width={width} height={width * 100 / 120} style={{ flexShrink: 0, overflow: 'visible', '--mascot-main': main ?? 'var(--navi-mascot-main, #7165FF)', '--mascot-dot': dot ?? T.lime } as CSSProperties}>
    <defs>
      <mask id={`${uid}-body`} maskUnits="userSpaceOnUse" x="0" y="0" width="110" height="100">
        {narrowLetterPath ? <path d={narrowLetterPath} fill="white" /> : <>
          <text {...letterProps} fill="white" stroke="white">{letter}</text>
          <ellipse cx="58" cy="51" rx="37" ry="23" fill="white" />
        </>}
      </mask>
      <linearGradient id={`${uid}-metal`} x1="0" y1="0" x2=".9" y2="1">
        <stop offset="0" stopColor="white" stopOpacity=".62" />
        <stop offset=".18" stopColor="white" stopOpacity=".04" />
        <stop offset=".4" stopColor="black" stopOpacity=".23" />
        <stop offset=".68" stopColor="white" stopOpacity=".36" />
        <stop offset="1" stopColor="black" stopOpacity=".3" />
      </linearGradient>
      <radialGradient id={`${uid}-balloon`} cx=".28" cy=".18" r=".9">
        <stop offset="0" stopColor="white" stopOpacity=".78" />
        <stop offset=".28" stopColor="white" stopOpacity=".16" />
        <stop offset=".8" stopColor="black" stopOpacity=".05" />
        <stop offset="1" stopColor="black" stopOpacity=".25" />
      </radialGradient>
    </defs>
    <g className="navi-mascot-body">
      {narrowLetterPath ? <path d={narrowLetterPath} fill="var(--mascot-main)" /> : <>
        <text className="navi-shape-letter" {...letterProps}>{letter}</text>
        <ellipse cx="58" cy="51" rx="37" ry="23" fill="var(--mascot-main)" />
      </>}
    </g>
    {(material === 'metal' || material === 'balloon') && <rect x="0" y="0" width="110" height="100" fill={`url(#${uid}-${material})`} mask={`url(#${uid}-body)`} pointerEvents="none" />}
    {material === 'balloon' && <ellipse cx="39" cy="31" rx="12" ry="4" fill="white" opacity=".4" transform="rotate(-20 39 31)" mask={`url(#${uid}-body)`} pointerEvents="none" />}
    <g transform={letter === 'L' ? 'translate(-17 0)' : letter === 'A' ? 'translate(0 -6)' : letter === 'I' || letter === 'T' || letter === 'Y' ? 'translate(0 -8)' : undefined}>
    <circle cx="45" cy="49" r="12" fill="white"/><circle cx="75" cy="49" r="12" fill="white"/>
    <g ref={eyesRef}>
      <circle cx="41" cy="47" r="6" fill="#19191C"/><circle cx="71" cy="47" r="6" fill="#19191C"/>
      <path d="M43 43l.8 1.8L45.6 45.6l-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8L43 43Z M73 43l.8 1.8 1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8L73 43Z" fill="white" />
    </g>
    </g>
    <circle cx="111" cy="83" r="8" fill="var(--mascot-dot)"/>
  </svg>
}

export function NaviLoadingStatus({ message, compact = false }: { message: string; compact?: boolean }) {
  return <div role="status" aria-live="polite" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', minHeight: compact ? 92 : 132, flex: '1 1 auto', textAlign: 'center', ...F.body(compact ? 11 : 12, 'light'), color: T.grayText }}>
    <span className="navi-loading-logo"><NaviLogoMark width={compact ? 28 : 36} /></span>
    <span>{message}</span>
  </div>
}

export function Spinner({ small }: { small?: boolean }) {
  return <span className={small ? 'spinner small' : 'spinner'} />
}

export function Spacer() {
  return <div style={{ flex: 1, minWidth: 0 }} />
}

export function HStack({ spacing = 8, align = 'center', style, children, ...rest }: {
  spacing?: number
  align?: CSSProperties['alignItems']
  style?: CSSProperties
  children?: ReactNode
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: align, gap: spacing, ...style }} {...rest}>
      {children}
    </div>
  )
}

export function VStack({ spacing = 8, align = 'stretch', style, children, ...rest }: {
  spacing?: number
  align?: CSSProperties['alignItems']
  style?: CSSProperties
  children?: ReactNode
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: align, gap: spacing, ...style }} {...rest}>
      {children}
    </div>
  )
}

// MARK: - Popovers

/// Closes a popover when clicking outside `ref` or pressing Escape.
export function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
  return ref
}

/// SwiftUI `Menu`: a label that opens a list of actions.
export function NaviMenu({ label, items, ariaLabel, align = 'left' }: {
  label: ReactNode
  items: { title: string; action: () => void }[]
  ariaLabel?: string
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex' }}>
      <button type="button" aria-label={ariaLabel} onClick={() => setOpen((v) => !v)} style={{ display: 'flex', width: '100%' }}>
        {label}
      </button>
      {open && (
        <div className="menu fade-in" style={{ top: 'calc(100% + 4px)', [align]: 0 }}>
          {items.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => {
                setOpen(false)
                item.action()
              }}
            >
              {item.title}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// MARK: - Inputs

/// Figma "Input" sizes: regular (11pt semibold label, 14pt value), compact (10pt / 12pt).
export type FieldSize = 'regular' | 'compact'
const labelFont = (size: FieldSize) => (size === 'regular' ? F.body(11, 'semibold') : F.body(10))
const valueFont = (size: FieldSize) => (size === 'regular' ? F.body(14, 'medium') : F.body(12))

/// Figma "Input" box: a caption label above any value view, in a rounded, bordered box.
export function NaviFieldBox({ title, size = 'regular', isRequired, children, style }: {
  title: string
  size?: FieldSize
  isRequired?: boolean
  children: ReactNode
  style?: CSSProperties
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        padding: '8px 14px',
        width: '100%',
        background: T.cardWhite,
        border: `1px solid ${T.border}`,
        borderRadius: 15,
        ...style
      }}
    >
      <span style={{ ...labelFont(size), color: T.grayText, display: 'flex', gap: 3 }}>
        {title}
        {isRequired && <span style={{ color: T.red }}>*</span>}
      </span>
      <div style={{ ...valueFont(size), color: T.ink }}>{children}</div>
    </div>
  )
}

/// Figma "Input": a caption label above an editable value.
export function NaviTextField({ title, value, onChange, isSecure, isRequired, isError, size = 'regular', onSubmit, onBlur, autoFocus }: {
  title: string
  value: string
  onChange: (value: string) => void
  isSecure?: boolean
  isRequired?: boolean
  isError?: boolean
  size?: FieldSize
  onSubmit?: () => void
  onBlur?: () => void
  autoFocus?: boolean
}) {
  const [focused, setFocused] = useState(false)
  return (
    <NaviFieldBox title={title} size={size} isRequired={isRequired} style={{ borderColor: isError ? T.red : focused ? T.ink : T.border }}>
      <input
        type={isSecure ? 'password' : 'text'}
        value={value}
        aria-label={title}
        aria-invalid={isError || undefined}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); onBlur?.() }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSubmit?.()
        }}
      />
    </NaviFieldBox>
  )
}

/// Figma date/time input: the value reads "2026.09.17  17:00"; clicking opens a date and time
/// picker in a popover.
export function NaviDateField({ title, date, onChange, size = 'compact', dateOnly = false }: {
  title: string
  date: Date
  onChange: (date: Date) => void
  size?: FieldSize
  /** All-day events: pick a day only (no time row; "2026.09.17"). */
  dateOnly?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => startOfMonth(date))
  const ref = useDismiss(open, () => setOpen(false))
  const setDay = (day: Date) => {
    const next = new Date(date)
    next.setFullYear(day.getFullYear(), day.getMonth(), day.getDate())
    onChange(next)
  }
  const setTime = (hour: number, minute: number) => {
    const next = new Date(date)
    next.setHours(hour, minute, 0, 0)
    onChange(next)
  }
  const first = startOfWeek(month, 0)
  const days = Array.from({ length: 42 }, (_, index) => addDays(first, index))
  const hour = date.getHours() % 12 || 12
  const isPM = date.getHours() >= 12
  const timeSelectStyle: CSSProperties = { ...F.body(12), color: T.purple, background: T.lavender, border: 0, borderRadius: 6, padding: '6px 3px', textAlign: 'center' }
  return (
    <div ref={ref} style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <button type="button" aria-label={title} aria-expanded={open} onClick={() => { setMonth(startOfMonth(date)); setOpen((v) => !v) }} style={{ width: '100%' }}>
        <NaviFieldBox title={title} size={size}>
          {dateOnly ? format(date, 'yyyy.MM.dd') : NaviDateField.format(date)}
        </NaviFieldBox>
      </button>
      {open && (
        <div className="popover fade-in" style={{ top: 'calc(100% + 6px)', ...(title === '종료' ? { right: 0 } : { left: 0 }), width: 246, zIndex: 90, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <HStack>
            <span style={{ ...F.title(13), color: T.dark, flex: 1 }}>{format(month, 'yyyy년 M월')}</span>
            <button type="button" aria-label="이전 달" onClick={() => setMonth(addMonths(month, -1))} style={{ color: T.purple, padding: '4px 8px', background: T.lavender, borderRadius: 5 }}>‹</button>
            <button type="button" aria-label="다음 달" onClick={() => setMonth(addMonths(month, 1))} style={{ color: T.purple, padding: '4px 8px', background: T.lavender, borderRadius: 5 }}>›</button>
          </HStack>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
            {['일', '월', '화', '수', '목', '금', '토'].map((label) => <span key={label} style={{ ...F.body(10), color: T.grayText, padding: 4 }}>{label}</span>)}
            {days.map((day) => <button key={day.toISOString()} type="button" aria-label={format(day, 'yyyy년 M월 d일')} onClick={() => setDay(day)} style={{ ...F.body(11, isSameDay(day, date) ? 'bold' : 'regular'), color: isSameDay(day, date) ? T.purple : day.getMonth() === month.getMonth() ? T.ink : T.graySecondary, background: isSameDay(day, date) ? T.lavender : 'transparent', borderRadius: 5, height: 27, textAlign: 'center' }}>{day.getDate()}</button>)}
          </div>
          {!dateOnly && <HStack spacing={5}>
            <span style={{ ...F.body(11), color: T.grayText, flex: 1 }}>시간</span>
            <select aria-label="시" value={hour} onChange={(e) => setTime((Number(e.target.value) % 12) + (isPM ? 12 : 0), date.getMinutes())} style={timeSelectStyle}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{String(i + 1).padStart(2, '0')}</option>)}</select>
            <span>:</span>
            <select aria-label="분" value={date.getMinutes()} onChange={(e) => setTime(date.getHours(), Number(e.target.value))} style={timeSelectStyle}>{Array.from({ length: 60 }, (_, i) => <option key={i} value={i}>{String(i).padStart(2, '0')}</option>)}</select>
            <select aria-label="오전 오후" value={isPM ? 'PM' : 'AM'} onChange={(e) => setTime((date.getHours() % 12) + (e.target.value === 'PM' ? 12 : 0), date.getMinutes())} style={timeSelectStyle}><option>AM</option><option>PM</option></select>
          </HStack>}
          <button type="button" onClick={() => setOpen(false)} style={{ ...F.body(12, 'semibold'), color: T.onPrimary, background: T.purple, borderRadius: 7, padding: 7, textAlign: 'center' }}>적용</button>
        </div>
      )}
    </div>
  )
}
/** "2026.09.17  17:00" */
NaviDateField.format = (date: Date) => format(date, 'yyyy.MM.dd  HH:mm')

// MARK: - Buttons

/// Full-width onboarding call-to-action button.
export function NaviButton({ title, style = 'primary', isEnabled = true, isLoading = false, loadingMessage, onClick }: {
  title: string
  style?: 'primary' | 'secondary'
  isEnabled?: boolean
  isLoading?: boolean
  loadingMessage?: string
  onClick: () => void
}) {
  const background = !isEnabled ? T.disabled : style === 'primary' ? T.purple : T.lavender
  const color = !isEnabled ? T.cardWhite : style === 'primary' ? T.offWhite : T.purple
  return (
    <button
      type="button"
      disabled={!isEnabled || isLoading}
      onClick={onClick}
      className="hover-dim"
      style={{
        ...F.body(14, 'bold'),
        color,
        background,
        width: '100%',
        padding: '15px 25px',
        borderRadius: 15,
        textAlign: 'center'
      }}
    >
      {isLoading ? <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, ...F.body(11, 'light') }}><span className="navi-loading-logo" style={{ background: T.cardWhite, borderRadius: '50%', padding: 3 }}><NaviLogoMark width={21} /></span>{loadingMessage ?? `${title} 중…`}</span> : title}
    </button>
  )
}

export function NaviLinkButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="navi-link-button" onClick={onClick} style={{ ...F.body(14, 'semibold'), color: T.purple, alignSelf: 'center' }}>
      {title}
    </button>
  )
}

/// Compact tinted button used inside cards ("할 일 추가", "비밀번호 변경", "연결", "관리").
export function NaviPillButton({ title, icon, style = 'accent', size = 'regular', disabled, isLoading = false, loadingMessage, onClick }: {
  title: string
  icon?: string
  style?: 'accent' | 'success' | 'outline' | 'primary'
  /** `compact`: 28pt tall, for toolbars next to tabs. */
  size?: 'compact' | 'regular' | 'large'
  disabled?: boolean
  isLoading?: boolean
  loadingMessage?: string
  onClick: () => void
}) {
  const colors = {
    accent: [T.purple, T.lavender],
    success: [T.green, T.greenLight],
    outline: [T.grayText, T.cardWhite],
    primary: [T.cardWhite, T.purple]
  }[style]
  const radius = size === 'large' ? 10 : size === 'compact' ? 7 : 8
  return (
    <button
      type="button"
      disabled={disabled || isLoading}
      onClick={onClick}
      className="hover-dim"
      style={{
        // Toolbar (compact) buttons match the tabs: medium weight, bold only for the main action.
        ...F.body(12, size === 'compact' && style !== 'primary' ? 'medium' : 'bold'),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        color: colors[0],
        background: colors[1],
        lineHeight: '16px',
        // With a leading icon the left side looks heavier, so it gets a little less padding.
        padding: size === 'large' ? (icon ? '10px 22px 10px 18px' : '10px 25px')
          : size === 'compact' ? (icon ? '6px 14px 6px 11px' : '6px 14px')
          : icon ? '8px 18px 8px 15px' : '8px 20px',
        borderRadius: radius,
        border: style === 'outline' ? `1px solid ${T.border}` : 'none',
        flexShrink: 0,
        whiteSpace: 'nowrap',
        opacity: disabled ? 0.6 : 1
      }}
    >
      {isLoading ? <span className="navi-loading-logo" style={style === 'primary' ? { background: T.cardWhite, borderRadius: '50%', padding: 2 } : undefined}><NaviLogoMark width={20} /></span> : icon && <NaviIcon name={icon} size={13} />}
      <span style={isLoading ? F.body(10, 'light') : undefined}>{isLoading ? loadingMessage ?? `${title} 중…` : title}</span>
    </button>
  )
}

/// Figma "Icon / X" (15pt, gray) as a button.
export function NaviCloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="닫기" onClick={onClick} style={{ color: T.grayText, paddingRight: 5, display: 'flex' }}>
      <NaviIcon name="IconX" />
    </button>
  )
}

/// Figma dialog button row item: white "취소", lavender secondary, purple primary, or red destructive.
export function NaviDialogButton({ title, role = 'primary', isEnabled = true, isLoading = false, loadingMessage, onClick }: {
  title: string
  role?: 'cancel' | 'secondary' | 'primary' | 'destructive'
  isEnabled?: boolean
  isLoading?: boolean
  loadingMessage?: string
  onClick: () => void
}) {
  const [color, background] = {
    cancel: [T.ink, T.cardWhite],
    secondary: [T.purple, T.lavender],
    primary: [T.cardWhite, isEnabled ? T.purple : T.disabled],
    destructive: [T.cardWhite, isEnabled ? T.red : T.disabled]
  }[role]
  return (
    <button
      type="button"
      disabled={!isEnabled}
      onClick={onClick}
      className="hover-dim"
      style={{
        ...F.body(12, role === 'cancel' ? 'semibold' : 'bold'),
        color,
        background,
        flex: 1,
        padding: '10px 0',
        borderRadius: 10,
        border: role === 'cancel' ? `1px solid ${T.borderLight}` : 'none',
        textAlign: 'center'
      }}
    >
      {isLoading ? <span role="status" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, ...F.body(10, 'light') }}><span className="navi-loading-logo" style={{ background: T.cardWhite, borderRadius: '50%', padding: 2 }}><NaviLogoMark width={20} /></span>{loadingMessage ?? `${title} 중…`}</span> : title}
    </button>
  )
}

/// Figma "Resize Button / Compress": hides the main window and shows the floating mini widget.
export function NaviCompressButton() {
  return (
    <button
      type="button"
      title="작게 보기"
      aria-label="작게 보기"
      onClick={() => window.navi.widget.compress()}
      className="hover-dim"
      style={{
        color: T.onPrimary,
        background: T.purple,
        borderRadius: 5,
        padding: 6,
        width: 28,
        height: 27,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0
      }}
    >
      <NaviIcon name="IconCompress" size={15} style={{ transform: 'rotate(90deg)' }} />
    </button>
  )
}

// MARK: - Main window building blocks

/// White rounded card that holds each main-window section.
export function NaviPanel({ spacing = 8, horizontalPadding = 16, verticalPadding = 12, fillsHeight, children, style }: {
  spacing?: number
  horizontalPadding?: number
  verticalPadding?: number
  /** Stretch the card to the available height (Figma `flex-1` panels). */
  fillsHeight?: boolean
  children: ReactNode
  style?: CSSProperties
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing,
        padding: `${verticalPadding}px ${horizontalPadding}px`,
        width: '100%',
        flex: fillsHeight ? 1 : undefined,
        minHeight: 0,
        overflowY: fillsHeight ? 'auto' : undefined,
        background: T.cardWhite,
        borderRadius: 10,
        ...style
      }}
    >
      {children}
    </div>
  )
}

/// Figma "Frame Title": section title with an optional count tag and "전체 보기" link.
export function NaviSectionHeader({ title, tag, onViewAll }: { title: string; tag?: string; onViewAll?: () => void }) {
  return (
    <HStack spacing={10}>
      <span style={{ ...F.heading(18), color: T.ink }}>{title}</span>
      <Spacer />
      {tag && <NaviTag text={tag} />}
      {onViewAll && (
        <button
          type="button"
          onClick={onViewAll}
          style={{ ...F.body(12), color: T.grayText, display: 'flex', alignItems: 'center', gap: 5, padding: '5px 5px 5px 10px' }}
        >
          전체 보기
          <NaviIcon name="IconChevron" style={{ transform: 'rotate(-90deg)' }} />
        </button>
      )}
    </HStack>
  )
}

/// Small rounded label: lime count badges ("3/4 완료", "2개") and category chips.
export function NaviTag({ text, style = 'count', tint, fontSize }: {
  text: string
  style?: 'count' | 'category'
  /** Category tags use the user's category color: tinted text on a 14% wash. */
  tint?: string
  /** Figma uses 9pt category tags in rows and 11pt ones in pickers. */
  fontSize?: number
}) {
  const color = style === 'count' ? T.dark : tint ? tint.startsWith('var(') ? tint : naviHex(tint) : T.purple
  const background = style === 'count' ? T.limeLight : tint ? wash(tint, 0.14) : T.lavender
  return (
    <span
      className="truncate"
      style={{
        ...F.tag(fontSize ?? (style === 'count' ? 11 : 9)),
        color,
        background,
        padding: style === 'count' || fontSize !== undefined ? '5px 10px' : '2px 10px',
        borderRadius: 10,
        flexShrink: 0,
        lineHeight: 1.2
      }}
    >
      {text}
    </span>
  )
}

export function NaviCategoryTag({ category, fontSize }: { category: NaviCategory; fontSize?: number }) {
  return <NaviTag text={category.name} style="category" tint={category.color} fontSize={fontSize} />
}

/// Figma "Color picker" dropdown: the selected category's tag and a chevron.
export function NaviCategoryPicker({ categories, selection, onChange, allowsNone = true, onCreate }: {
  categories: NaviCategory[]
  selection?: NaviCategory
  onChange: (category: NaviCategory | undefined) => void
  allowsNone?: boolean
  /** Shows a "새 카테고리" field at the bottom; the created category gets selected. */
  onCreate?: (name: string) => Promise<NaviCategory | undefined>
}) {
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [isCreating, setCreating] = useState(false)
  const create = async () => {
    const name = newName.trim()
    if (!name || !onCreate || isCreating) return
    setCreating(true)
    const category = await onCreate(name)
    setCreating(false)
    if (!category) return
    setNewName('')
    onChange(category)
    setOpen(false)
  }
  const ref = useDismiss(open, () => setOpen(false))
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" aria-label="카테고리" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <HStack
          spacing={8}
          style={{ padding: '5px 8px', background: T.cardWhite, borderRadius: 10, border: `1px solid ${T.border}` }}
        >
          {selection ? (
            <NaviCategoryTag category={selection} fontSize={11} />
          ) : (
            <span style={{ ...F.body(11), color: T.grayText, padding: '5px 10px' }}>없음</span>
          )}
          <span style={{ color: T.ink, display: 'flex' }}>
            <NaviIcon name="IconChevron" />
          </span>
        </HStack>
      </button>
      {open && <div className="menu fade-in" style={{ top: 'calc(100% + 4px)', right: 0, zIndex: 80, minWidth: 160 }}>
        {allowsNone && <button type="button" className="category-none-option" onClick={() => { onChange(undefined); setOpen(false) }} style={{ ...F.body(12), color: T.ink, background: T.itemBackground, borderRadius: 6 }}>카테고리 없음</button>}
        {categories.map((category) => <button key={category.id} type="button" onClick={() => { onChange(category); setOpen(false) }}><NaviCategoryTag category={category} fontSize={11} /></button>)}
        {onCreate && (
          <input
            value={newName}
            placeholder={isCreating ? '추가하는 중…' : '+ 새 카테고리 (Enter)'}
            aria-label="새 카테고리 이름"
            maxLength={30}
            disabled={isCreating}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void create()
              if (e.key === 'Escape') setOpen(false)
            }}
            style={{ ...F.body(12), color: T.ink, padding: '6px 8px', marginTop: 4, border: `1px dashed ${T.border}`, borderRadius: 6, background: T.cardWhite }}
          />
        )}
      </div>}
    </div>
  )
}

/// Side-panel title row ("새 할 일", "새 일정"): H4 title, close X, and a divider below.
export function NaviPanelHeader({ title, onClose }: { title: string; onClose?: () => void }) {
  return (
    <VStack spacing={10}>
      <HStack>
        <span style={{ ...F.heading(18), color: T.ink }}>{title}</span>
        <Spacer />
        {onClose && <NaviCloseButton onClick={onClose} />}
      </HStack>
      <div style={{ height: 1, background: T.border }} />
    </VStack>
  )
}

/// Header of the mail / calendar / todo tabs: H2 title, a 372pt search field, and the
/// compress button. The search field is dimmed (Figma: 40% opacity) while disabled.
export function NaviTabHeader({ title, searchPrompt, searchText, onSearchChange, isSearchEnabled = true }: {
  title: string
  searchPrompt: string
  searchText: string
  onSearchChange: (value: string) => void
  isSearchEnabled?: boolean
}) {
  return (
    <HStack style={{ width: '100%', height: 48, flexShrink: 0 }}>
      <span style={{ ...F.title(28), color: T.ink }}>{title}</span>
      <Spacer />
      <HStack spacing={10} style={{ height: '100%' }}>
        <HStack
          spacing={5}
          style={{
            padding: '8px 14px',
            width: 372,
            background: T.cardWhite,
            borderRadius: 10,
            opacity: isSearchEnabled ? 1 : 0.4
          }}
        >
          <span style={{ color: T.grayText, display: 'flex' }}>
            <NaviIcon name="IconSearch" />
          </span>
          <input
            value={searchText}
            disabled={!isSearchEnabled}
            placeholder={searchPrompt}
            onChange={(e) => onSearchChange(e.target.value)}
            style={{ ...F.body(14, 'medium'), color: T.ink }}
          />
        </HStack>
        <NaviCompressButton />
      </HStack>
    </HStack>
  )
}

// MARK: - Dialogs

/// Figma dialog surface: 460pt wide white card with a soft shadow.
export function NaviDialogCard({ children, spacing = 10 }: { children: ReactNode; spacing?: number }) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing,
        padding: '22px 24px',
        width: 460,
        background: T.cardWhite,
        borderRadius: 14,
        boxShadow: '0 10px 28px rgba(0,0,0,0.14)'
      }}
    >
      {children}
    </div>
  )
}

// MARK: - Tabs, subtitles, prompt input

/// Figma "Tab": selected is lavender with a purple border and bold purple label.
export function NaviSegmentTabs<Item>({ items, selection, onSelect, title, isEqual = (a, b) => a === b, singleLine = false, isGenerated }: {
  items: Item[]
  selection: Item
  onSelect: (item: Item) => void
  title: (item: Item) => string
  isEqual?: (a: Item, b: Item) => boolean
  /** One row that scrolls sideways instead of wrapping (for a variable number of tabs). */
  singleLine?: boolean
  /** Tabs Navi's AI created (mail topics): outlined, after a divider, and the only part that
   *  scrolls; the other tabs stay pinned on the left. */
  isGenerated?: (item: Item) => boolean
}) {
  const tab = (item: Item) => {
    const isSelected = isEqual(item, selection)
    const generated = isGenerated?.(item) ?? false
    return (
      <button
        key={title(item)}
        type="button"
        aria-pressed={isSelected}
        className="navi-tab"
        title={generated ? 'AI가 메일함을 보고 만든 주제' : undefined}
        onClick={() => onSelect(item)}
        style={{
          ...F.body(12, isSelected ? 'bold' : 'medium'),
          lineHeight: '16px',
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          color: isSelected ? T.purple : T.grayText,
          background: isSelected ? T.lavender : generated ? 'transparent' : T.cardWhite,
          padding: '0 14px',
          borderRadius: 7,
          border: `1px solid ${isSelected ? T.purple : generated ? T.border : 'transparent'}`,
          whiteSpace: 'nowrap',
          flexShrink: 0,
          transition: 'background-color 0.12s ease, color 0.12s ease'
        }}
      >
        {title(item)}
      </button>
    )
  }
  // A plain mouse wheel scrolls a single-line row sideways.
  const wheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
  }
  // Marks the row as scrolled so CSS can fade its left edge.
  const scrolled = (e: React.UIEvent<HTMLDivElement>) => {
    e.currentTarget.dataset.scrolled = String(e.currentTarget.scrollLeft > 2)
  }
  const scrolling: CSSProperties = { flexWrap: 'nowrap', flex: 1, minWidth: 0, overflowX: 'auto', paddingRight: 36 }

  if (isGenerated) {
    const pinned = items.filter((item) => !isGenerated(item))
    const generated = items.filter(isGenerated)
    return (
      <HStack spacing={10} style={{ flexWrap: 'nowrap', flex: 1, minWidth: 0 }}>
        {pinned.map(tab)}
        {generated.length > 0 && <span aria-hidden style={{ width: 1, height: 16, background: T.border, flexShrink: 0 }} />}
        {generated.length > 0 && (
          <HStack spacing={10} className="scroll-x" style={scrolling} onWheel={wheel} onScroll={scrolled}>
            {generated.map(tab)}
          </HStack>
        )}
      </HStack>
    )
  }
  return (
    <HStack
      spacing={10}
      className={singleLine ? 'scroll-x' : undefined}
      style={singleLine ? scrolling : { flexWrap: 'wrap' }}
      onWheel={singleLine ? wheel : undefined}
      onScroll={singleLine ? scrolled : undefined}
    >
      {items.map(tab)}
    </HStack>
  )
}

/// Figma "Subtitle": a 16pt group heading with a count chip; red when `isAlert` (기한 지남).
export function NaviGroupSubtitle({ title, count, isAlert }: { title: string; count: number; isAlert?: boolean }) {
  return (
    <HStack spacing={15}>
      <span style={{ ...F.title(16), color: isAlert ? T.red : T.dark }}>{title}</span>
      <span
        style={{
          ...F.paperlogy(11, 'medium'),
          color: isAlert ? T.red : T.grayText,
          background: isAlert ? T.redLight : T.itemBackground,
          padding: '5px 10px',
          minWidth: 28,
          textAlign: 'center',
          borderRadius: 10
        }}
      >
        {count}
      </span>
    </HStack>
  )
}

/// Figma "Input / Chat": a white prompt bar with a purple ↑ send button, or a lavender
/// "Enter" button for the todo quick-add bar.
export function NaviPromptInput({ prompt, action = 'send', compact = false, onSubmit }: {
  prompt: string
  action?: 'send' | 'enter'
  /** Smaller bar for the floating widget. */
  compact?: boolean
  onSubmit: (text: string) => void
}) {
  const [text, setText] = useState('')
  const submit = () => {
    const trimmed = text.trim()
    if (!trimmed) return
    onSubmit(trimmed)
    setText('')
  }
  return (
    <HStack style={{ padding: compact ? '5px 6px 5px 12px' : '8px 14px', background: T.cardWhite, borderRadius: compact ? 10 : 12 }}>
      <input
        value={text}
        placeholder={prompt}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
        }}
        style={{ ...F.body(compact ? 12 : 14, 'medium'), color: T.ink, flex: 1, minWidth: 0 }}
      />
      <button
        type="button"
        aria-label={action === 'send' ? '보내기' : '추가'}
        onClick={submit}
        className="hover-dim"
        style={
          action === 'send'
            ? { color: T.onPrimary, background: T.purple, padding: compact ? '6px 10px' : '10px 15px', borderRadius: compact ? 7 : 10, display: 'flex' }
            : { ...F.body(12, 'bold'), color: T.purple, background: T.lavender, padding: '10px 25px', borderRadius: 10 }
        }
      >
        {action === 'send' ? <NaviIcon name="IconUpArrow" size={compact ? 12 : undefined} /> : 'Enter'}
      </button>
    </HStack>
  )
}

/// A Figma "Checked" toggle: a 30pt green circle with a checkmark; off is an outlined circle.
export function NaviCheckCircle({ isOn, size = 30 }: { isOn: boolean; size?: number }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: isOn ? T.greenLight : T.cardWhite,
        border: `1px solid ${isOn ? 'transparent' : T.border}`,
        color: T.green,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0
      }}
    >
      {isOn && <NaviIcon name="IconCheck" width={size * 0.43} height={size * 0.32} />}
    </span>
  )
}
