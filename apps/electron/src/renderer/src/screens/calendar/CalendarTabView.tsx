import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { F, T, isLightColor, naviHex, shade, wash } from '@/lib/theme'
import { format } from '@/lib/dates'
import { useModel } from '@/lib/observable'
import type { PrepCriteria } from '@/data/edge'
import { doneLast, type CalendarSource, type DashboardEvent, type NaviCategory } from '@/data/types'
import type { CalendarMode, CalendarTabModel } from '@/models/calendar'
import {
  HStack,
  NaviCategoryTag,
  NaviCheckCircle,
  NaviDialogButton,
  NaviIcon,
  NaviPanelHeader,
  NaviPillButton,
  NaviSectionHeader,
  NaviSegmentTabs,
  NaviTabHeader,
  Spacer,
  VStack,
  useDismiss
} from '@/components/core'
import { NaviColorPicker } from '@/screens/Dialogs'
import { DayTimeline, ErrorText, eventTint, NaviCheckbox, NewEventPanel, TodoItemRow, dashboardMeta } from '@/components/shared'
import { PrepAddedPanel, PrepDetailPanel, SuggestionCard } from '@/components/todoPanels'
import { NaviAssistantPrompt } from '@/components/AssistantPrompt'
import { WidgetColumns, WidgetLayoutButton, useWidgetLayout } from '@/components/WidgetLayout'

const CALENDAR_WIDGETS = [{ id: 'calendar', label: '캘린더' }, { id: 'detail', label: '일정 상세' }] as const

const MODES: CalendarMode[] = ['week', 'month']

/// White card used by the calendar's columns.
function Pane({ children, spacing = 10, style }: { children: ReactNode; spacing?: number; style?: React.CSSProperties }) {
  return (
    <VStack spacing={spacing} style={{ padding: '15px 20px', background: T.cardWhite, borderRadius: 10, flex: 1, minHeight: 0, ...style }}>
      {children}
    </VStack>
  )
}

