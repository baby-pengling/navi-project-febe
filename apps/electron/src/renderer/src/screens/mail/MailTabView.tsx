import { useEffect, useRef, useState, type ReactNode } from 'react'
import { F, T } from '@/lib/theme'
import { useModel } from '@/lib/observable'
import { mailSnippet, mailTypeTitle, personDisplay, type MailDraft, type MailMessage, type MailTopic, type MailType } from '@/data/types'
import { MailTabModel, mailFilterTitle, sameMailFilter, type MailFilter } from '@/models/mail'
import type { MainDialog } from '../MainWindow'
import {
  HStack,
  NaviIcon,
  NaviImage,
  NaviLoadingStatus,
  NaviPanelHeader,
  NaviPillButton,
  NaviSegmentTabs,
  NaviTabHeader,
  Spacer,
  VStack
} from '@/components/core'
import { ErrorText, NaviCheckbox } from '@/components/shared'
import { NaviAssistantPrompt } from '@/components/AssistantPrompt'
import { WidgetColumns, WidgetLayoutButton, useWidgetLayout } from '@/components/WidgetLayout'

const MAIL_WIDGETS = [{ id: 'list', label: '메일 목록' }, { id: 'detail', label: '메일 내용' }] as const

const DRAFTS: MailFilter = { kind: 'drafts' }

function Pane({ children, spacing = 10, padding = 20, style }: { children: ReactNode; spacing?: number; padding?: number | string; style?: React.CSSProperties }) {
  return (
    <VStack spacing={spacing} style={{ padding, background: T.cardWhite, borderRadius: 10, flex: 1, minHeight: 0, ...style }}>
      {children}
    </VStack>
  )
}

