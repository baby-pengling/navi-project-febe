import { Observable } from '@/lib/observable'
import { format, isToday, startOfDay, DAY } from '@/lib/dates'
import { isServerError, isUnavailable, edgeMessage, type EdgeServices, type MailService } from '@/data/edge'
import { newMailDraft, type MailDraft, type MailMessage, type MailTopic } from '@/data/types'
import type { TodoTabModel } from './todo'

export type MailFilter =
  | { kind: 'all' }
  | { kind: 'starred' }
  | { kind: 'category'; name: string }
  /** An AI topic ("카이리 지원"). */
  | { kind: 'topic'; id: string; name: string }
  /** Topics with no new mail for TOPIC_ACTIVE_DAYS. */
  | { kind: 'pastTopics' }
  | { kind: 'drafts' }

export const mailFilterTitle = (filter: MailFilter): string => {
  switch (filter.kind) {
    case 'all': return '전체'
    case 'starred': return '즐겨찾기'
    case 'drafts': return '임시 보관함'
    case 'pastTopics': return '지난 주제'
    case 'topic':
    case 'category': return filter.name
  }
}

export const sameMailFilter = (a: MailFilter, b: MailFilter): boolean => {
  if (a.kind !== b.kind) return false
  if (a.kind === 'topic') return a.id === (b as { id: string }).id
  if (a.kind === 'category') return a.name === (b as { name: string }).name
  return true
}

/// Mail Claude summarizes as soon as it's opened: someone is waiting on the user. Everything
/// else (notices, newsletters, alerts) is summarized only when the user asks.
const needsAutoInsight = (message: MailMessage) => message.mailType === 'reply_needed' || message.mailType === 'request'

/// A topic with no new mail for this long moves to "지난 주제".
const TOPIC_ACTIVE_DAYS = 30
/// `POST mail/classify` rounds per load (60 messages each).
const MAX_CLASSIFY_ROUNDS = 4

function conversationKey(message: MailMessage, self: string): string {
  if (message.threadId) return `thread:${message.threadId}`
  const subject = message.subject.replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/gi, '').trim().toLowerCase()
  if (!subject || subject === '(제목 없음)') return `message:${message.id}`
  const others = [message.sender.email, ...(message.to ?? [])]
    .map((address) => address.trim().toLowerCase())
    .filter((address) => address && address !== self.toLowerCase())
    .sort()
  return others.length ? `subject:${subject}|${[...new Set(others)].join(',')}` : `message:${message.id}`
}

export type MailPanel =
  | { kind: 'empty' }
  | { kind: 'detail'; id: string }
  | { kind: 'compose'; draft: MailDraft }
  | { kind: 'replyReview'; id: string }
  | { kind: 'replyEdit'; id: string }
  /** Rename / hide topics. */
  | { kind: 'topics' }

/// State for the "메일" tab (Figma "08 메일"). Messages, labels, drafts, sending, and AI
/// summaries go through the `mail` Edge Function; failures show as `errorMessage`.
/// "할 일에 추가" creates a real todo through the todo tab's model.
export class MailTabModel extends Observable {
  messages: MailMessage[] = []
  drafts: MailDraft[] = []
  filter: MailFilter = { kind: 'all' }
  searchText = ''
  panel: MailPanel = { kind: 'empty' }
  addedTodoMessageIDs = new Set<string>()
  errorMessage: string | null = null
  isLoading = false
  isSending = false
  /** Messages whose summary request is in flight. */
  loadingSummaryIDs = new Set<string>()
  /** AI topics, newest activity first. */
  topics: MailTopic[] = []
  /** New mail is being sorted into types and topics. */
  isOrganizing = false
  /** Older inbox mail exists beyond what's loaded ("메일 더 불러오기"). */
  hasMore = false
  isLoadingMore = false
  /** A topic tab's mail is being fetched. */
  isLoadingTopic = false
  private nextPageToken: string | undefined
  /** Older pages were loaded, so a refresh keeps the current page token. */
  private hasPagedBack = false
  private loadedTopicIDs = new Set<string>()

