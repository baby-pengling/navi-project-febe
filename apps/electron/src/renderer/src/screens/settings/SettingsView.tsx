import { useEffect, useRef } from 'react'
import { F, T } from '@/lib/theme'
import { useModel } from '@/lib/observable'
import { SNOOZE_PRESETS, type NotificationPreferences } from '@/data/types'
import type { SettingsModel } from '@/models/settings'
import { HStack, NaviCheckCircle, NaviImage, NaviPanel, NaviPillButton, NaviSectionHeader, NaviTextField, Spacer, VStack } from '@/components/core'
import type { MainDialog } from '../MainWindow'
import { AppearancePicker } from '@/components/AppearancePicker'

/// Profile, notifications, and connected services on the left; appearance on the right.
export function SettingsView({ model, onDialog, onSignOut }: {
  model: SettingsModel
  onDialog: (dialog: MainDialog) => void
  onSignOut: () => void
}) {
  useModel(model)
  const modelRef = useRef(model)

  useEffect(() => {
    void model.load()
    // Commit an edited name when leaving the screen without pressing Return.
    return () => modelRef.current.saveName()
  }, [model])

  const services = model.services
  const googleCaption = services.googleEmail
    ? `Google 계정 · ${services.googleEmail}`
    : services.mailConnected || services.calendarConnected
      ? 'Google 계정'
      : 'Google 계정이 아직 연결되지 않았어요.'

  const toggle = (key: keyof Omit<NotificationPreferences, 'snoozeMinutes'>) => model.setNotifications({ [key]: !model.notifications[key] })

  const serviceRow = (title: string, logo: string, isConnected: boolean) => (
    <HStack style={{ padding: '12px 15px', background: T.itemBackground, borderRadius: 5 }}>
      <HStack spacing={15}>
        <NaviImage name={logo} width={28} height={28} />
        <span style={{ ...F.title(14), color: T.ink }}>{title}</span>
      </HStack>
      <Spacer />
      <HStack spacing={10}>
        <StatusBadge isConnected={isConnected} />
        {isConnected ? (
          <NaviPillButton title="관리" onClick={() => onDialog({ kind: 'googleDisconnect' })} />
        ) : (
          <NaviPillButton
            title="연결"
            isLoading={model.isConnectingGoogle}
            loadingMessage="Google 계정을 연결하는 중…"
            onClick={() => void model.connectGoogle()}
          />
        )}
      </HStack>
    </HStack>
  )

  return (
    <VStack spacing={10} style={{ height: '100%' }}>
      <span style={{ ...F.title(28), color: T.ink }}>설정</span>
      <div className="scroll" style={{ flex: 1, minHeight: 0, paddingBottom: 10 }}>
        <HStack spacing={12} align="stretch" style={{ minHeight: '100%' }}>
          <VStack spacing={12} style={{ flex: 1, minWidth: 0 }}>
            <NaviPanel spacing={12} horizontalPadding={16} verticalPadding={16}>
              <NaviSectionHeader title="프로필" />
              <NaviTextField title="이름" value={model.name} onChange={(name) => model.setName(name)} onSubmit={() => model.saveName()} onBlur={() => model.saveName()} />
              {model.profileError && <span style={{ ...F.body(10), color: T.red }}>{model.profileError}</span>}
              <ReadOnlyField title="이메일" value={model.loginEmail} />
              <HStack>
                <span style={{ ...F.body(10), color: T.grayText }}>비밀번호는 안전하게 별도 화면에서 변경해요.</span>
                <Spacer />
                <NaviPillButton title="비밀번호 변경" onClick={() => onDialog({ kind: 'passwordChange' })} />
              </HStack>
              {/* Not in Figma: signing out returns to the onboarding flow. */}
              <HStack>
                <span style={{ ...F.body(10), color: T.grayText }}>이 기기에서 로그아웃하고 처음 화면으로 돌아가요.</span>
                <Spacer />
                <NaviPillButton title="로그아웃" style="outline" onClick={onSignOut} />
              </HStack>
            </NaviPanel>

            <NaviPanel spacing={12} horizontalPadding={16} verticalPadding={16}>
              <NaviSectionHeader title="연결된 서비스" tag="2개" />
              <span style={{ ...F.body(10), color: T.grayText }}>{googleCaption}</span>
              {serviceRow('Gmail', 'GmailLogo', services.mailConnected)}
              {serviceRow('Google Calendar', 'GoogleCalendarLogo', services.calendarConnected)}
              {model.isConnectingGoogle && (
                <HStack style={{ ...F.body(11), color: T.grayText }}>
                  브라우저에서 Google 계정을 선택하고 승인해 주세요.
                  <Spacer />
                  <button type="button" onClick={() => model.cancelGoogleConnect()} style={{ ...F.body(11, 'semibold'), color: T.purple }}>
                    취소
                  </button>
                </HStack>
              )}
              {model.connectError && <span style={{ ...F.body(11), color: T.red }}>{model.connectError}</span>}
            </NaviPanel>

            <NaviPanel spacing={12} horizontalPadding={16} verticalPadding={16}>
              <NaviSectionHeader title="알림 설정" />
              <HStack style={{ width: '100%', padding: '8px 14px', background: T.cardWhite, border: `1px solid ${T.border}`, borderRadius: 15 }}>
                <VStack spacing={3} align="flex-start">
                  <span style={{ ...F.body(11, 'semibold'), color: T.grayText }}>스누즈 간격 · 기본값 9분</span>
                  <span style={{ ...F.body(14, 'medium'), color: T.ink }}>{model.notifications.snoozeMinutes}분</span>
                </VStack>
                <Spacer />
                <HStack spacing={6}>
                  <button type="button" aria-label="스누즈 간격 줄이기" disabled={model.notifications.snoozeMinutes <= SNOOZE_PRESETS[0]} onClick={() => model.setNotifications({ snoozeMinutes: [...SNOOZE_PRESETS].reverse().find((value) => value < model.notifications.snoozeMinutes)! })} style={stepButtonStyle}><span aria-hidden>↓</span></button>
                  <button type="button" aria-label="스누즈 간격 늘리기" disabled={model.notifications.snoozeMinutes >= SNOOZE_PRESETS.at(-1)!} onClick={() => model.setNotifications({ snoozeMinutes: SNOOZE_PRESETS.find((value) => value > model.notifications.snoozeMinutes)! })} style={stepButtonStyle}><span aria-hidden>↑</span></button>
                </HStack>
              </HStack>
              <NotificationRow title="새 메일 알림" isOn={model.notifications.newMail} onToggle={() => toggle('newMail')} />
              <NotificationRow title="일정 리마인드" isOn={model.notifications.calendarReminder} onToggle={() => toggle('calendarReminder')} />
              <NotificationRow title="메일 발송 승인 요청" isOn={model.notifications.mailSendConfirmation} onToggle={() => toggle('mailSendConfirmation')} />
              <NotificationRow title="일정 등록 승인 요청" isOn={model.notifications.calendarApproval} onToggle={() => toggle('calendarApproval')} />
              {model.notificationsError && <span style={{ ...F.body(10), color: T.red }}>{model.notificationsError}</span>}
            </NaviPanel>
          </VStack>

          <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>
            <VStack spacing={12} style={{ flex: 1 }}>
              <NaviPanel spacing={12} horizontalPadding={16} verticalPadding={16} fillsHeight>
                <NaviSectionHeader title="나의 navi 꾸미기" />
                <AppearancePicker value={model.appearance} onChange={(appearance) => model.setAppearance(appearance)} />
                {model.appearanceError && <span style={{ ...F.body(11), color: T.red }}>{model.appearanceError}</span>}
                <NaviPillButton title="변경 저장" isLoading={model.isSavingAppearance} loadingMessage="캐릭터를 저장하는 중…" style="primary" onClick={() => void model.saveAppearance()} />
              </NaviPanel>
            </VStack>
          </div>
        </HStack>
      </div>
    </VStack>
  )
}