/// Figma "08 메일": filter tabs, the message list, and a right panel that shows the empty
/// state, a message with AI summary / todo / reply draft, a new message, or the reply review /
/// edit flow.
export function MailTabView({ model, onDialog }: {
  model: MailTabModel
  /** Shows "메일을 보냈습니다" / "초안을 저장했습니다". */
  onDialog: (dialog: MainDialog) => void
}) {
  useModel(model)
  const widgets = useWidgetLayout('mail', MAIL_WIDGETS)

  useEffect(() => {
    void model.load()
  }, [model])

  const panel = model.panel
  const isDrafts = model.filter.kind === 'drafts'

  const rightPanel = (() => {
    switch (panel.kind) {
      case 'empty':
        return (
          <div style={{ flex: 1, background: T.cardWhite, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 30 }}>
            {model.isLoading ? <NaviLoadingStatus message="메일을 불러오는 중이에요…" /> : <VStack spacing={12} align="center" style={{ maxWidth: 280, textAlign: 'center' }}>
              <span style={{ width: 58, height: 58, borderRadius: 18, background: T.lavender, color: T.purple, display: 'grid', placeItems: 'center' }}><NaviIcon name="SidebarMail" size={26} /></span>
              <span style={{ ...F.heading(17), color: T.ink }}>{isDrafts ? '임시 보관한 메일' : '메일 내용'}</span>
              <span style={{ ...F.body(12, 'light'), color: T.grayText, lineHeight: 1.5 }}>
                {isDrafts ? '왼쪽에서 임시 보관한 메일을 선택해 주세요.' : '왼쪽에서 메일을 선택하면 여기에서 내용을 볼 수 있어요.'}
              </span>
            </VStack>}
          </div>
        )
      case 'detail': {
        const message = model.message(panel.id)
        if (!message) return null
        return (
          <VStack spacing={10} style={{ flex: 1, minHeight: 0 }}>
            <MailDetailPanel key={message.id} model={model} message={message} />
            <NaviAssistantPrompt prompt="이 메일에서 할 일을 만들어 줘" context={{ type: 'mail_message', id: message.id }} />
          </VStack>
        )
      }
      case 'compose':
        return (
          <ComposePanel
            key={panel.draft.id}
            initial={panel.draft}
            senderAddress={model.senderAddress}
            isSending={model.isSending}
            onClose={() => model.set('panel', { kind: 'empty' })}
            onSave={async (draft) => {
              const saved = await model.saveDraft(draft)
              if (saved) onDialog({ kind: 'mailDraftSaved', draft: saved })
            }}
            onSend={async (draft) => {
              const sent = await model.send(draft)
              if (sent) onDialog({ kind: 'mailSent', draft: sent })
            }}
          />
        )
      case 'topics':
        return <TopicsPanel model={model} onClose={() => model.set('panel', { kind: 'empty' })} />
      case 'replyReview':
      case 'replyEdit': {
        const message = model.message(panel.id)
        if (!message) return null
        return (
          <ReplyPanel
            model={model}
            message={message}
            isEditing={panel.kind === 'replyEdit'}
            onSend={async () => {
              const sent = await model.sendReply(message.id)
              if (sent) onDialog({ kind: 'mailSent', draft: sent })
            }}
          />
        )
      }
    }
  })()

  return (
    <VStack spacing={8} style={{ height: '100%' }}>
      <NaviTabHeader title="메일" searchPrompt="메일 검색" searchText={model.searchText} onSearchChange={(t) => model.set('searchText', t)} />
      <HStack spacing={10} style={{ minWidth: 0 }}>
        <NaviSegmentTabs
          items={model.filterTabs}
          selection={model.filter}
          onSelect={(f) => model.set('filter', f)}
          title={mailFilterTitle}
          isEqual={sameMailFilter}
          singleLine
          isGenerated={(f) => f.kind === 'topic' || f.kind === 'pastTopics'}
        />
        {model.isOrganizing && <span role="status" style={{ ...F.body(10), color: T.purple, whiteSpace: 'nowrap', flexShrink: 0 }}>AI 정리 중…</span>}
        {model.topics.length > 0 && (
          <button
            type="button"
            onClick={() => model.set('panel', { kind: 'topics' })}
            className="hover-dim"
            style={{ ...F.body(12, 'medium'), lineHeight: '16px', height: 28, color: T.purple, background: T.lavender, borderRadius: 7, padding: '0 12px', whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            주제 관리
          </button>
        )}
        <WidgetLayoutButton control={widgets} />
        <NaviSegmentTabs items={[DRAFTS]} selection={model.filter} onSelect={(f) => model.set('filter', f)} title={mailFilterTitle} isEqual={sameMailFilter} />
        <NaviPillButton title="새 메일" icon="IconPlus" style="primary" size="compact" onClick={() => model.compose()} />
      </HStack>

      <WidgetColumns id="mail" initialLeft={30} visible={panel.kind === 'empty' || widgets.visible.includes('detail') ? widgets.visible : [...widgets.visible, 'detail']} style={{ paddingBottom: 6 }} panels={{ list:
        <VStack spacing={5} className="scroll" style={{ flex: 1, minWidth: 0, padding: '15px 10px', background: T.cardWhite, borderRadius: 10 }}>
          {isDrafts ? (
            <>
              {model.drafts.length === 0 && <EmptyList text="임시 보관한 메일이 없어요." />}
              {model.drafts.map((draft) => (
                <MailListRow
                  key={draft.id}
                  sender={draft.to || '받는 사람 없음'}
                  subject={draft.subject || '(제목 없음)'}
                  snippet={draft.body}
                  time={MailTabModel.listTime(draft.savedAt)}
                  isSelected={panel.kind === 'compose' && panel.draft.id === draft.id}
                  onClick={() => model.set('panel', { kind: 'compose', draft })}
                />
              ))}
            </>
          ) : (
            <>
              {model.visibleConversations.length === 0 && (model.isLoading || model.isLoadingTopic ? <NaviLoadingStatus message="메일을 불러오는 중이에요…" compact /> : <EmptyList text="메일이 없어요." />)}
              {model.visibleConversations.map(({ latest: message, count }) => (
                <MailListRow
                  key={message.id}
                  sender={message.sender.name || message.sender.email}
                  count={count}
                  mailType={message.mailType}
                  subject={message.subject}
                  snippet={mailSnippet(message)}
                  time={MailTabModel.listTime(message.receivedAt)}
                  isStarred={message.isStarred}
                  isSelected={model.threadMessages(message).some((item) => item.id === model.selectedMessageID)}
                  onStar={() => model.toggleStar(message.id)}
                  onClick={() => model.open(message.id)}
                />
              ))}
              {model.filter.kind === 'all' && model.hasMore && !model.searchText && (
                <button
                  type="button"
                  onClick={() => void model.loadMore()}
                  disabled={model.isLoadingMore}
                  className="hover-dim"
                  style={{ ...F.body(11, 'bold'), color: T.purple, background: T.lavender, borderRadius: 8, padding: '9px 0', marginTop: 4, textAlign: 'center', flexShrink: 0 }}
                >
                  {model.isLoadingMore ? '이전 메일을 불러오는 중…' : '이전 메일 30통 더 불러오기'}
                </button>
              )}
            </>
          )}
        </VStack>
      , detail: <VStack spacing={6} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          {rightPanel}
          {/* Load / send / star failures from the `mail` Edge Function. */}
          {model.errorMessage && (
            <span style={{ padding: '0 10px' }}>
              <ErrorText>{model.errorMessage}</ErrorText>
            </span>
          )}
        </VStack> }} />
    </VStack>
  )
}

function EmptyList({ text }: { text: string }) {
  return <span style={{ ...F.body(12), color: T.grayText, padding: 10 }}>{text}</span>
}

/// Figma "Email Item / Detail": sender, star + time, bold subject (purple when selected),
/// and a one-line snippet.
function MailListRow({ sender, subject, snippet, time, count, mailType, isStarred, isSelected, onStar, onClick }: {
  sender: string
  mailType?: MailType
  subject: string
  snippet: string
  time: string
  count?: number
  /** undefined hides the star (drafts). */
  isStarred?: boolean
  isSelected: boolean
  onStar?: () => void
  onClick: () => void
}) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
        padding: '8px 10px',
        borderRadius: 5,
        background: isSelected ? T.lavender : T.itemBackground,
        border: `1px solid ${isSelected ? T.purple : 'transparent'}`,
        cursor: 'pointer',
        flexShrink: 0
      }}
    >
      <HStack style={{ height: 17 }}>
        <span className="truncate" style={{ ...F.body(10), color: T.ink }}>
          {sender}
        </span>
        {count && count > 1 && <span aria-label={`대화 ${count}개`} style={{ ...F.body(10, 'bold'), color: T.purple, flexShrink: 0 }}>{count}</span>}
        {mailType && <MailTypeChip type={mailType} />}
        <Spacer />
        <HStack spacing={5}>
          {isStarred !== undefined && (
            <button
              type="button"
              aria-label={isStarred ? '즐겨찾기 해제' : '즐겨찾기'}
              onClick={(e) => {
                e.stopPropagation()
                onStar?.()
              }}
              style={{ width: 16, height: 14, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            >
              <NaviImage name={isStarred ? 'IconStarFilled' : 'IconStar'} width={isStarred ? 13 : 14} height={16} style={{ transform: 'rotate(-90deg)' }} />
            </button>
          )}
          <span style={{ ...F.body(10), color: T.graySecondary, whiteSpace: 'nowrap' }}>{time}</span>
        </HStack>
      </HStack>
      <VStack spacing={3}>
        <span className="truncate" style={{ ...F.body(12, 'bold'), color: isSelected ? T.purple : T.ink }}>
          {subject}
        </span>
        <span className="truncate" style={{ ...F.body(10), color: T.grayText }}>
          {snippet}
        </span>
      </VStack>
    </div>
  )
}

const Divider = () => <div style={{ height: 1, background: T.border, flexShrink: 0 }} />

// MARK: - Types and topics