  readonly senderAddress: string
  private loadedSummaryIDs = new Set<string>()
  private threadCache = new Map<string, MailMessage[]>()
  private loadingThreadKeys = new Set<string>()
  /** Messages whose full body (HTML or text) was loaded. */
  private loadedBodyIDs = new Set<string>()

  constructor(
    private todoModel: TodoTabModel,
    private services: EdgeServices | null,
    senderAddress: string,
    readonly senderName: string
  ) {
    super()
    this.senderAddress = senderAddress || 'me@navi.app'
  }

  set<K extends 'filter' | 'searchText' | 'panel' | 'errorMessage'>(key: K, value: this[K]): void {
    this[key] = value
    this.changed()
    if (key === 'filter') void this.loadFilterMail()
  }

  /// Keeps what's on screen and adds `incoming` (fresh copies win, but bodies, summaries and
  /// drafts already loaded this session stay).
  private merge(incoming: MailMessage[], options: { replaceFirstPage?: boolean } = {}): void {
    const fresh = new Map(incoming.map((m) => [m.id, m]))
    const keep = (previous: MailMessage, next: MailMessage): MailMessage => ({
      ...next,
      body: previous.bodyHtml || this.loadedBodyIDs.has(next.id) ? previous.body : next.body,
      bodyHtml: previous.bodyHtml ?? next.bodyHtml,
      summary: previous.summary,
      suggestedTodo: previous.suggestedTodo,
      replyDraft: previous.replyDraft,
      category: next.category ?? previous.category
    })
    const updated = this.messages.map((m) => (fresh.has(m.id) ? keep(m, fresh.get(m.id)!) : m))
    const known = new Set(this.messages.map((m) => m.id))
    const added = incoming.filter((m) => !known.has(m.id))
    this.messages = options.replaceFirstPage ? [...added, ...updated] : [...updated, ...added]
  }

  /// "메일 더 불러오기": the next 30 older inbox messages, then sorts them into topics.
  async loadMore(): Promise<void> {
    const mail = this.services?.mail
    if (!mail || !this.nextPageToken || this.isLoadingMore) return
    this.isLoadingMore = true
    this.changed()
    try {
      const page = await mail.inboxPage({ pageToken: this.nextPageToken })
      this.merge(page.messages)
      this.nextPageToken = page.nextPageToken
      this.hasMore = !!page.nextPageToken
      this.hasPagedBack = true
    } catch (error) {
      this.errorMessage = edgeMessage(error) ?? '메일을 더 불러오지 못했어요.'
    } finally {
      this.isLoadingMore = false
      this.changed()
    }
    void this.organize()
  }

  /// A topic tab shows all of that topic's mail, not only what the inbox page holds.
  private async loadFilterMail(): Promise<void> {
    const mail = this.services?.mail
    const filter = this.filter
    if (!mail || (filter.kind !== 'topic' && filter.kind !== 'pastTopics')) return
    const ids = (filter.kind === 'topic' ? [filter.id] : this.pastTopics.map((t) => t.id)).filter((id) => !this.loadedTopicIDs.has(id))
    if (ids.length === 0) return
    this.isLoadingTopic = true
    this.changed()
    try {
      this.merge(await mail.topicMessages(ids))
      ids.forEach((id) => this.loadedTopicIDs.add(id))
    } catch (error) {
      this.errorMessage = edgeMessage(error) ?? '주제 메일을 불러오지 못했어요.'
    } finally {
      this.isLoadingTopic = false
      this.changed()
    }
  }