const stepButtonStyle: React.CSSProperties = { width: 32, height: 32, borderRadius: 7, background: T.lavender, color: T.purple, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, lineHeight: 1 }

/// Same look as `NaviTextField`, for values the user can't edit here (login email).
function ReadOnlyField({ title, value }: { title: string; value: string }) {
  return (
    <VStack spacing={3} style={{ padding: '8px 14px', background: T.cardWhite, border: `1px solid ${T.border}`, borderRadius: 15 }}>
      <span style={{ ...F.body(11, 'semibold'), color: T.grayText }}>{title}</span>
      <span className="selectable" style={{ ...F.body(14, 'medium'), color: T.ink, minHeight: 17 }}>
        {value}
      </span>
    </VStack>
  )
}

/// Read-only "연결 됨" / "연결 안 됨" state shown next to each service.
function StatusBadge({ isConnected }: { isConnected: boolean }) {
  return (
    <span
      style={{
        ...F.body(12, 'bold'),
        color: isConnected ? T.green : T.grayText,
        background: isConnected ? T.greenLight : T.cardWhite,
        border: `1px solid ${isConnected ? 'transparent' : T.border}`,
        padding: '8px 20px',
        borderRadius: 8,
        whiteSpace: 'nowrap'
      }}
    >
      {isConnected ? '연결 됨' : '연결 안 됨'}
    </span>
  )
}

function NotificationRow({ title, isOn, onToggle }: { title: string; isOn: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      onClick={onToggle}
      style={{ display: 'flex', alignItems: 'center', padding: '0 8px', height: 42, background: T.itemBackground, borderRadius: 8, width: '100%' }}
    >
      <span style={{ ...F.body(12), color: T.ink }}>{title}</span>
      <Spacer />
      <NaviCheckCircle isOn={isOn} />
    </button>
  )
}