const TYPE_TINTS: Record<MailType, { color: string; background: string }> = {
  reply_needed: { color: T.red, background: T.redLight },
  request: { color: T.purple, background: T.lavender },
  schedule: { color: T.blue, background: T.blueLight },
  info: { color: T.green, background: T.greenLight },
  newsletter: { color: T.grayText, background: T.itemBackground },
  notification: { color: T.grayText, background: T.itemBackground }
}

function MailTypeChip({ type }: { type: MailType }) {
  const tint = TYPE_TINTS[type]
  return (
    <span title="AI가 분류한 메일 유형" style={{ ...F.body(9, 'bold'), color: tint.color, background: tint.background, border: `1px solid ${type === 'newsletter' || type === 'notification' ? T.border : 'transparent'}`, borderRadius: 8, padding: '1px 6px', whiteSpace: 'nowrap', flexShrink: 0 }}>
      {mailTypeTitle[type]}
    </span>
  )
}

/// Under the subject: the AI type, and the topic with a picker to move the message.
function MailOrganizeRow({ model, message }: { model: MailTabModel; message: MailMessage }) {
  const current = model.topic(message.topicId)
  const choices = model.topics.filter((t) => !t.isHidden || t.id === message.topicId)
  return (
    <HStack spacing={8} style={{ flexWrap: 'wrap' }}>
      <span style={{ ...F.body(10), color: T.grayText }}>유형</span>
      {message.mailType && <MailTypeChip type={message.mailType} />}
      <span style={{ ...F.body(10), color: T.grayText, marginLeft: 6 }}>주제</span>
      <select
        aria-label="주제"
        value={current?.id ?? ''}
        onChange={(e) => void model.moveToTopic(message.id, e.target.value || undefined)}
        style={{ ...F.body(11), color: T.ink, background: T.itemBackground, border: `1px solid ${T.border}`, borderRadius: 6, padding: '2px 6px', maxWidth: 220 }}
      >
        <option value="">주제 없음</option>
        {choices.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isHidden ? ' (숨김)' : ''}</option>)}
      </select>
    </HStack>
  )
}

/// "주제 관리": every topic with its mail count; rename in place, hide or show its tab, or delete it.
function TopicsPanel({ model, onClose }: { model: MailTabModel; onClose: () => void }) {
  const active = new Set(model.activeTopics.map((t) => t.id))
  const groups: { title: string; topics: MailTopic[] }[] = [
    { title: '진행 중인 주제', topics: model.topics.filter((t) => !t.isHidden && active.has(t.id)) },
    { title: '지난 주제 · 30일 동안 새 메일 없음', topics: model.topics.filter((t) => !t.isHidden && !active.has(t.id)) },
    { title: '숨긴 주제', topics: model.topics.filter((t) => t.isHidden) }
  ]
  return (
    <Pane spacing={14} padding="15px 20px">
      <NaviPanelHeader title="주제 관리" onClose={onClose} />
      <span style={{ ...F.body(11, 'light'), color: T.grayText, lineHeight: 1.5 }}>
        AI가 메일함을 보고 진행 중인 일을 주제로 묶었어요. 주제는 Gmail 라벨로도 붙어요. 이름을 바꾸거나 숨기거나 삭제할 수 있어요. 메일을 다른 주제로 옮기려면 메일을 열고 주제를 고르세요.
      </span>
      <VStack spacing={16} className="scroll" style={{ flex: 1, minHeight: 0 }}>
        {groups.filter((g) => g.topics.length).map((group) => (
          <VStack key={group.title} spacing={6}>
            <span style={{ ...F.title(12), color: T.ink }}>{group.title}</span>
            {group.topics.map((topic) => <TopicRow key={topic.id} model={model} topic={topic} />)}
          </VStack>
        ))}
      </VStack>
    </Pane>
  )
}

function TopicRow({ model, topic }: { model: MailTabModel; topic: MailTopic }) {
  const [name, setName] = useState(topic.name)
  const [isConfirmingDelete, setConfirmingDelete] = useState(false)
  const [isDeleting, setDeleting] = useState(false)
  useEffect(() => setName(topic.name), [topic.name])
  const commit = () => {
    if (name.trim() && name.trim() !== topic.name) void model.renameTopic(topic.id, name)
    else setName(topic.name)
  }
  const remove = async () => {
    setDeleting(true)
    if (!(await model.deleteTopic(topic.id))) {
      setDeleting(false)
      setConfirmingDelete(false)
    }
  }
  // Confirming keeps the row's shape: the name stays, the actions turn into the question.
  return (
    <VStack
      spacing={4}
      style={{
        padding: '6px 6px 6px 10px',
        background: isConfirmingDelete ? T.redLight : T.itemBackground,
        borderRadius: 8,
        transition: 'background 0.15s ease',
        opacity: isDeleting ? 0.6 : 1
      }}
    >
      <HStack spacing={8} style={{ minHeight: 28 }}>
        <input
          value={name}
          aria-label={`${topic.name} 이름`}
          maxLength={40}
          readOnly={isConfirmingDelete}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') setName(topic.name)
          }}
          style={{ ...F.body(12, 'bold'), color: topic.isHidden ? T.grayText : T.ink, flex: 1, minWidth: 0, background: 'transparent' }}
        />
        {isConfirmingDelete ? (
          <>
            <span style={{ ...F.body(11, 'medium'), color: T.red, whiteSpace: 'nowrap' }}>삭제할까요?</span>
            <SmallTextButton title="취소" color={T.grayText} disabled={isDeleting} onClick={() => setConfirmingDelete(false)} />
            <SmallTextButton title={isDeleting ? '삭제 중…' : '삭제'} color={T.cardWhite} background={T.red} disabled={isDeleting} onClick={() => void remove()} />
          </>
        ) : (
          <>
            <span style={{ ...F.body(10), color: T.grayText, whiteSpace: 'nowrap' }}>
              메일 {topic.messageCount}통{topic.lastMessageAt ? ` · ${MailTabModel.listTime(topic.lastMessageAt)}` : ''}
            </span>
            <SmallTextButton title={topic.isHidden ? '보이기' : '숨기기'} color={T.purple} onClick={() => void model.setTopicHidden(topic.id, !topic.isHidden)} />
            <button
              type="button"
              aria-label={`${topic.name} 삭제`}
              title="주제 삭제"
              onClick={() => setConfirmingDelete(true)}
              className="topic-delete"
              style={{ display: 'grid', placeItems: 'center', width: 26, height: 26, borderRadius: 6, color: T.grayText }}
            >
              <NaviIcon name="IconTrash" size={14} />
            </button>
          </>
        )}
      </HStack>
      {isConfirmingDelete && (
        <span style={{ ...F.body(10), color: T.grayText, paddingRight: 4 }}>
          메일 {topic.messageCount}통은 그대로 남고, Navi가 만든 Gmail 라벨만 지워져요.
        </span>
      )}
    </VStack>
  )
}