  /// Loads messages (with Gmail labels as categories) and drafts. On a first load the cached
  /// inbox is shown while Gmail is checked, so the list doesn't wait on Gmail.
  async load(): Promise<void> {
    const mail = this.services?.mail
    if (!mail) return
    this.isLoading = true
    this.changed()
    let synced = false
    if (this.messages.length === 0) {
      void mail
        .inbox({ cached: true })
        .then((cached) => {
          if (synced || this.messages.length || !cached.length) return
          this.messages = cached
          this.changed()
        })
        .catch(() => {})
    }
    const drafts = mail.drafts().catch(() => this.drafts)
    try {
      const page = await mail.inboxPage()
      synced = true
      // New mail goes on top; older pages and topic mail already loaded stay.
      this.merge(page.messages, { replaceFirstPage: true })
      if (!this.hasPagedBack) {
        this.nextPageToken = page.nextPageToken
        this.hasMore = !!page.nextPageToken
      }
      this.drafts = await drafts
      this.errorMessage = null
    } catch (error) {
      this.errorMessage = edgeMessage(error) ?? '메일을 불러오지 못했어요.'
    } finally {
      this.isLoading = false
      this.changed()
    }
    void this.organize()
  }

  // MARK: - Types and topics

  /// Loads topics, then has Claude sort unclassified inbox mail into types and topics.
  /// Runs after the inbox shows; failures only leave mail unsorted.
  async organize(): Promise<void> {
    const mail = this.services?.mail
    if (!mail || this.isOrganizing) return
    this.isOrganizing = true
    this.changed()
    try {
      this.topics = await mail.topics().catch(() => this.topics)
      this.changed()
      for (let round = 0; round < MAX_CLASSIFY_ROUNDS; round++) {
        if (round === 0 && this.messages.length && this.messages.every((m) => m.mailType)) break
        const result = await mail.classify()
        const labels = new Map(result.labels.map((l) => [l.messageId, l]))
        const apply = (m: MailMessage) => {
          const label = labels.get(m.id)
          return label ? { ...m, mailType: label.mailType, topicId: label.topicId } : m
        }
        this.messages = this.messages.map(apply)
        this.threadCache.forEach((messages, key) => this.threadCache.set(key, messages.map(apply)))
        this.topics = result.topics
        this.loadedTopicIDs.clear()
        this.changed()
        if (!result.remaining) break
      }
    } catch (error) {
      if (!isUnavailable(error)) this.errorMessage = edgeMessage(error) ?? '메일을 주제별로 정리하지 못했어요.'
    } finally {
      this.isOrganizing = false
      this.changed()
    }
    void this.loadFilterMail()
  }

  private isActive(topic: MailTopic, now = Date.now()): boolean {
    return !!topic.lastMessageAt && now - topic.lastMessageAt.getTime() < TOPIC_ACTIVE_DAYS * DAY
  }

  /// Topics shown as tabs: not hidden, with mail in the last TOPIC_ACTIVE_DAYS.
  get activeTopics(): MailTopic[] {
    return this.topics.filter((t) => !t.isHidden && t.messageCount > 0 && this.isActive(t))
  }

  /// Older topics, collected under "지난 주제".
  get pastTopics(): MailTopic[] {
    return this.topics.filter((t) => !t.isHidden && t.messageCount > 0 && !this.isActive(t))
  }

  topic(id: string | undefined): MailTopic | undefined {
    return id ? this.topics.find((t) => t.id === id) : undefined
  }

  /// Renames a topic (its tab follows).
  async renameTopic(id: string, name: string): Promise<void> {
    const trimmed = name.trim()
    const old = this.topic(id)
    if (!old || !trimmed || trimmed === old.name) return
    this.updateTopicLocally(id, { name: trimmed })
    try {
      await this.services?.mail.updateTopic(id, { name: trimmed })
    } catch (error) {
      this.updateTopicLocally(id, { name: old.name })
      this.set('errorMessage', edgeMessage(error) ?? '주제 이름을 바꾸지 못했어요.')
    }
  }