/// Figma "09 일정 (주)" and "09 일정 (월)".
export function CalendarTabView({ model, onAddCategory, onEditCategory, onStartPrep }: {
  model: CalendarTabModel
  onAddCategory: () => void
  /** Opens "카테고리 편집" (name and color) for a calendar category. */
  onEditCategory: (category: NaviCategory) => void
  /** Opens the "이번 주 준비를 정리하고 있어요" dialog. */
  onStartPrep: () => void
}) {
  useModel(model)
  const widgets = useWidgetLayout('calendar', CALENDAR_WIDGETS)
  // Re-render when the linked todos change.
  useModel(model.todoModel)

  useEffect(() => {
    void model.load()
  }, [model])

  const panel = model.panel
  const selectedEventID = panel.kind === 'eventDetail' ? panel.id : undefined
  const overview = () => model.set('panel', { kind: 'overview' })
  const categories = model.categories.map((c) => c.category)

  const navButton = (rotation: number, label: string, onClick: () => void) => (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      style={{ color: T.ink, padding: '0 7px', height: 28, background: T.cardWhite, borderRadius: 7, display: 'flex', alignItems: 'center', flexShrink: 0 }}
    >
      <NaviIcon name="IconChevron" style={{ transform: `rotate(${rotation}deg)` }} />
    </button>
  )

  const rightPanel = (() => {
    switch (panel.kind) {
      case 'overview':
        return <CalendarOverviewPanels model={model} onAddCategory={onAddCategory} onEditCategory={onEditCategory} />
      case 'newEvent':
        return (
          <NewEventPanel categories={categories} initialDraft={model.makeEventDraft()} onCancel={overview} onSave={(draft) => model.addEvent(draft)} />
        )
      case 'eventDetail': {
        const event = model.event(panel.id)
        if (!event) return null
        return (
          <NewEventPanel
            key={event.id}
            categories={categories}
            initialDraft={model.draft(event)}
            panelTitle={event.title}
            onCancel={overview}
            onSave={(draft) => model.updateEvent(event.id, draft)}
            onDelete={() => model.deleteEvent(event.id)}
          />
        )
      }
      case 'dayDetail':
        return (
          <Pane spacing={15}>
            <NaviPanelHeader title={format(model.selectedDay, 'M월 d일 · EEEE')} onClose={overview} />
            <DayTimeline
              day={model.selectedDay}
              events={model.eventsOn(model.selectedDay)}
              isCompact
              showsLocation={false}
              onSelect={(e) => model.set('panel', { kind: 'eventDetail', id: e.id })}
            />
          </Pane>
        )
      case 'prep':
        return <CalendarPrepPanel model={model} />
      case 'prepCriteria':
        return <PrepCriteriaPanel model={model} onRecommend={onStartPrep} />
      case 'prepDetail': {
        const suggestion = model.suggestions.find((s) => s.id === panel.id)
        if (!suggestion) return null
        return (
          <PrepDetailPanel
            key={suggestion.id}
            categories={model.todoModel.categories}
            initial={suggestion}
            onCancel={() => model.set('panel', { kind: 'prep' })}
            onAdd={(s) => model.addSuggestion(s)}
          />
        )
      }
      case 'prepAdded':
        return <PrepAddedPanel added={panel.suggestions} onClose={overview} />
    }
  })()

  const rightColumn = () => (
    <VStack spacing={8} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <VStack spacing={8} style={{ flex: 1, minHeight: 0 }}>
        {rightPanel}
      </VStack>
      <NaviAssistantPrompt prompt="빈 시간에 할 일을 배치해 줘" />
    </VStack>
  )

  return (
    <VStack spacing={8} style={{ height: '100%' }}>
      <NaviTabHeader title="일정" searchPrompt="일정 검색" searchText={model.searchText} onSearchChange={(t) => model.set('searchText', t)} />

      {/* Toolbar: "2026년 9월", 주/월, ‹ 오늘 ›, 이번 주 미리 준비, 새 일정 */}
      <HStack spacing={10}>
        <span style={{ ...F.title(22), color: T.dark, marginRight: 5 }}>{model.monthTitle}</span>
        {model.isLoadingEvents && <span style={{ ...F.body(12), color: T.grayText }}>일정을 불러오는 중…</span>}
        <Spacer />
        <WidgetLayoutButton control={widgets} />
        <NaviSegmentTabs items={MODES} selection={model.mode} onSelect={(m) => model.set('mode', m)} title={(m) => (m === 'week' ? '주' : '월')} />
        <HStack spacing={5}>
          {navButton(90, '이전', () => model.step(-1))}
          <button
            type="button"
            onClick={() => model.goToToday()}
            style={{ ...F.body(12, 'medium'), lineHeight: '16px', color: T.grayText, padding: '0 12px', height: 28, background: T.cardWhite, borderRadius: 7, whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            오늘
          </button>
          {navButton(-90, '다음', () => model.step(1))}
        </HStack>
        <NaviPillButton title="이번 주 미리 준비" size="compact" onClick={onStartPrep} />
        <NaviPillButton title="새 일정" icon="IconPlus" style="primary" size="compact" onClick={() => model.set('panel', { kind: 'newEvent' })} />
      </HStack>

      {model.mode === 'week' ? (
        <VStack spacing={8} style={{ flex: 1, minHeight: 0 }}>
          <HStack spacing={8}>
            {model.weekDays.map((day) => {
              const isSelected = model.isSelected(day)
              return (
                <button
                  key={day.getTime()}
                  type="button"
                  onClick={() => model.select(day)}
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 3,
                    padding: '10px 0',
                    background: isSelected ? T.lavender : T.cardWhite,
                    borderRadius: 10,
                    border: `1px solid ${isSelected ? T.purple : 'transparent'}`
                  }}
                >
                  <span style={{ ...F.paperlogy(12, 'medium'), color: isSelected ? T.purple : T.grayText }}>{format(day, 'E')}</span>
                  <span style={{ ...F.paperlogy(18, 'heavy'), color: isSelected ? T.purple : T.dark }}>{format(day, 'd')}</span>
                </button>
              )
            })}
          </HStack>
          <WidgetColumns id="calendar-week" initialLeft={68} visible={panel.kind === 'overview' || widgets.visible.includes('detail') ? widgets.visible : [...widgets.visible, 'detail']} style={{ paddingBottom: 6 }} panels={{ calendar:
            <Pane spacing={15}>
              <span style={{ ...F.heading(18), color: T.ink }}>{model.dayTitle}</span>
              <DayTimeline
                day={model.selectedDay}
                events={model.eventsOn(model.selectedDay)}
                selectedEventID={selectedEventID}
                onSelect={(e) => model.set('panel', { kind: 'eventDetail', id: e.id })}
              />
            </Pane>
          , detail: rightColumn() }} />
        </VStack>
      ) : (
        <WidgetColumns id="calendar-month" initialLeft={78} visible={panel.kind === 'overview' || widgets.visible.includes('detail') ? widgets.visible : [...widgets.visible, 'detail']} style={{ paddingBottom: 6 }} panels={{ calendar:
          <div style={{ flex: 1, minWidth: 0, background: T.cardWhite, borderRadius: 10, overflow: 'hidden' }}>
            <MonthCalendarGrid model={model} />
          </div>
        , detail: rightColumn() }} />
      )}
    </VStack>
  )
}