/// Small text action for dense rows (topic list): no border, tinted on hover.
function SmallTextButton({ title, color, background, disabled, onClick }: {
  title: string
  color: string
  background?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="hover-dim"
      style={{ ...F.body(11, 'bold'), color, background: background ?? 'transparent', padding: '4px 10px', borderRadius: 6, whiteSpace: 'nowrap', flexShrink: 0, opacity: disabled ? 0.6 : 1 }}
    >
      {title}
    </button>
  )
}

function ItemBox({ children, spacing = 10 }: { children: ReactNode; spacing?: number }) {
  return <VStack spacing={spacing} style={{ padding: '12px 14px', background: T.itemBackground, borderRadius: 10, flexShrink: 0 }}>{children}</VStack>
}

// MARK: - Detail

function MailDetailPanel({ model, message }: { model: MailTabModel; message: MailMessage }) {
  const [isAddingTodo, setAddingTodo] = useState(false)
  const thread = model.threadMessages(message)
  const isAdded = model.addedTodoMessageIDs.has(message.id)
  const draft = message.replyDraft
  const isLoadingInsight = model.loadingSummaryIDs.has(message.id) && message.summary.length === 0
  const hasInsight = message.summary.length > 0 || !!message.suggestedTodo || draft !== undefined
  return (
    <Pane spacing={15} padding="15px 20px">
      <VStack spacing={10}>
        <span className="selectable" style={{ ...F.heading(18), color: T.ink }}>
          {message.subject}
        </span>
        <HStack spacing={8}>
          {message.mailType && <MailOrganizeRow model={model} message={message} />}
          <Spacer />
          {!hasInsight && !isLoadingInsight && (
            <NaviPillButton title="AI 요약·답장 초안" size="compact" onClick={() => void model.summarize(message.id)} />
          )}
        </HStack>
        <Divider />
      </VStack>
      <HStack spacing={16} align="stretch" style={{ flex: 1, minHeight: 0 }}>
        <VStack spacing={6} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          {/* Shown once the conversation (and, for a lone message, its full body) has loaded, so the
              inbox's plain-text copy never flashes before the real view. Newest message open, like Gmail. */}
          {model.isLoadingThread(message) || (thread.length <= 1 && !model.isBodyLoaded(message.id))
            ? <div className="body-wait" style={{ flex: 1, minHeight: 0 }}><NaviLoadingStatus message="메일을 여는 중…" compact /></div>
            : thread.length > 1
              ? <ConversationView key={thread[0].id} model={model} thread={thread} />
              : <SingleMessage model={model} message={message} />}
        </VStack>
        {/* AI column: summary, suggested todo and reply draft beside the body, so the body keeps its height. */}
        {(hasInsight || isLoadingInsight) && (
          <VStack spacing={10} className="scroll" style={{ width: 280, flexShrink: 0, minHeight: 0 }}>
            {isLoadingInsight && <ItemBox><NaviLoadingStatus message="AI 요약을 불러오는 중…" compact /></ItemBox>}
            {message.summary.length > 0 && (
              <ItemBox>
                <span style={{ ...F.title(12), color: T.purple }}>AI 요약</span>
                <VStack spacing={6}>
                  {message.summary.map((item, i) => (
                    <HStack key={i} spacing={6} align="baseline" style={{ ...F.body(12), color: T.ink, lineHeight: 1.5 }}>
                      <span>•</span>
                      <span>
                        {item.lead ? (
                          <>
                            <b>{item.lead}</b>: {item.text}
                          </>
                        ) : (
                          item.text
                        )}
                      </span>
                    </HStack>
                  ))}
                </VStack>
              </ItemBox>
            )}
            {message.suggestedTodo && (
              <ItemBox>
                <span style={{ ...F.title(12), color: T.purple }}>추천 할 일</span>
                <HStack spacing={8} align="flex-start">
                  <NaviCheckbox isChecked={isAdded} />
                  <span style={{ ...F.body(12), color: T.ink, lineHeight: 1.5 }}>{message.suggestedTodo}</span>
                </HStack>
                <HStack>
                  <Spacer />
                  <NaviPillButton
                    title={isAdded ? '추가됨' : isAddingTodo ? '추가 중…' : '할 일에 추가'}
                    style={isAdded ? 'success' : 'accent'}
                    onClick={async () => {
                      if (isAdded || isAddingTodo) return
                      setAddingTodo(true)
                      await model.addSuggestedTodo(message.id)
                      setAddingTodo(false)
                    }}
                  />
                </HStack>
              </ItemBox>
            )}
            {draft !== undefined && (
              <ItemBox>
                <span style={{ ...F.title(12), color: T.purple }}>답장 초안</span>
                <span
                  style={{
                    ...F.body(12),
                    color: T.ink,
                    lineHeight: 1.5,
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden'
                  }}
                >
                  {draft.split('\n').filter(Boolean)[2] ?? draft}
                </span>
                <HStack>
                  <Spacer />
                  <NaviPillButton title="검토 후 전송" style="primary" onClick={() => model.set('panel', { kind: 'replyReview', id: message.id })} />
                </HStack>
              </ItemBox>
            )}
          </VStack>
        )}
      </HStack>
    </Pane>
  )
}