  /// Hides or shows a topic's tab. Its mail stays in "전체".
  async setTopicHidden(id: string, isHidden: boolean): Promise<void> {
    if (!this.topic(id)) return
    this.updateTopicLocally(id, { isHidden })
    if (isHidden && this.filter.kind === 'topic' && this.filter.id === id) this.filter = { kind: 'all' }
    this.changed()
    try {
      await this.services?.mail.updateTopic(id, { hidden: isHidden })
    } catch (error) {
      this.updateTopicLocally(id, { isHidden: !isHidden })
      this.set('errorMessage', edgeMessage(error) ?? '주제 표시 설정을 바꾸지 못했어요.')
    }
  }

  /// Deletes a topic (and the Gmail label Navi made for it). Its mail stays in "전체", without a topic.
  async deleteTopic(id: string): Promise<boolean> {
    const topic = this.topic(id)
    if (!topic) return false
    try {
      await this.services?.mail.deleteTopic(id)
    } catch (error) {
      this.set('errorMessage', edgeMessage(error) ?? '주제를 삭제하지 못했어요.')
      return false
    }
    const clear = (m: MailMessage) => (m.topicId === id ? { ...m, topicId: undefined } : m)
    this.topics = this.topics.filter((t) => t.id !== id)
    this.messages = this.messages.map(clear)
    this.threadCache.forEach((messages, key) => this.threadCache.set(key, messages.map(clear)))
    if (this.filter.kind === 'topic' && this.filter.id === id) this.filter = { kind: 'all' }
    this.changed()
    return true
  }

  /// Moves a message to another topic (undefined takes it out of its topic).
  async moveToTopic(messageID: string, topicID: string | undefined): Promise<void> {
    const message = this.message(messageID)
    if (!message || message.topicId === topicID) return
    const from = message.topicId
    const recount = (id: string | undefined, delta: number) => {
      const topic = this.topic(id)
      if (topic) this.updateTopicLocally(topic.id, { messageCount: Math.max(0, topic.messageCount + delta) })
    }
    this.updateMessage(messageID, { topicId: topicID })
    recount(from, -1)
    recount(topicID, 1)
    try {
      await this.services?.mail.setTopic(messageID, topicID)
    } catch (error) {
      this.updateMessage(messageID, { topicId: from })
      recount(topicID, -1)
      recount(from, 1)
      this.set('errorMessage', edgeMessage(error) ?? '메일을 다른 주제로 옮기지 못했어요.')
    }
  }

  private updateTopicLocally(id: string, change: Partial<MailTopic>): void {
    this.topics = this.topics.map((t) => (t.id === id ? { ...t, ...change } : t))
    this.changed()
  }

  /// 전체 · 즐겨찾기 · AI topics (newest activity first) · 지난 주제.
  get filterTabs(): MailFilter[] {
    const topics = this.activeTopics.map((t) => ({ kind: 'topic' as const, id: t.id, name: t.name }))
    return [{ kind: 'all' }, { kind: 'starred' }, ...topics, ...(this.pastTopics.length ? [{ kind: 'pastTopics' as const }] : [])]
  }

  get visibleMessages(): MailMessage[] {
    const query = this.searchText.trim().toLowerCase()
    const filter = this.filter
    return this.messages
      .filter((m) => {
        switch (filter.kind) {
          case 'starred': return m.isStarred
          case 'category': return m.category === filter.name
          case 'topic': return m.topicId === filter.id
          case 'pastTopics': return this.pastTopics.some((t) => t.id === m.topicId)
          default: return true
        }
      })
      .filter(
        (m) =>
          !query ||
          m.subject.toLowerCase().includes(query) ||
          m.sender.name.toLowerCase().includes(query) ||
          m.body.toLowerCase().includes(query)
      )
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
  }

  get visibleConversations(): { latest: MailMessage; count: number }[] {
    const seen = new Set<string>()
    return this.visibleMessages.flatMap((message) => {
      const key = conversationKey(message, this.senderAddress)
      if (seen.has(key)) return []
      seen.add(key)
      return [{ latest: message, count: this.threadMessages(message).length }]
    })
  }

