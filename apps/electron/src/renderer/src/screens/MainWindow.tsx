import { useEffect, useState } from 'react'
import { F, T } from '@/lib/theme'
import { useModel } from '@/lib/observable'
import type { SessionStore } from '@/data/session'
import type { MailDraft, NaviCategory } from '@/data/types'
import { SettingsModel } from '@/models/settings'
import { DashboardModel } from '@/models/dashboard'
import { TodoTabModel } from '@/models/todo'
import { CalendarTabModel } from '@/models/calendar'
import { MailTabModel } from '@/models/mail'
import { ChatTabModel } from '@/models/chat'
import { AssistantPromptModel } from '@/models/prompt'
import { PromptContext } from '@/components/AssistantPrompt'
import { NaviDialogButton, NaviDialogCard, NaviIcon, NaviImage, NaviLogoMark, Spacer } from '@/components/core'
import { DashboardView } from './dashboard/DashboardView'
import { SettingsView } from './settings/SettingsView'
import { ServiceConnectFlow, type ConnectStep } from './ServiceConnectFlow'
import { TodoTabView } from './todo/TodoTabView'
import { CalendarTabView } from './calendar/CalendarTabView'
import { MailTabView } from './mail/MailTabView'
import { ChatTabView } from './chat/ChatTabView'
import {
  CategoryDialog,
  GoogleDisconnectDialog,
  MailResultDialog,
  PasswordChangeDialog,
  PrepLoadingDialog,
  PrepNoDataDialog
} from './Dialogs'

/// Window-wide modal dialogs, shown over a dimmed scrim.

/// Top padding: on macOS the content runs under the (hidden) title bar, so it clears the
/// traffic lights and the drag strip.
/// Read at render time: `main.tsx` sets the class after this module is imported.
const topInset = () => (document.body.classList.contains('mac-titlebar') ? 30 : 8)

export type MainDialog =
  | { kind: 'signOut' }
  | { kind: 'passwordChange' }
  | { kind: 'googleDisconnect' }
  | { kind: 'newTodoCategory' }
  | { kind: 'editTodoCategory'; category: NaviCategory }
  | { kind: 'newCalendarCategory' }
  | { kind: 'editCalendarCategory'; category: NaviCategory }
  | { kind: 'calendarPrepLoading' }
  | { kind: 'calendarPrepNoData' }
  | { kind: 'mailSent'; draft: MailDraft }
  | { kind: 'mailDraftSaved'; draft: MailDraft }

/// Top-level destinations of the main window sidebar.
export type MainTab = 'dashboard' | 'mail' | 'calendar' | 'todo' | 'chat' | 'settings'

const TAB_TITLES: Record<MainTab, string> = {
  dashboard: '대시보드',
  mail: '메일',
  calendar: '일정',
  todo: '할 일',
  chat: '채팅',
  settings: '설정'
}

/// Figma sidebar icons; each SVG keeps its own artboard size, centered in the 15×15 slot.
const SIDEBAR_ICONS: Record<MainTab | 'toggle', { name: string; width: number; height: number }> = {
  dashboard: { name: 'SidebarDashboard', width: 12.25, height: 12.25 },
  mail: { name: 'SidebarMail', width: 15, height: 15 },
  calendar: { name: 'SidebarCalendar', width: 13.35, height: 12.69 },
  todo: { name: 'SidebarTodo', width: 15, height: 15 },
  chat: { name: 'SidebarChat', width: 15, height: 15 },
  settings: { name: 'SidebarSettings', width: 12.6, height: 14 },
  toggle: { name: 'SidebarToggle', width: 13, height: 12 }
}

const PRIMARY_TABS: MainTab[] = ['dashboard', 'mail', 'calendar', 'todo', 'chat']
const isTab = (value: string): value is MainTab => value in TAB_TITLES

/// The models a signed-in main window owns (SwiftUI `@StateObject`s of `MainWindowView`).
function makeModels(store: SessionStore) {
  const settings = new SettingsModel(store)
  const todoStore = store.makeTodoStore()
  const services = store.makeEdgeServices()
  const dashboard = new DashboardModel(todoStore, services)
  const todo = new TodoTabModel(todoStore, services)
  const calendar = new CalendarTabModel(todoStore, services, todo)
  const mail = new MailTabModel(todo, services, settings.services.googleEmail ?? settings.loginEmail, settings.name)
  const chat = new ChatTabModel(todo, services)
  const prompt = new AssistantPromptModel(services?.assistant ?? null, async () => {
    // Claude may have added todos from a prompt.
    await todo.load()
    await dashboard.load()
  })
  // Prefetch so the todo tab opens with data already there.
  void todo.load()
  return { settings, dashboard, todo, calendar, mail, chat, prompt }
}