const MAIL_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; img-src https: data:; style-src 'unsafe-inline' https:; font-src https: data:">`

/// Evens out HTML mail: one font, one text size, left-aligned, images and tables kept inside
/// the pane. Headings stay a little larger so structure survives. It goes before the mail (so
/// the first paint is already even, no flash) and its selectors are specific enough
/// (`body:not(#a):not(#b)`) to beat the mail's own styles anyway.
const B = 'body:not(#navi-a):not(#navi-b)'
const MAIL_READABLE_CSS = `<style>
html { margin: 0 !important; padding: 0 !important; background: #fff !important; }
${B} { margin: 0 !important; padding: 2px 4px 16px !important; background: #fff !important; color: #19191C; word-break: keep-all; overflow-wrap: anywhere; }
${B}, ${B} * {
  font-family: -apple-system, 'Apple SD Gothic Neo', 'Pretendard', 'Segoe UI', sans-serif !important;
  font-size: 13px !important;
  line-height: 1.65 !important;
  letter-spacing: normal !important;
  text-align: left !important;
}
${B} h1, ${B} h1 * { font-size: 17px !important; font-weight: 700 !important; }
${B} h2, ${B} h2 *, ${B} h3, ${B} h3 * { font-size: 15px !important; font-weight: 700 !important; }
${B} h4, ${B} h4 *, ${B} h5, ${B} h5 *, ${B} h6, ${B} h6 * { font-size: 13px !important; font-weight: 700 !important; }
${B} h1, ${B} h2, ${B} h3, ${B} h4, ${B} p { margin: 0 0 10px !important; }
${B} img { max-width: 100% !important; height: auto !important; }
${B} table { max-width: 100% !important; }
${B} pre { white-space: pre-wrap !important; }
${B} a { color: #7165FF !important; }
</style>`

/// The iframe document for an HTML mail body; `readable` adds MAIL_READABLE_CSS up front.
function mailDocument(html: string, readable: boolean): string {
  return `${MAIL_CSP}${readable ? MAIL_READABLE_CSS : ''}${html}`
}

/// Sandboxed HTML mail that appears once its document has loaded (no half-painted frame).
function MailFrame({ title, html, readable, height }: { title: string; html: string; readable: boolean; height?: number }) {
  const [isLoaded, setLoaded] = useState(false)
  const doc = mailDocument(html, readable)
  useEffect(() => setLoaded(false), [doc])
  return (
    <iframe
      title={title}
      sandbox="allow-popups"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      onLoad={() => setLoaded(true)}
      style={{ width: '100%', height: height ?? '100%', minHeight: height ? undefined : 240, border: 0, background: T.cardWhite, opacity: isLoaded ? 1 : 0, transition: 'opacity 0.15s ease' }}
    />
  )
}

const isMyMail = (model: MailTabModel, item: MailMessage) => item.sender.email.toLowerCase() === model.senderAddress.toLowerCase()
const senderLabel = (model: MailTabModel, item: MailMessage) => (isMyMail(model, item) ? '나' : item.sender.name || item.sender.email)

/// Round initial (or "나" for the user's own mail).
function Avatar({ name, isMine, size = 27 }: { name: string; isMine: boolean; size?: number }) {
  const initial = isMine ? '나' : (name.replace(/^[^\p{L}\p{N}]+/u, '').charAt(0) || '?').toUpperCase()
  return (
    <span aria-hidden style={{ ...F.body(size > 24 ? 11 : 10, 'bold'), color: isMine ? T.cardWhite : T.purple, background: isMine ? T.purple : T.lavender, borderRadius: '50%', width: size, height: size, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
      {initial}
    </span>
  )
}

/// "원본 보기" / "정리된 보기" for an HTML body.
function OriginalToggle({ showOriginal, onToggle }: { showOriginal: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      title={showOriginal ? '글자 크기와 정렬을 맞춘 보기로 돌아가요' : '보낸 사람이 꾸민 그대로 보여요'}
      style={{ ...F.body(10, 'medium'), color: T.purple, whiteSpace: 'nowrap', padding: '2px 4px' }}
    >
      {showOriginal ? '정리된 보기' : '원본 보기'}
    </button>
  )
}

/// A message without a conversation: sender line, then the body filling the pane.
function SingleMessage({ model, message }: { model: MailTabModel; message: MailMessage }) {
  /** HTML mail is shown with uniform text by default; this shows the sender's own styling. */
  const [showOriginal, setShowOriginal] = useState(false)
  const mine = isMyMail(model, message)
  return (
    <VStack spacing={10} style={{ flex: 1, minHeight: 0 }}>
      <HStack>
        <HStack spacing={10} style={{ minWidth: 0 }}>
          <Avatar name={senderLabel(model, message)} isMine={mine} />
          <span style={{ ...F.body(12, 'bold'), color: T.ink, whiteSpace: 'nowrap' }}>{senderLabel(model, message)}</span>
          {!mine && <span className="truncate selectable" style={{ ...F.body(10), color: T.grayText }}>&lt;{message.sender.email}&gt;</span>}
        </HStack>
        <Spacer />
        {message.bodyHtml && <OriginalToggle showOriginal={showOriginal} onToggle={() => setShowOriginal(!showOriginal)} />}
        <span style={{ ...F.body(10), color: T.grayText, whiteSpace: 'nowrap', marginLeft: 6 }}>{MailTabModel.longDate(message.receivedAt)}</span>
      </HStack>
      <div className="scroll selectable" style={{ flex: 1, minWidth: 0, minHeight: 0, ...F.body(13), color: T.ink, lineHeight: 1.65, overflowWrap: 'anywhere' }}>
        {message.bodyHtml ? <MailFrame title={`${message.subject} 원본 메일`} html={message.bodyHtml} readable={!showOriginal} /> : <MailBody text={message.body} />}
      </div>
    </VStack>
  )
}

/// A conversation like Gmail: only the newest message is open. Long conversations show the
/// first message, a count bubble for the ones in between, then the last two; the bubble lists
/// every message. Any collapsed row opens in place, and an open header collapses again.
function ConversationView({ model, thread }: { model: MailTabModel; thread: MailMessage[] }) {
  const last = thread[thread.length - 1]
  // Only what the user changed is stored, so the newest message stays open even when the full
  // conversation loads after the first render (which shows just the inbox's copies).
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  const [unfolded, setUnfolded] = useState(false)
  const lastRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: 'start' })
  }, [last.id])
  const isOpen = (id: string) => opened.has(id) || (id === last.id && !closed.has(id))
  const toggle = (id: string) => {
    const without = (set: Set<string>) => new Set([...set].filter((item) => item !== id))
    if (isOpen(id)) {
      setOpened(without(opened))
      if (id === last.id) setClosed(new Set([...closed, id]))
    } else {
      setClosed(without(closed))
      setOpened(new Set([...opened, id]))
    }
  }
  // Gmail folds only when it saves at least two rows: first, [n], second-to-last, last.
  const folded = !unfolded && thread.length >= 5 ? new Set(thread.slice(1, -2).map((m) => m.id)) : new Set<string>()

  const rows: ReactNode[] = []
  thread.forEach((item, index) => {
    if (folded.has(item.id)) {
      if (index === 1) rows.push(<FoldBubble key="fold" count={folded.size} onClick={() => setUnfolded(true)} />)
      return
    }
    rows.push(
      isOpen(item.id) ? (
        <div key={item.id} ref={item.id === last.id ? lastRef : undefined}>
          <ConversationMessage model={model} message={item} onCollapse={() => toggle(item.id)} />
        </div>
      ) : (
        <ThreadRow
          key={item.id}
          model={model}
          message={item}
          // The fold's double line already separates it from the bubble below.
          divider={!(folded.size > 0 && index === 0)}
          onClick={() => toggle(item.id)}
        />
      )
    )
  })
  return (
    <VStack spacing={0} className="scroll" style={{ flex: 1, minHeight: 0 }}>
      {rows}
    </VStack>
  )
}