  threadMessages(message: MailMessage): MailMessage[] {
    const key = conversationKey(message, this.senderAddress)
    return (this.threadCache.get(key) ?? this.messages.filter((candidate) => conversationKey(candidate, this.senderAddress) === key))
      .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())
  }

  /// The full body (and HTML) has been fetched, or fetching it failed and the inbox copy stays.
  isBodyLoaded(id: string): boolean {
    return this.loadedBodyIDs.has(id)
  }

  isLoadingThread(message: MailMessage): boolean {
    return this.loadingThreadKeys.has(conversationKey(message, this.senderAddress))
  }

  message(id: string): MailMessage | undefined {
    for (const messages of this.threadCache.values()) {
      const found = messages.find((message) => message.id === id)
      if (found) return found
    }
    return this.messages.find((m) => m.id === id)
  }

  get selectedMessageID(): string | undefined {
    const panel = this.panel
    switch (panel.kind) {
      case 'detail':
      case 'replyReview':
      case 'replyEdit':
        return panel.id
      case 'compose':
        return panel.draft.replyTo
      default:
        return undefined
    }
  }

  private updateMessage(id: string, change: Partial<MailMessage>): void {
    this.messages = this.messages.map((m) => (m.id === id ? { ...m, ...change } : m))
    this.threadCache.forEach((messages, key) => this.threadCache.set(key, messages.map((message) => message.id === id ? { ...message, ...change } : message)))
    this.changed()
  }

  // MARK: - Actions

  /// Opens a message: marks it read, then loads the full body and the cached AI summary.
  open(id: string): void {
    this.set('panel', { kind: 'detail', id })
    const mail = this.services?.mail
    const selected = this.message(id)
    if (mail && selected) {
      const key = conversationKey(selected, this.senderAddress)
      if (!this.threadCache.has(key) && !this.loadingThreadKeys.has(key)) {
        this.loadingThreadKeys.add(key)
        this.changed()
        mail.thread(id).then((messages) => {
          this.threadCache.set(key, messages.map((fresh) => {
            const previous = this.message(fresh.id)
            return previous ? { ...fresh, bodyHtml: previous.bodyHtml ?? fresh.bodyHtml, summary: previous.summary, suggestedTodo: previous.suggestedTodo, replyDraft: previous.replyDraft } : fresh
          }))
          this.changed()
        }).catch(() => { /* The inbox messages remain available if the thread endpoint is unavailable. */ })
          .finally(() => { this.loadingThreadKeys.delete(key); this.changed() })
      }
    }
    if (!mail) return
    // Marking read doesn't block the body.
    void mail.setRead(id, true).catch(() => {})
    if (!this.loadedBodyIDs.has(id)) {
      void mail.body(id).then((body) => {
        this.loadedBodyIDs.add(id)
        this.updateMessage(id, body)
      }).catch(() => {
        // The inbox copy is shown instead of waiting forever.
        this.loadedBodyIDs.add(id)
        this.changed()
      })
    }
    // Claude only runs on its own for mail that needs action; the rest wait for "AI 요약".
    if (selected && needsAutoInsight(selected)) void this.summarize(id)
  }

  /// AI summary, suggested todo and reply draft (`GET mail/messages/:id/summary`; cached on the
  /// server). Runs on its own for mail that needs a reply or action, otherwise on request.
  async summarize(id: string): Promise<void> {
    const mail = this.services?.mail
    if (!mail || this.loadingSummaryIDs.has(id) || this.loadedSummaryIDs.has(id)) return
    this.loadingSummaryIDs = new Set(this.loadingSummaryIDs).add(id)
    this.changed()
    try {
      this.updateMessage(id, await mail.insight(id))
      this.loadedSummaryIDs.add(id)
    } catch (error) {
      if (!isUnavailable(error)) this.set('errorMessage', edgeMessage(error) ?? '메일 요약을 만들지 못했어요.')
    } finally {
      const ids = new Set(this.loadingSummaryIDs)
      ids.delete(id)
      this.loadingSummaryIDs = ids
      this.changed()
    }
  }

  toggleStar(id: string): void {
    const message = this.message(id)
    if (!message) return
    const starred = !message.isStarred
    this.updateMessage(id, { isStarred: starred })
    this.services?.mail.setStarred(id, starred).catch((error) => {
      if (isUnavailable(error)) return
      this.updateMessage(id, { isStarred: !starred })
      this.set('errorMessage', '별표를 바꾸지 못했어요.')
    })
  }

  compose(): void {
    this.set('panel', { kind: 'compose', draft: newMailDraft() })
  }

  /// "할 일에 추가": saves the suggested todo (due today at 18:00) to the todo list.
  async addSuggestedTodo(id: string): Promise<void> {
    const title = this.message(id)?.suggestedTodo
    if (!title) return
    const due = new Date()
    due.setHours(18, 0, 0, 0)
    try {
      await this.todoModel.addTodo({ title, dueAt: due }, 'mail_suggestion')
      this.addedTodoMessageIDs = new Set(this.addedTodoMessageIDs).add(id)
      this.changed()
    } catch {
      this.set('errorMessage', '할 일에 추가하지 못했어요.')
    }
  }

  updateReplyDraft(id: string, text: string): void {
    this.updateMessage(id, { replyDraft: text })
  }

  /// Full reply text shown in review.
  replyBody(message: MailMessage): string {
    return message.replyDraft ?? ''
  }

  /// Saves (if needed) and sends a draft the user approved. Returns it for the "메일을
  /// 보냈습니다" dialog, or undefined after a failure (kept in `errorMessage`).
  async send(draft: MailDraft): Promise<MailDraft | undefined> {
    this.isSending = true
    this.changed()
    try {
      const mail = this.services?.mail
      if (mail) {
        const stored = await this.store(draft, mail)
        await mail.sendDraft(stored.id)
      }
      this.drafts = this.drafts.filter((d) => d.id !== draft.id)
      this.panel = { kind: 'empty' }
      this.errorMessage = null
      return draft
    } catch (error) {
      this.errorMessage = sendError(error, '메일을 보내지 못했어요.')
      return undefined
    } finally {
      this.isSending = false
      this.changed()
    }
  }

  sendReply(id: string): Promise<MailDraft | undefined> {
    const message = this.message(id)
    if (!message) return Promise.resolve(undefined)
    return this.send(
      newMailDraft({ to: message.sender.email, subject: `Re: ${message.subject}`, body: this.replyBody(message), replyTo: id })
    )
  }

  async saveDraft(draft: MailDraft): Promise<MailDraft | undefined> {
    this.isSending = true
    this.changed()
    try {
      const mail = this.services?.mail
      const saved = { ...(mail ? await this.store(draft, mail) : draft), savedAt: new Date() }
      this.drafts = [saved, ...this.drafts.filter((d) => d.id !== draft.id && d.id !== saved.id)]
      this.panel = { kind: 'empty' }
      this.errorMessage = null
      return saved
    } catch (error) {
      this.errorMessage = sendError(error, '초안을 저장하지 못했어요.')
      return undefined
    } finally {
      this.isSending = false
      this.changed()
    }
  }

  private store(draft: MailDraft, mail: MailService): Promise<MailDraft> {
    return draft.isStored ? mail.updateDraft(draft) : mail.createDraft(draft)
  }

  // MARK: - Formatting

  /// "2026년 9월 16일 (4일 전)"
  static longDate(date: Date, now = new Date()): string {
    const days = Math.round((startOfDay(now).getTime() - startOfDay(date).getTime()) / DAY)
    const relative = days === 0 ? '오늘' : days === 1 ? '어제' : `${days}일 전`
    return `${format(date, 'yyyy년 M월 d일')} (${relative})`
  }

  /// "08:18" today, "9월 16일" otherwise.
  static listTime(date: Date): string {
    return isToday(date) ? format(date, 'HH:mm') : format(date, 'M월 d일')
  }
}

function sendError(error: unknown, fallback: string): string {
  if (isServerError(error)) return error.message
  if (isUnavailable(error)) return '메일 서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'
  return fallback
}