/// Main window shell: a white sidebar card on the left and the selected screen on the right
/// (Figma "App screen").
export function MainWindow({ store, onSignOut, onResetOnboarding }: {
  store: SessionStore
  onSignOut: () => void
  onResetOnboarding: () => void
}) {
  const [models] = useState(() => makeModels(store))
  const settings = useModel(models.settings)
  const [selection, setSelection] = useState<MainTab>('dashboard')
  const [isSidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [activeDialog, setActiveDialog] = useState<MainDialog | null>(null)
  const [isSigningOut, setSigningOut] = useState(false)
  const [mailConnectStep, setMailConnectStep] = useState<ConnectStep>('prompt')
  const [calendarConnectStep, setCalendarConnectStep] = useState<ConnectStep>('prompt')

  // Sign-out is also in the app menu (see the main process's `buildMenu`).
  useEffect(() => window.navi.onMenuSignOut(() => setActiveDialog({ kind: 'signOut' })), [])
  useEffect(() => window.navi.onMenuResetOnboarding(onResetOnboarding), [onResetOnboarding])
  // The widget's expand / "main window only" actions pick a tab.
  useEffect(() => window.navi.widget.onSelectTab((tab) => isTab(tab) && setSelection(tab)), [])
  useEffect(() => () => models.chat.dispose(), [models])

  // The prep dialog stays up for the todo-ai request, and at least long enough to read its steps.
  useEffect(() => {
    if (activeDialog?.kind !== 'calendarPrepLoading') return
    let cancelled = false
    ;(async () => {
      const [hasSuggestions] = await Promise.all([
        models.calendar.generateSuggestions(),
        new Promise((resolve) => setTimeout(resolve, 1200))
      ])
      if (cancelled) return
      setActiveDialog((current) =>
        current?.kind === 'calendarPrepLoading' ? (hasSuggestions ? null : { kind: 'calendarPrepNoData' }) : current
      )
    })()
    return () => {
      cancelled = true
    }
  }, [activeDialog?.kind, models])

  const close = () => setActiveDialog(null)

  const dialog = (() => {
    if (!activeDialog) return null
    switch (activeDialog.kind) {
      case 'passwordChange':
        return <PasswordChangeDialog model={models.settings} onDismiss={close} />
      case 'googleDisconnect':
        return <GoogleDisconnectDialog model={models.settings} onDismiss={close} />
      case 'newTodoCategory':
        return <CategoryDialog onCancel={close} onAdd={async (name, color) => { await models.todo.addCategory(name, color) }} />
      case 'editTodoCategory': {
        const category = activeDialog.category
        return (
          <CategoryDialog
            initial={category}
            usageCount={models.todo.count(category)}
            onCancel={close}
            onAdd={(name, color) => models.todo.updateCategory(category.id, name, color)}
            onDelete={() => models.todo.deleteCategory(category.id)}
          />
        )
      }
      case 'newCalendarCategory':
        return <CategoryDialog onCancel={close} onAdd={(name, color) => models.calendar.addCategory(name, color)} />
      case 'editCalendarCategory': {
        const category = activeDialog.category
        return <CategoryDialog initial={category} onCancel={close} onAdd={(name, color) => models.calendar.updateCategory(category.id, name, color)} />
      }
      case 'calendarPrepLoading':
        return <PrepLoadingDialog onCancel={close} />
      case 'calendarPrepNoData':
        return (
          <PrepNoDataDialog
            onSetCriteria={() => {
              models.calendar.set('panel', { kind: 'prepCriteria' })
              close()
            }}
            onDismiss={close}
          />
        )
      case 'mailSent':
      case 'mailDraftSaved':
        return (
          <MailResultDialog
            draft={activeDialog.draft}
            isSent={activeDialog.kind === 'mailSent'}
            onClose={() => {
              models.mail.set('filter', { kind: 'all' })
              close()
            }}
          />
        )
    }
  })()

  const content = (() => {
    switch (selection) {
      case 'dashboard':
        return (
          <DashboardView
            model={models.dashboard}
            settingsModel={models.settings}
            onSelectTab={setSelection}
            onConnect={(service) => {
              // The dashboard card already asked to connect, so skip the tab's prompt.
              if (service === 'mail') setMailConnectStep('chooser')
              else setCalendarConnectStep('chooser')
              setSelection(service)
            }}
          />
        )
      case 'settings':
        return <SettingsView model={models.settings} onDialog={setActiveDialog} onSignOut={() => setActiveDialog({ kind: 'signOut' })} />
      case 'mail':
        // The flow stays up after connecting so its "연동 완료" screen can show.
        if (!settings.services.mailConnected || mailConnectStep === 'success') {
          return (
            <ServiceConnectFlow
              service="mail"
              model={models.settings}
              step={mailConnectStep}
              setStep={setMailConnectStep}
              onFinish={() => setMailConnectStep('prompt')}
            />
          )
        }
        return <MailTabView model={models.mail} onDialog={setActiveDialog} />
      case 'calendar':
        if (!settings.services.calendarConnected || calendarConnectStep === 'success') {
          return (
            <ServiceConnectFlow
              service="calendar"
              model={models.settings}
              step={calendarConnectStep}
              setStep={setCalendarConnectStep}
              onFinish={() => setCalendarConnectStep('prompt')}
            />
          )
        }
        return (
          <CalendarTabView
            model={models.calendar}
            onAddCategory={() => setActiveDialog({ kind: 'newCalendarCategory' })}
            onEditCategory={(category) => setActiveDialog({ kind: 'editCalendarCategory', category })}
            onStartPrep={() => setActiveDialog({ kind: 'calendarPrepLoading' })}
          />
        )
      case 'todo':
        return (
          <TodoTabView
            model={models.todo}
            onAddCategory={() => setActiveDialog({ kind: 'newTodoCategory' })}
            onEditCategory={(category) => setActiveDialog({ kind: 'editTodoCategory', category })}
          />
        )
      case 'chat':
        return <ChatTabView model={models.chat} />
    }
  })()

  return (
    <PromptContext.Provider value={models.prompt}>
      <div style={{ display: 'flex', gap: 8, padding: `${topInset()}px 10px 8px`, height: '100%', background: T.canvas, position: 'relative' }}>
        <Sidebar selection={selection} onSelect={setSelection} isCollapsed={isSidebarCollapsed} onToggle={() => setSidebarCollapsed((v) => !v)} />
        <main style={{ flex: 1, minWidth: 0, padding: '0 6px', display: 'flex', flexDirection: 'column' }}>{content}</main>

        {/* Dialogs dim the whole window (sidebar included), per the Figma scrim. */}
        {(dialog || activeDialog?.kind === 'signOut') && (
          <div
            className="fade-in"
            onClick={() => { if (!isSigningOut) close() }}
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(0,0,0,0.32)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 100
            }}
          >
            {activeDialog?.kind === 'signOut' ? (
              <NaviDialogCard>
                <span style={{ ...F.heading(18), color: T.ink }}>로그아웃할까요?</span>
                <span style={{ ...F.body(12), color: T.grayText }}>이 기기에서 로그아웃하고 처음 화면으로 돌아가요.</span>
                <div style={{ display: 'flex', gap: 11 }}>
                  <NaviDialogButton title="취소" role="cancel" isEnabled={!isSigningOut} onClick={close} />
                  <NaviDialogButton title="로그아웃" role="destructive" isEnabled={!isSigningOut} isLoading={isSigningOut} onClick={() => {
                    setSigningOut(true)
                    void (async () => {
                      await new Promise((resolve) => setTimeout(resolve, 350))
                      await onSignOut()
                      setSigningOut(false)
                    })()
                  }} />
                </div>
              </NaviDialogCard>
            ) : dialog}
          </div>
        )}
      </div>
    </PromptContext.Provider>
  )
}