/// Gmail's folded-messages marker: the count in a circle on a double line across the
/// conversation. On hover the count turns into an unfold icon.
function FoldBubble({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="fold-row"
      aria-label={`메일 ${count}통 더 보기`}
      title={`메일 ${count}통 더 보기`}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', height: 46, padding: '0 6px', flexShrink: 0 }}
    >
      <span aria-hidden style={{ position: 'absolute', left: 0, right: 0, top: 'calc(50% - 2.5px)', height: 4, borderTop: `1px solid ${T.borderLight}`, borderBottom: `1px solid ${T.borderLight}` }} />
      <span
        className="fold-bubble"
        style={{ ...F.body(11, 'medium'), position: 'relative', color: T.grayText, background: T.cardWhite, border: `1px solid ${T.border}`, borderRadius: '50%', width: 30, height: 30, display: 'grid', placeItems: 'center' }}
      >
        <span className="fold-count">{count}</span>
        <span className="fold-icon"><NaviIcon name="IconUnfold" size={15} /></span>
      </span>
    </button>
  )
}

/// One collapsed message, Gmail-style: sender over a one-line snippet, time on the right.
function ThreadRow({ model, message, divider = true, onClick }: { model: MailTabModel; message: MailMessage; divider?: boolean; onClick: () => void }) {
  const name = senderLabel(model, message)
  return (
    <button
      type="button"
      onClick={onClick}
      className="thread-row"
      style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '10px 6px', borderBottom: divider ? `1px solid ${T.borderLight}` : 'none', textAlign: 'left', flexShrink: 0 }}
    >
      <Avatar name={name} isMine={isMyMail(model, message)} />
      <VStack spacing={2} style={{ flex: 1, minWidth: 0 }}>
        <HStack spacing={8}>
          <span className="truncate" style={{ ...F.body(12, 'bold'), color: T.ink, flex: 1, minWidth: 0 }}>{name}</span>
          <span style={{ ...F.body(10), color: T.graySecondary, flexShrink: 0 }}>{MailTabModel.listTime(message.receivedAt)}</span>
        </HStack>
        <span className="truncate" style={{ ...F.body(11), color: T.grayText }}>{splitQuoted(mailSnippet(message)).main}</span>
      </VStack>
    </button>
  )
}

/// One expanded message of a conversation: header (click to collapse) and the body as text,
/// with the quoted earlier mail tucked behind "이전 내용 보기".
function ConversationMessage({ model, message, onCollapse }: { model: MailTabModel; message: MailMessage; onCollapse: () => void }) {
  const [showQuoted, setShowQuoted] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const mine = isMyMail(model, message)
  const { main, quoted } = splitQuoted(message.body)
  return (
    <VStack spacing={10} style={{ padding: '12px 6px 16px', borderBottom: `1px solid ${T.borderLight}`, flexShrink: 0 }}>
      <HStack onClick={onCollapse} style={{ cursor: 'pointer' }}>
        <HStack spacing={10} style={{ minWidth: 0 }}>
          <Avatar name={senderLabel(model, message)} isMine={mine} />
          <span style={{ ...F.body(12, 'bold'), color: T.ink, whiteSpace: 'nowrap' }}>{senderLabel(model, message)}</span>
          {!mine && <span className="truncate selectable" style={{ ...F.body(10), color: T.grayText }}>&lt;{message.sender.email}&gt;</span>}
        </HStack>
        <Spacer />
        {message.bodyHtml && <OriginalToggle showOriginal={showOriginal} onToggle={() => setShowOriginal(!showOriginal)} />}
        <span style={{ ...F.body(10), color: T.grayText, whiteSpace: 'nowrap', marginLeft: 6 }}>{MailTabModel.longDate(message.receivedAt)}</span>
      </HStack>
      {showOriginal && message.bodyHtml ? (
        <MailFrame title={`${message.subject} 원본 메일`} html={message.bodyHtml} readable={false} height={420} />
      ) : (
        <div className="selectable" style={{ ...F.body(13), color: T.ink, lineHeight: 1.65, overflowWrap: 'anywhere', paddingLeft: 37 }}>
          <MailBody text={main || message.body} />
          {quoted && (
            <VStack spacing={6} style={{ marginTop: 8 }}>
              <button type="button" onClick={() => setShowQuoted(!showQuoted)} style={{ ...F.body(10, 'medium'), color: T.grayText, background: T.itemBackground, borderRadius: 6, padding: '1px 8px', alignSelf: 'flex-start' }}>
                {showQuoted ? '이전 내용 숨기기' : '··· 이전 내용 보기'}
              </button>
              {showQuoted && (
                <div style={{ ...F.body(12), color: T.grayText }}>
                  <MailBody text={quoted} />
                </div>
              )}
            </VStack>
          )}
        </div>
      )}
    </VStack>
  )
}