// MARK: - Month grid

/// Figma "September 2026 · month grid": weekday header, then one row per week; today's number
/// is a purple square, the selected day's column is tinted, and events are small tinted chips.
function MonthCalendarGrid({ model }: { model: CalendarTabModel }) {
  const weeks = model.monthWeeks
  const line = `1px solid ${T.border}`
  return (
    <div style={{ display: 'grid', gridTemplateRows: `36px repeat(${weeks.length}, 1fr)`, height: '100%' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', borderBottom: line }}>
        {['일', '월', '화', '수', '목', '금', '토'].map((name, index) => (
          <span
            key={name}
            style={{
              ...F.paperlogy(14),
              color: T.grayMain,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderLeft: index > 0 ? line : undefined
            }}
          >
            {name}
          </span>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0].getTime()} style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', borderBottom: line, minHeight: 0 }}>
          {week.map((day, index) => {
            const isToday = model.isToday(day)
            const inMonth = model.isInSelectedMonth(day)
            const events = model.eventsOn(day)
            const isSelectedCell = model.isSelected(day) && model.panel.kind === 'dayDetail'
            return (
              <button
                key={day.getTime()}
                type="button"
                className="calendar-cell"
                aria-current={isSelectedCell ? 'date' : undefined}
                aria-label={`${format(day, 'M월 d일')}, 일정 ${events.length}개`}
                onClick={() => model.select(day)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  padding: '6px 7px 0',
                  minWidth: 0,
                  overflow: 'hidden',
                  borderLeft: index > 0 ? line : undefined,
                  background: isSelectedCell ? T.selectedCell : T.cardWhite,
                  // Inset ring so the selected day stands out from hover without shifting grid lines.
                  boxShadow: isSelectedCell ? `inset 0 0 0 1px ${T.purple}` : undefined
                }}
              >
                <span
                  style={{
                    ...F.body(10, isToday ? 'bold' : 'regular'),
                    color: isToday ? T.cardWhite : inMonth ? T.primaryText : T.border,
                    background: isToday ? T.purple : 'transparent',
                    width: 23,
                    height: 23,
                    borderRadius: 5,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}
                >
                  {day.getDate()}
                </span>
                {events.slice(0, 3).map((event) => <MonthEventChip key={event.id} event={event} />)}
                {events.length > 3 && <span style={{ ...F.body(9), color: T.grayText }}>+{events.length - 3}</span>}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/// "오후 5:30" / "오후 7시" — Google Calendar's short time label.
function shortTime(date: Date) {
  const h = date.getHours()
  const m = date.getMinutes()
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${h < 12 ? '오전' : '오후'} ${hour12}${m === 0 ? '시' : `:${String(m).padStart(2, '0')}`}`
}

/// Month-grid event, Google style: all-day events are filled bars; timed events are a colored
/// dot followed by the start time and title on the plain cell background.
function MonthEventChip({ event }: { event: DashboardEvent }) {
  const tint = eventTint(event)
  const base: React.CSSProperties = { height: 20, lineHeight: '20px', width: '100%', flexShrink: 0, minWidth: 0 }
  if (event.isAllDay) {
    return (
      <span className="truncate" style={{ ...base, ...F.body(10, 'bold'), color: isLightColor(tint) ? shade(tint, 0.7) : T.ink, background: isLightColor(tint) ? tint : wash(tint, 0.32), borderRadius: 4, padding: '0 6px' }}>
        {event.title}
      </span>
    )
  }
  return (
    <span style={{ ...base, display: 'flex', alignItems: 'center', gap: 5, padding: '0 2px' }}>
      <span style={{ width: 6, height: 6, borderRadius: '50%', background: tint, flexShrink: 0 }} />
      <span className="truncate" style={{ ...F.body(10, 'medium'), color: T.primaryText, minWidth: 0 }}>
        <span style={{ color: T.grayText }}>{shortTime(event.startAt)}</span> {event.title}
      </span>
    </span>
  )
}

// MARK: - Overview panels

function CalendarOverviewPanels({ model, onAddCategory, onEditCategory }: { model: CalendarTabModel; onAddCategory: () => void; onEditCategory: (category: NaviCategory) => void }) {
  return (
    <>
      <Pane>
        <NaviSectionHeader title="일정에서 만든 할 일" tag={`${model.calendarTodos.length}개`} />
        <VStack spacing={7} className="scroll" style={{ minHeight: 0 }}>
          {model.calendarTodos.length === 0 && (
            <span style={{ ...F.body(12), color: T.grayText }}>일정에서 만든 할 일이 아직 없어요. "이번 주 미리 준비"로 추천을 받아 보세요.</span>
          )}
          {doneLast(model.calendarTodos).map((todo) => (
            <TodoItemRow
              key={todo.id}
              todo={todo}
              meta={dashboardMeta(todo)}
              showsDetails={false}
              onToggle={() => model.todoModel.toggle(todo.id)}
              onOpen={() => {}}
            />
          ))}
        </VStack>
      </Pane>
      <CalendarColorsPane model={model} />
      {/* Same density as "내 캘린더": a side list, not the column's main card. */}
      <Pane spacing={12} style={{ flex: 'none', maxHeight: '40%' }}>
        <HStack>
          <span style={{ ...F.heading(18), color: T.ink }}>카테고리</span>
          <Spacer />
          <NaviPillButton title="추가" icon="IconPlus" size="compact" onClick={onAddCategory} />
        </HStack>
        <VStack spacing={6} className="scroll" style={{ minHeight: 0 }}>
          {model.categories.length === 0 && <span style={{ ...F.body(12), color: T.grayText }}>카테고리를 추가해 일정을 나눠 보세요.</span>}
          {model.categories.map((item) => (
            <HStack key={item.category.id} spacing={8}>
              <button
                type="button"
                title="눌러서 이름·색상 바꾸기"
                onClick={() => onEditCategory(item.category)}
                className="category-row"
                style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, padding: '2px 6px', margin: '0 0 0 -6px', borderRadius: 6 }}
              >
                <NaviCategoryTag category={item.category} fontSize={10} />
                <Spacer />
                <span style={{ ...F.body(10, 'medium'), color: T.graySecondary }}>편집</span>
              </button>
              <button
                type="button"
                role="checkbox"
                aria-label={`${item.category.name} 표시`}
                aria-checked={item.isVisible}
                onClick={() => model.toggleVisibility(item.category.id)}
                style={{ display: 'flex', alignItems: 'center', padding: 4, marginRight: -4, flexShrink: 0 }}
              >
                <NaviCheckbox isChecked={item.isVisible} />
              </button>
            </HStack>
          ))}
        </VStack>
        {model.errorMessage && <ErrorText>{model.errorMessage}</ErrorText>}
      </Pane>
    </>
  )
}

/// "내 캘린더": the checked Google calendars in Google's colors. Picking a color here only
/// changes how Navi shows that calendar; Google Calendar is untouched.
function CalendarColorsPane({ model }: { model: CalendarTabModel }) {
  if (model.calendars.length === 0 && !model.calendarsNeedReconnect) return null
  return (
    <Pane spacing={12} style={{ flex: 'none', maxHeight: '40%' }}>
      <span style={{ ...F.heading(18), color: T.ink }}>내 캘린더</span>
      {model.calendarsNeedReconnect && (
        <span style={{ ...F.body(11), color: T.grayText }}>
          구글 캘린더 색을 가져오려면 설정에서 Google을 다시 연결해 주세요.
        </span>
      )}
      <VStack spacing={8} className="scroll" style={{ minHeight: 0 }}>
        {model.calendars.map((calendar) => (
          <CalendarRow
            key={calendar.id}
            calendar={calendar}
            onToggle={() => model.toggleCalendar(calendar.id)}
            onColor={(color) => model.setCalendarColor(calendar.id, color)}
          />
        ))}
      </VStack>
    </Pane>
  )
}

/// One "내 캘린더" row, like Google's sidebar: a checkbox in the calendar's color shows or hides
/// it, and "색상" opens a picker for a Navi-only color.
function CalendarRow({ calendar, onToggle, onColor }: {
  calendar: CalendarSource
  onToggle: () => void
  onColor: (color: string | null) => void
}) {
  const [isOpen, setOpen] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const ref = useDismiss(isOpen, () => { setPreview(null); setOpen(false) })
  const anchorRef = useRef<HTMLButtonElement>(null)
  const color = naviHex(preview ?? calendar.color ?? '#7165FF')
  // Google names the primary calendar after the account's email; show it as the default calendar.
  const title = calendar.isPrimary ? '기본 캘린더' : calendar.name
  const subtitle = calendar.isPrimary && calendar.name !== title ? calendar.name : undefined
  return (
    <HStack spacing={10} style={{ minHeight: 24 }}>
      <button
        type="button"
        role="checkbox"
        aria-checked={calendar.isVisible}
        aria-label={`${title} 표시`}
        onClick={onToggle}
        style={{
          width: 18,
          height: 18,
          borderRadius: 4,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: calendar.isVisible ? color : 'transparent',
          border: `2px solid ${color}`
        }}
      >
        {calendar.isVisible && (
          <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden>
            <path d="M1 4l2.6 2.6L9 1.2" fill="none" stroke={isLightColor(color) ? shade(color, 0.65) : '#fff'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      <VStack spacing={0} style={{ flex: 1, minWidth: 0 }}>
        <span className="truncate" style={{ ...F.body(12, 'medium'), color: calendar.isVisible ? T.ink : T.grayText }} title={calendar.name}>
          {title}
        </span>
        {subtitle && <span className="truncate" style={{ ...F.body(10), color: T.grayText }}>{subtitle}</span>}
      </VStack>
      <div ref={ref} style={{ flexShrink: 0 }}>
        <HStack spacing={8}>
          {calendar.isOverridden && (
            <button
              type="button"
              className="navi-link-button"
              onClick={() => onColor(null)}
              title={calendar.googleColor ? `구글 색(${calendar.googleColor})으로 되돌리기` : '구글 색으로 되돌리기'}
              style={{ ...F.body(10, 'medium'), color: T.grayText }}
            >
              되돌리기
            </button>
          )}
          <button
            ref={anchorRef}
            type="button"
            className="navi-link-button"
            aria-label={`${title} 색상 바꾸기`}
            onClick={() => { setPreview(null); setOpen((v) => !v) }}
            style={{ ...F.body(10, 'medium'), color: T.grayText }}
          >
            색상
          </button>
        </HStack>
        {isOpen && (
          <FixedPopover anchor={anchorRef}>
            <NaviColorPicker
              initialHex={calendar.color ?? '#7165FF'}
              onPreview={setPreview}
              onFinish={(picked) => {
                setPreview(null)
                setOpen(false)
                if (picked && picked.toUpperCase() !== calendar.color?.toUpperCase()) onColor(picked.toUpperCase())
              }}
            />
          </FixedPopover>
        )}
      </div>
    </HStack>
  )
}

/// A popover pinned to the viewport next to `anchor`, so scrolling or clipped panes never cut it
/// off. Opens below the anchor, or above it when there isn't room. Stays in the anchor's DOM
/// subtree, so `useDismiss` still sees clicks inside it.
function FixedPopover({ anchor, children }: { anchor: React.RefObject<HTMLElement | null>; children: ReactNode }) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      const p = popoverRef.current
      if (!a || !p) return
      const gap = 6
      const margin = 8
      const { offsetWidth: w, offsetHeight: h } = p
      const below = a.bottom + gap
      const top = below + h + margin <= window.innerHeight ? below : Math.max(margin, a.top - gap - h)
      const left = Math.min(Math.max(margin, a.right - w), window.innerWidth - w - margin)
      setPosition({ top, left })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])
  return (
    <div
      ref={popoverRef}
      className="popover fade-in"
      style={{ position: 'fixed', zIndex: 200, top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? 'visible' : 'hidden' }}
    >
      {children}
    </div>
  )
}

// MARK: - Prep panels

function CalendarPrepPanel({ model }: { model: CalendarTabModel }) {
  return (
    <Pane>
      <NaviPanelHeader title="이번 주 미리 준비" onClose={() => model.set('panel', { kind: 'overview' })} />
      <span style={{ ...F.body(12), color: T.grayText }}>
        {model.weekRangeText} · 추천을 검토해 주세요.
        <br />
        선택한 항목만 반영하며, 일정은 바꾸지 않아요.
      </span>
      <HStack>
        <NaviDialogButton title="추천 기준 확인" role="secondary" onClick={() => model.set('panel', { kind: 'prepCriteria' })} />
      </HStack>
      <VStack spacing={5} className="scroll" style={{ flex: 1, minHeight: 0 }}>
        {model.suggestions.map((suggestion) => (
          <SuggestionCard
            key={suggestion.id}
            suggestion={suggestion}
            onToggle={() => model.toggleSuggestion(suggestion.id)}
            onOpen={() => model.set('panel', { kind: 'prepDetail', id: suggestion.id })}
          />
        ))}
      </VStack>
      <AddSelectedButton isEnabled={model.suggestions.some((s) => s.isSelected)} onAdd={() => model.addSelectedSuggestions()} />
    </Pane>
  )
}

function AddSelectedButton({ isEnabled, onAdd }: { isEnabled: boolean; onAdd: () => Promise<void> }) {
  const [isAdding, setAdding] = useState(false)
  return (
    <HStack>
      <NaviDialogButton
        title="선택한 할 일 추가"
        isEnabled={isEnabled && !isAdding}
        isLoading={isAdding}
        loadingMessage="선택한 할 일을 추가하는 중…"
        onClick={async () => {
          setAdding(true)
          try { await onAdd() } finally { setAdding(false) }
        }}
      />
    </HStack>
  )
}

const CRITERIA: { key: keyof PrepCriteria; title: string }[] = [
  { key: 'mail', title: '메일' },
  { key: 'incompleteTodos', title: '미완료 할 일' },
  { key: 'relatedTodos', title: '연관 할 일' },
  { key: 'userPattern', title: '사용자 패턴' }
]

function PrepCriteriaPanel({ model, onRecommend }: { model: CalendarTabModel; onRecommend: () => void }) {
  return (
    <Pane>
      <NaviPanelHeader title="추천 기준" onClose={() => model.set('panel', { kind: 'overview' })} />
      {CRITERIA.map(({ key, title }) => (
        <button
          key={key}
          type="button"
          aria-pressed={model.criteria[key]}
          onClick={() => model.set('criteria', { ...model.criteria, [key]: !model.criteria[key] })}
          style={{ display: 'flex', alignItems: 'center', padding: '8px 10px', background: T.itemBackground, borderRadius: 6, width: '100%' }}
        >
          <span style={{ ...F.title(14), color: T.ink }}>{title}</span>
          <Spacer />
          <NaviCheckCircle isOn={model.criteria[key]} />
        </button>
      ))}
      <span style={{ ...F.body(12), color: T.grayText }}>
        패턴: 최근 4주 · 준비 완료 시점
        <br />
        미연동 서비스의 정보는 사용하지 않아요.
      </span>
      <Spacer />
      <HStack>
        <NaviDialogButton title="이 기준으로 다시 추천" onClick={onRecommend} />
      </HStack>
    </Pane>
  )
}