function Sidebar({ selection, onSelect, isCollapsed, onToggle }: {
  selection: MainTab
  onSelect: (tab: MainTab) => void
  isCollapsed: boolean
  onToggle: () => void
}) {
  const item = (key: MainTab | 'toggle', title: string, isSelected: boolean, onClick: () => void) => {
    const icon = SIDEBAR_ICONS[key]
    return (
      <button
        key={key}
        type="button"
        title={title}
        aria-label={title}
        aria-pressed={isSelected}
        onClick={onClick}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: isCollapsed ? 'center' : 'flex-start',
          gap: 10,
          padding: isCollapsed ? '10px 8px' : '10px 12px',
          width: '100%',
          borderRadius: 10,
          color: isSelected ? T.cardWhite : T.grayText,
          background: isSelected ? T.purple : 'transparent'
        }}
      >
        <span style={{ width: 15, height: 15, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <NaviIcon name={icon.name} width={icon.width} height={icon.height} />
        </span>
        {!isCollapsed && (
          <span className="truncate" style={F.paperlogy(12, isSelected ? 'bold' : 'regular')}>
            {title}
          </span>
        )}
      </button>
    )
  }

  return (
    <nav
      style={{
        width: isCollapsed ? 62 : 155,
        transition: 'width 0.2s ease-in-out',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        padding: isCollapsed ? '18px 8px' : '18px 12px',
        background: T.cardWhite,
        borderRadius: 15,
        overflow: 'hidden'
      }}
    >
      <div aria-label="navi" style={{ display: 'flex', alignItems: 'center', gap: 9.7, justifyContent: isCollapsed ? 'center' : 'flex-start' }}>
        <NaviLogoMark width={30} />
        {!isCollapsed && <NaviImage name="LogoWordmark" width={58} height={18.4} />}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {PRIMARY_TABS.map((tab) => item(tab, TAB_TITLES[tab], selection === tab, () => onSelect(tab)))}
      </div>
      <Spacer />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {item('toggle', isCollapsed ? '사이드바 열기' : '사이드바 숨김', false, onToggle)}
        {item('settings', TAB_TITLES.settings, selection === 'settings', () => onSelect('settings'))}
      </div>
    </nav>
  )
}