/// Splits a reply's own text from the earlier mail it quotes ("2026년 11월 23일 (월) 오전 11:26,
/// …님이 작성:", "On … wrote:", "-----Original Message-----", or ">" lines).
function splitQuoted(text: string): { main: string; quoted?: string } {
  const markers = [
    /\d{4}년\s*\d{1,2}월\s*\d{1,2}일\s*\([^)]{1,3}\)\s*(?:오전|오후)\s*\d{1,2}:\d{2}[^]{0,200}?(?:님이|작성)/,
    /(?:^|\n)\s*On [^\n]{5,200}(?:\n[^\n]{0,200})?\swrote:/,
    /-{2,}\s*(?:Original Message|원본 메일|Forwarded message|전달된 메일)/i,
    /(?:^|\n)>/
  ]
  let cut = -1
  for (const marker of markers) {
    const found = marker.exec(text)
    if (found && (cut < 0 || found.index < cut)) cut = found.index
  }
  if (cut <= 0) return { main: text }
  const main = text.slice(0, cut).trimEnd()
  return main ? { main, quoted: text.slice(cut).trim() } : { main: text }
}

interface QuoteNode { children: (string[] | QuoteNode)[] }

/// Mail text where lines starting with ">" are quoted earlier mail (one ">" per level, as the
/// server writes Gmail's nested blockquotes). Each level is indented with its own left line,
/// so every earlier message reads as its own block.
function MailBody({ text }: { text: string }) {
  const root: QuoteNode = { children: [] }
  const stack = [root]
  for (const line of text.replace(/\n{3,}/g, '\n\n').split(/\r?\n/)) {
    const depth = line.match(/^>+/)?.[0].length ?? 0
    const content = depth ? line.slice(depth).replace(/^ /, '') : line
    while (stack.length - 1 < depth) {
      const node: QuoteNode = { children: [] }
      stack[stack.length - 1].children.push(node)
      stack.push(node)
    }
    while (stack.length - 1 > depth) stack.pop()
    const children = stack[stack.length - 1].children
    const tail = children[children.length - 1]
    if (Array.isArray(tail)) tail.push(content)
    else children.push([content])
  }
  return <QuoteBlock node={root} />
}

function QuoteBlock({ node }: { node: QuoteNode }) {
  return <>
    {node.children.map((child, index) => Array.isArray(child)
      ? <MailLines key={index} lines={trimBlank(child)} />
      : <div key={index} style={{ borderLeft: `2px solid ${T.border}`, paddingLeft: 12, margin: '4px 0 6px' }}><QuoteBlock node={child} /></div>)}
  </>
}

/// Blank lines at a quote's edges would only pad the indented block.
function trimBlank(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && !lines[start].trim()) start++
  while (end > start && !lines[end - 1].trim()) end--
  return lines.slice(start, end)
}

function MailLines({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null
  // Lines sit back to back like Gmail; an empty line is one line tall (the blank between paragraphs).
  return <VStack spacing={0}>
    {lines.map((line, index) => {
      const heading = line.match(/^#{1,6}\s+(.+)/)
      const content = heading?.[1] ?? line
      const pieces = content.split(/(\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/\S+|\*\*[^*]+\*\*)/g)
      return <div key={index} style={{ minHeight: line ? undefined : '1.65em', fontWeight: heading ? 700 : undefined, fontSize: heading ? 15 : undefined }}>
        {pieces.map((piece, pieceIndex) => {
          const markdownLink = piece.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)
          const rawURL = piece.match(/^https?:\/\/\S+$/)
          const url = markdownLink?.[2] ?? rawURL?.[0]
          if (url) return <a key={pieceIndex} href={url} target="_blank" rel="noopener noreferrer" style={{ color: T.purple, textDecoration: 'underline' }}>{markdownLink?.[1] ?? '링크 열기'}</a>
          if (piece.startsWith('**') && piece.endsWith('**')) return <strong key={pieceIndex}>{piece.slice(2, -2)}</strong>
          return piece
        })}
      </div>
    })}
  </VStack>
}

// MARK: - Compose

/// Figma "08 - 메일 > 새 메일": sender, 받는 사람, 제목, 내용, 임시 저장 / 보내기.
function ComposePanel({ initial, senderAddress, isSending, onClose, onSave, onSend }: {
  initial: MailDraft
  senderAddress: string
  isSending: boolean
  onClose: () => void
  onSave: (draft: MailDraft) => Promise<void> | void
  onSend: (draft: MailDraft) => Promise<void> | void
}) {
  const [draft, setDraft] = useState(initial)
  const [pendingAction, setPendingAction] = useState<'save' | 'send' | null>(null)
  const runAction = async (action: 'save' | 'send') => {
    if (pendingAction) return
    setPendingAction(action)
    try {
      await (action === 'save' ? onSave(draft) : onSend(draft))
    } finally {
      setPendingAction(null)
    }
  }
  const canSend = draft.to.includes('@') && draft.body.trim() !== ''
  const field = (title: string, value: string, onChange: (value: string) => void) => (
    <VStack spacing={4} style={{ padding: 10, border: `1px solid ${T.border}`, borderRadius: 10 }}>
      <span style={{ ...F.body(10), color: T.grayText }}>{title}</span>
      <input value={value} aria-label={title} onChange={(e) => onChange(e.target.value)} style={{ ...F.body(12), color: T.ink }} />
    </VStack>
  )
  return (
    <Pane>
      <NaviPanelHeader title={draft.replyTo ? '답장' : '새 메일'} onClose={onClose} />
      <HStack spacing={12} style={{ height: 22 }}>
        <span style={{ ...F.body(10), color: T.grayText, width: 85 }}>보내는 사람</span>
        <span style={{ ...F.body(12), color: T.ink }}>{senderAddress}</span>
      </HStack>
      {field('받는 사람', draft.to, (to) => setDraft({ ...draft, to }))}
      {field('제목', draft.subject, (subject) => setDraft({ ...draft, subject }))}
      <VStack spacing={9} style={{ padding: 14, flex: 1, minHeight: 0, border: `1px solid ${T.border}`, borderRadius: 10 }}>
        <span style={{ ...F.body(10), color: T.grayText }}>내용</span>
        <textarea
          value={draft.body}
          aria-label="내용"
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          style={{ ...F.body(12), color: T.ink, flex: 1 }}
        />
      </VStack>
      <HStack spacing={10}>
        <Spacer />
        <NaviPillButton title="임시 저장" size="large" disabled={isSending || pendingAction === 'send'} isLoading={pendingAction === 'save'} loadingMessage="초안을 저장하는 중…" onClick={() => void runAction('save')} />
        <NaviPillButton title="보내기" style="primary" size="large" disabled={!canSend || isSending || pendingAction === 'save'} isLoading={pendingAction === 'send'} loadingMessage="메일을 보내는 중…" onClick={() => void runAction('send')} />
      </HStack>
    </Pane>
  )
}

// MARK: - Reply review / edit

/// Figma "08 - 메일 > 답장 초안 검토" and "> 수정": the original message, then the reply draft
/// (read-only or editable), then 초안 수정 / 이대로 답장 전송하기 (or 수정 취소 / 검토 완료).
function ReplyPanel({ model, message, isEditing, onSend }: {
  model: MailTabModel
  message: MailMessage
  isEditing: boolean
  onSend: () => void
}) {
  const [editedText, setEditedText] = useState(() => model.replyBody(message))
  return (
    <Pane>
      <NaviPanelHeader
        title={isEditing ? '답장 초안 수정' : '답장 초안 검토'}
        onClose={() => model.set('panel', { kind: 'detail', id: message.id })}
      />
      <VStack spacing={6} style={{ padding: 14 }}>
        <HStack style={{ ...F.body(10), color: T.grayText }}>
          <span className="truncate">원본 메일 · {personDisplay(message.sender)}</span>
          <Spacer />
          <span style={{ whiteSpace: 'nowrap' }}>{MailTabModel.longDate(message.receivedAt)}</span>
        </HStack>
        <span style={{ ...F.title(14), color: T.ink }}>{message.subject}</span>
        <span
          style={{ ...F.body(12), color: T.ink, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
        >
          {mailSnippet(message)}
        </span>
      </VStack>
      <Divider />
      <HStack spacing={10}>
        <span style={{ ...F.title(14), color: T.ink }}>답장 내용</span>
        {!isEditing && <span style={{ ...F.body(10), color: T.purple }}>초안 · 전송 전 수정 가능</span>}
      </HStack>
      <VStack
        spacing={10}
        style={{
          padding: '15px 20px',
          background: isEditing ? T.cardWhite : T.itemBackground,
          borderRadius: 10,
          border: `1px solid ${isEditing ? T.border : 'transparent'}`,
          minHeight: 0
        }}
      >
        <HStack spacing={12} style={{ padding: '0 8px' }}>
          <span style={{ ...F.body(10), color: T.grayText }}>받는 사람</span>
          <span style={{ ...F.body(12), color: T.ink }}>
            <b>{message.sender.name}</b> &lt;{message.sender.email}&gt;
          </span>
        </HStack>
        <Divider />
        {isEditing ? (
          <textarea value={editedText} onChange={(e) => setEditedText(e.target.value)} style={{ ...F.body(12), color: T.ink, minHeight: 120 }} />
        ) : (
          <span className="scroll selectable" style={{ ...F.body(12), color: T.ink, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
            {model.replyBody(message)}
          </span>
        )}
      </VStack>
      {!isEditing && <span style={{ ...F.body(10), color: T.grayText }}>전송하면 위 내용이 {message.sender.name}님에게 전달됩니다.</span>}
      <Spacer />
      <HStack spacing={10}>
        <Spacer />
        {isEditing ? (
          <>
            <NaviPillButton title="수정 취소" style="outline" size="large" onClick={() => model.set('panel', { kind: 'replyReview', id: message.id })} />
            <NaviPillButton
              title="검토 완료"
              style="primary"
              size="large"
              onClick={() => {
                model.updateReplyDraft(message.id, editedText)
                model.set('panel', { kind: 'replyReview', id: message.id })
              }}
            />
          </>
        ) : (
          <>
            <NaviPillButton
              title="초안 수정"
              size="large"
              onClick={() => {
                setEditedText(model.replyBody(message))
                model.set('panel', { kind: 'replyEdit', id: message.id })
              }}
            />
            <NaviPillButton title="이대로 답장 전송하기" style="primary" size="large" isLoading={model.isSending} loadingMessage="답장을 보내는 중…" onClick={onSend} />
          </>
        )}
      </HStack>
    </Pane>
  )
}
