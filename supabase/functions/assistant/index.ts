// assistant: navi chat and prompt commands, answered by Claude in the background.
//   POST /assistant/conversations/:id/messages {content, context?{type,id}}
//        → 202 {user_message, assistant_message: null, command_id, status, approval_required}
//        The reply arrives as an `assistant_messages` insert (Realtime).
//   POST /assistant/command {text, context?} → 202 {command_id, status}
//        The result lands on `assistant_commands` (status, result_text, tool_calls; Realtime).
// Writes Claude makes: todos, event tags (Navi-only `calendar_categories`) and mail tags (mail
// topics, mirrored as Gmail labels like the app's own edits) directly; mail only
// as a Gmail draft; calendar only as a pending `calendar_commands` row. Nothing reaches Google
// Mail/Calendar before the user approves.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check, HttpError, match, requireUUID, serve } from "../_shared/http.ts";
import { idempotent } from "../_shared/idempotency.ts";
import { agent, type Message } from "../_shared/llm.ts";
import {
  attachment,
  eventLine,
  eventsBetween,
  eventTags,
  mailItem,
  mailLine,
  type MailPayload,
  mailTopics,
  snapshot,
  withTopics,
} from "../_shared/context.ts";
import { addTopic, deleteTopic, mergeTopics, moveMessages, updateTopic } from "../mail/organize.ts";
import { ACTION_TOOLS, ASSISTANT_SYSTEM, REPLY_TOOL, TITLE_INSTRUCTION } from "../_shared/prompts.ts";
import { googleFor } from "../_shared/google.ts";
import { createDraft, validDraft } from "../_shared/drafts.ts";
import { addDays, dayIn, isDay, startOfDay } from "../_shared/time.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

const MAX_CONTENT = 4000;
const HISTORY = 20;
const CONTEXT_TYPES = ["mail_message", "calendar_event", "todo"];
const MAX_FIND_DAYS = 92;
const MAX_FOUND = 150;
const MAX_TAGGED = 100;
/// Same order as the app's category picker, so an auto-picked color matches the app's.
const MAX_MAIL_DAYS = 180;
const MAX_MAIL_FOUND = 150;
const TAG_PALETTE = ["#7165FF", "#3366CC", "#2EA366", "#E5404F", "#F2994A", "#9B51E0", "#00A3BF", "#D6336C"];

interface Ref {
  type: string;
  id: string;
}

interface Reply {
  lead: string;
  items: string[];
  suggested_todos: string[];
  title?: string;
}

/// Union of the ACTION_TOOLS inputs, as Claude sent them (unvalidated).
interface ToolInput {
  title?: string;
  date?: string;
  due_at?: string;
  to?: string[] | string;
  subject?: string;
  body?: string;
  reply_to_message_id?: string;
  action?: string;
  event_id?: string;
  start_at?: string;
  end_at?: string;
  all_day?: boolean;
  location?: string;
  from?: string;
  query?: string;
  tag_id?: string;
  untagged_only?: boolean;
  event_ids?: string[];
  name?: string;
  color?: string;
  mail_tag_id?: string;
  message_ids?: string[];
  days?: number;
  description?: string;
  hidden?: boolean;
  from_mail_tag_ids?: string[];
  into_mail_tag_id?: string;
  new_name?: string;
}

interface Action {
  tool: string;
  parameters: ToolInput | Record<string, unknown>;
  result_ref: { type: string; id: string } | null;
  approval_required: boolean;
}

serve("assistant", async ({ req, route, user, admin, body }) => {
  let params: Record<string, string> | null;

  if (req.method === "POST" && (params = match(route, "conversations/:id/messages"))) {
    const conversationId = requireUUID(params.id, "대화");
    const input = await body<{ content?: string; context?: Partial<Ref> | null }>();
    return idempotent(admin, req, user.id, "assistant.message.create", { conversationId, input }, async () => {
      const content = validContent(input.content);
      const conversation = check(
        await admin.from("assistant_conversations").select("id, title")
          .eq("user_id", user.id).eq("id", conversationId).maybeSingle(),
      ) as { id: string; title: string | null } | null;
      if (!conversation) throw new HttpError(404, "CONVERSATION_NOT_FOUND", "대화를 찾을 수 없어요.");
      const ref = await ownedRef(admin, user.id, input.context);

      const command = check(
        await admin.from("assistant_commands").insert({
          user_id: user.id, raw_input: content, status: "running", conversation_id: conversationId,
        }).select("id").single(),
      ) as { id: string };
      const message = check(
        await admin.from("assistant_messages").insert({
          conversation_id: conversationId, user_id: user.id, role: "user", content, context: ref, command_id: command.id,
        }).select("id, conversation_id, role, content, context, created_at").single(),
      ) as { created_at: string };
      check(
        await admin.from("assistant_conversations").update({ last_message_at: message.created_at })
          .eq("user_id", user.id).eq("id", conversationId),
      );

      background(respond(admin, user.id, command.id, content, ref, conversation));
      return {
        status: 202,
        body: { user_message: message, assistant_message: null, command_id: command.id, status: "running", approval_required: false },
      };
    });
  }

  if (req.method === "POST" && match(route, "command")) {
    const input = await body<{ text?: string; context?: Partial<Ref> | null }>();
    return idempotent(admin, req, user.id, "assistant.command.create", input, async () => {
      const text = validContent(input.text);
      const ref = await ownedRef(admin, user.id, input.context);
      const command = check(
        await admin.from("assistant_commands").insert({ user_id: user.id, raw_input: text, status: "running" })
          .select("id").single(),
      ) as { id: string };
      background(respond(admin, user.id, command.id, text, ref, null));
      return { status: 202, body: { command_id: command.id, status: "running" } };
    });
  }

  return null;
});

/// Keeps the worker alive after the 202 so Claude can finish.
function background(task: Promise<unknown>) {
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(task);
}

function validContent(value: string | undefined): string {
  const content = value?.trim() ?? "";
  if (!content) throw new HttpError(422, "INVALID_CONTENT", "메시지를 입력해 주세요.");
  if (content.length > MAX_CONTENT) throw new HttpError(422, "INVALID_CONTENT", "메시지가 너무 길어요.");
  return content;
}

/// Only the three attachable types, and only rows the caller owns.
async function ownedRef(admin: SupabaseClient, userId: string, ref: Partial<Ref> | null | undefined): Promise<Ref | null> {
  if (!ref) return null;
  if (!ref.type || !CONTEXT_TYPES.includes(ref.type)) {
    throw new HttpError(422, "INVALID_CONTEXT", "첨부한 항목 종류를 확인해 주세요.");
  }
  const table = { mail_message: "mail_messages_cache", calendar_event: "calendar_events_cache", todo: "todos" }[ref.type]!;
  const id = requireUUID(ref.id, "첨부한 항목");
  const row = check(await admin.from(table).select("id").eq("user_id", userId).eq("id", id).maybeSingle());
  if (!row) throw new HttpError(404, "CONTEXT_NOT_FOUND", "첨부한 항목을 찾을 수 없어요.");
  return { type: ref.type, id };
}

// MARK: Background

async function respond(
  admin: SupabaseClient,
  userId: string,
  commandId: string,
  text: string,
  ref: Ref | null,
  conversation: { id: string; title: string | null } | null,
) {
  const actions: Action[] = [];
  try {
    const context = await snapshot(admin, userId);
    const attached = ref ? await attachment(admin, userId, ref) : null;
    const first = conversation !== null && conversation.title === null;
    const system = [
      ASSISTANT_SYSTEM,
      first ? TITLE_INSTRUCTION : null,
      `# 컨텍스트\n${context.text}${attached ? `\n\n${attached}` : ""}`,
    ].filter(Boolean).join("\n\n");

    const messages = conversation ? await history(admin, userId, conversation.id) : [{ role: "user" as const, content: text }];
    const reply = await agent<Reply>({
      system,
      messages,
      tools: ACTION_TOOLS,
      finish: REPLY_TOOL,
      run: (name, input) => act(admin, userId, context.tz, text, name, input as ToolInput, actions),
      // find → (create_tag) → set_event_tag → reply, with room for a second batch.
      maxTurns: 8,
    });

    const content = [reply.lead.trim(), ...(reply.items ?? []).map((item, i) => `${i + 1}. ${item.trim()}`)]
      .filter(Boolean).join("\n") || "답변을 만들지 못했어요.";
    const approval = actions.some((action) => action.approval_required);
    if (conversation) {
      await finishConversation(admin, userId, conversation, commandId, content, {
        suggested_todos: reply.suggested_todos ?? [],
        sources: context.sources,
      }, first ? reply.title?.trim() || fallbackTitle(text) : null);
    }
    check(
      await admin.from("assistant_commands").update({
        status: approval ? "awaiting_approval" : "completed",
        result_text: content,
        tool_calls: actions,
      }).eq("user_id", userId).eq("id", commandId),
    );
  } catch (error) {
    console.error("assistant:", error);
    const code = error instanceof HttpError ? error.code : "INTERNAL";
    await admin.from("assistant_commands").update({ status: "failed", error_code: code, tool_calls: actions })
      .eq("user_id", userId).eq("id", commandId);
    if (conversation) {
      // A reply row still arrives so the chat stops waiting.
      const message = error instanceof HttpError && error.status === 503
        ? error.message
        : "죄송해요, 지금은 답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.";
      await finishConversation(admin, userId, conversation, commandId, message, null,
        conversation.title === null ? fallbackTitle(text) : null).catch((e) => console.error("assistant:", e));
    }
  }
}

/// Last messages of the conversation (ending with the new user message) as Claude turns.
async function history(admin: SupabaseClient, userId: string, conversationId: string): Promise<Message[]> {
  const rows = (check(
    await admin.from("assistant_messages").select("role, content")
      .eq("user_id", userId).eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(HISTORY),
  ) ?? []) as { role: "user" | "assistant"; content: string }[];
  const turns: Message[] = [];
  for (const row of rows.reverse()) {
    const previous = turns.at(-1);
    // Claude needs alternating turns starting with the user.
    if (previous?.role === row.role) previous.content += `\n\n${row.content}`;
    else if (turns.length > 0 || row.role === "user") turns.push({ role: row.role, content: row.content });
  }
  return turns;
}

async function finishConversation(
  admin: SupabaseClient,
  userId: string,
  conversation: { id: string },
  commandId: string,
  content: string,
  context: Record<string, unknown> | null,
  title: string | null,
) {
  const message = check(
    await admin.from("assistant_messages").insert({
      conversation_id: conversation.id, user_id: userId, role: "assistant", content, context, command_id: commandId,
    }).select("created_at").single(),
  ) as { created_at: string };
  check(
    await admin.from("assistant_conversations")
      .update({ last_message_at: message.created_at, ...(title ? { title: title.slice(0, 60) } : {}) })
      .eq("user_id", userId).eq("id", conversation.id),
  );
}

function fallbackTitle(text: string): string {
  const line = text.split("\n")[0].trim();
  return line.length > 20 ? `${line.slice(0, 20)}…` : line;
}

// MARK: Tools

async function act(
  admin: SupabaseClient,
  userId: string,
  tz: string,
  command: string,
  name: string,
  input: ToolInput,
  actions: Action[],
): Promise<unknown> {
  if (name === "create_todo") {
    const title = String(input.title ?? "").trim().slice(0, 100);
    if (!title) throw new HttpError(422, "INVALID_TITLE", "할 일 제목이 비어 있어요.");
    const date = isDay(input.date ?? null) ? input.date : dayIn(tz, input.due_at ? new Date(input.due_at) : new Date());
    const dueAt = input.due_at && !Number.isNaN(Date.parse(input.due_at)) ? new Date(input.due_at).toISOString() : null;
    const row = check(
      await admin.from("todos").insert({ user_id: userId, title, date, due_at: dueAt, source: "manual", order_index: Date.now() })
        .select("id").single(),
    ) as { id: string };
    actions.push({ tool: name, parameters: input, result_ref: { type: "todo", id: row.id }, approval_required: false });
    return { todo_id: row.id, saved: true };
  }

  if (name === "create_mail_draft") {
    const draft = validDraft({
      to: Array.isArray(input.to) ? input.to : [],
      subject: input.subject,
      body: input.body,
      reply_to_message_id: input.reply_to_message_id ?? null,
    });
    if (draft.to.length === 0) throw new HttpError(422, "INVALID_RECIPIENT", "받는 사람이 필요해요.");
    const google = await googleFor(admin, userId);
    const row = await createDraft(google, admin, userId, draft, command);
    actions.push({ tool: name, parameters: input, result_ref: { type: "mail_draft", id: row.id }, approval_required: true });
    return { draft_id: row.id, sent: false, note: "임시 보관함에 저장됨. 사용자가 확인 후 직접 보냄" };
  }

  if (name === "propose_calendar_event") {
    const start = new Date(input.start_at ?? "");
    const end = new Date(input.end_at ?? "");
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      throw new HttpError(422, "INVALID_RANGE", "일정 시작·종료 시간을 확인해 주세요.");
    }
    const action = input.action === "update" ? "update" : "create";
    if (action === "update") {
      const eventId = requireUUID(input.event_id, "일정");
      const owned = check(
        await admin.from("calendar_events_cache").select("id").eq("user_id", userId).eq("id", eventId).maybeSingle(),
      );
      if (!owned) throw new HttpError(404, "EVENT_NOT_FOUND", "일정을 찾을 수 없어요.");
    }
    const parsed = {
      action,
      event_id: action === "update" ? input.event_id : null,
      title: String(input.title ?? "").trim(),
      start_at: start.toISOString(),
      end_at: end.toISOString(),
      all_day: input.all_day === true,
      location: input.location?.trim() || null,
    };
    const row = check(
      await admin.from("calendar_commands").insert({
        user_id: userId, original_command: command, source: "natural_language", parsed_action: parsed, status: "pending",
      }).select("id").single(),
    ) as { id: string };
    await admin.from("assistant_alerts").insert({
      user_id: userId,
      source: "calendar_approval",
      title: action === "create" ? "일정 추가 승인 필요" : "일정 변경 승인 필요",
      body: parsed.title,
      target_type: "calendar_command",
      target_id: row.id,
      dedupe_key: `calendar_command:${row.id}`,
    });
    actions.push({ tool: name, parameters: parsed, result_ref: { type: "calendar_command", id: row.id }, approval_required: true });
    return { calendar_command_id: row.id, status: "pending_approval" };
  }

  if (name === "find_events") {
    // `to` is a date here, not create_mail_draft's recipient list.
    const from = input.from ?? null, to = typeof input.to === "string" ? input.to : null;
    if (!isDay(from) || !isDay(to)) {
      throw new HttpError(422, "INVALID_DATE", "from·to는 YYYY-MM-DD 형식이어야 해요.");
    }
    const start = startOfDay(from, tz);
    const end = startOfDay(addDays(to, 1), tz);
    if (end <= start) throw new HttpError(422, "INVALID_RANGE", "to는 from 이후여야 해요.");
    if (end.getTime() - start.getTime() > MAX_FIND_DAYS * 86_400_000) {
      throw new HttpError(422, "INVALID_RANGE", `한 번에 ${MAX_FIND_DAYS}일까지만 찾을 수 있어요. 기간을 나눠 주세요.`);
    }
    const tagId = input.tag_id ? requireUUID(input.tag_id, "태그") : null;
    const query = input.query?.trim().toLowerCase() || null;
    const [events, tags] = await Promise.all([eventsBetween(admin, userId, start, end, 1000), eventTags(admin, userId)]);
    const matches = events.filter((e) =>
      (!query || `${e.title} ${e.location ?? ""}`.toLowerCase().includes(query)) &&
      (!tagId || e.category_id === tagId) &&
      (!input.untagged_only || !e.category_id)
    );
    const time = (iso: string) =>
      new Intl.DateTimeFormat("ko-KR", {
        timeZone: tz, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).format(new Date(iso));
    const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));
    return {
      count: matches.length,
      truncated: matches.length > MAX_FOUND,
      events: matches.slice(0, MAX_FOUND).map((e) => eventLine(e, time, tagNames)).join("\n") || "없음",
      note: "앱에서 아직 열어 보지 않은 날짜의 일정은 빠져 있을 수 있음",
    };
  }

  if (name === "set_event_tag") {
    const ids = [...new Set((Array.isArray(input.event_ids) ? input.event_ids : []).map((id) => requireUUID(id, "일정")))];
    if (ids.length === 0) throw new HttpError(422, "INVALID_EVENT", "태그를 바꿀 일정이 필요해요.");
    if (ids.length > MAX_TAGGED) throw new HttpError(422, "INVALID_EVENT", `한 번에 ${MAX_TAGGED}개까지만 바꿀 수 있어요.`);
    const tag = input.tag_id ? await ownedTag(admin, userId, input.tag_id) : null;
    const rows = check(
      await admin.from("calendar_events_cache").update({ category_id: tag?.id ?? null })
        .eq("user_id", userId).in("id", ids).select("id"),
    ) as { id: string }[];
    const updated = new Set(rows.map((row) => row.id));
    const missing = ids.filter((id) => !updated.has(id));
    actions.push({
      tool: name,
      parameters: { event_ids: [...updated], tag_id: tag?.id ?? null },
      result_ref: tag ? { type: "calendar_category", id: tag.id } : null,
      approval_required: false,
    });
    return { updated: updated.size, tag: tag?.name ?? null, not_found: missing.length ? missing : undefined };
  }

  if (name === "create_tag") {
    const tagName = validTagName(input.name);
    const existing = check(
      await admin.from("calendar_categories").select("id, name, color").eq("user_id", userId).eq("name", tagName).maybeSingle(),
    ) as { id: string; name: string; color: string } | null;
    if (existing) return { tag_id: existing.id, name: existing.name, already_existed: true };
    let color = input.color ? validColor(input.color) : null;
    if (!color) {
      const used = new Set((await eventTags(admin, userId)).map((tag) => tag.color.toUpperCase()));
      color = TAG_PALETTE.find((c) => !used.has(c)) ?? TAG_PALETTE[used.size % TAG_PALETTE.length];
    }
    const row = check(
      await admin.from("calendar_categories").insert({ user_id: userId, name: tagName, color }).select("id").single(),
    ) as { id: string };
    actions.push({ tool: name, parameters: { name: tagName, color }, result_ref: { type: "calendar_category", id: row.id }, approval_required: false });
    return { tag_id: row.id, name: tagName, color };
  }

  if (name === "update_tag") {
    const tag = await ownedTag(admin, userId, input.tag_id);
    const change: { name?: string; color?: string } = {};
    if (input.name !== undefined) change.name = validTagName(input.name);
    if (input.color !== undefined) change.color = validColor(input.color);
    if (!change.name && !change.color) throw new HttpError(422, "INVALID_TAG", "바꿀 이름이나 색이 필요해요.");
    if (change.name && change.name !== tag.name) {
      const clash = check(
        await admin.from("calendar_categories").select("id").eq("user_id", userId).eq("name", change.name).maybeSingle(),
      );
      if (clash) throw new HttpError(409, "TAG_EXISTS", `"${change.name}" 태그가 이미 있어요.`);
    }
    check(await admin.from("calendar_categories").update(change).eq("user_id", userId).eq("id", tag.id));
    actions.push({ tool: name, parameters: { tag_id: tag.id, ...change }, result_ref: { type: "calendar_category", id: tag.id }, approval_required: false });
    return { tag_id: tag.id, before: tag.name, ...change };
  }

  if (name === "delete_tag") {
    const tag = await ownedTag(admin, userId, input.tag_id);
    const { count } = await admin.from("calendar_events_cache").select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("category_id", tag.id);
    // The FK's `on delete set null (category_id)` untags its events.
    check(await admin.from("calendar_categories").delete().eq("user_id", userId).eq("id", tag.id));
    actions.push({ tool: name, parameters: { tag_id: tag.id, name: tag.name }, result_ref: null, approval_required: false });
    return { deleted: tag.name, untagged_events: count ?? 0 };
  }

  if (name === "find_mail") {
    const days = Math.min(Math.max(Math.round(Number(input.days) || 30), 1), MAX_MAIL_DAYS);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const tagId = input.mail_tag_id ? requireUUID(input.mail_tag_id, "메일 태그") : null;
    const query = input.query?.trim().toLowerCase() || null;
    let ids: string[] | null = null;
    if (tagId) {
      ids = ((check(
        await admin.from("mail_message_labels").select("message_id").eq("user_id", userId).eq("topic_id", tagId).limit(1000),
      ) ?? []) as { message_id: string }[]).map((row) => row.message_id);
      if (ids.length === 0) return { count: 0, mails: "없음" };
    }
    let rows: { id: string; payload: MailPayload }[] = [];
    for (const chunk of ids ? chunks(ids, 100) : [null]) {
      let q = admin.from("mail_messages_cache").select("id, payload").eq("user_id", userId)
        .order("payload->>received_at", { ascending: false }).limit(1000);
      // A tag's mail is listed whatever its age; otherwise only the last `days`.
      q = chunk ? q.in("id", chunk) : q.gte("payload->>received_at", since);
      rows = rows.concat((check(await q) ?? []) as { id: string; payload: MailPayload }[]);
    }
    let mails = rows.map(mailItem).filter((m) =>
      !query || `${m.from} ${m.subject} ${m.snippet}`.toLowerCase().includes(query)
    );
    mails = await withTopics(admin, userId, mails);
    if (input.untagged_only) mails = mails.filter((m) => !m.topic_id);
    mails.sort((a, b) => b.received_at.localeCompare(a.received_at));
    const topicNames = new Map((await mailTopics(admin, userId)).map((topic) => [topic.id, topic.name]));
    return {
      count: mails.length,
      truncated: mails.length > MAX_MAIL_FOUND,
      mails: mails.slice(0, MAX_MAIL_FOUND).map((m) => mailLine(m, koTime(tz), topicNames, false)).join("\n") || "없음",
    };
  }

  if (name === "set_mail_tag") {
    const ids = [...new Set((Array.isArray(input.message_ids) ? input.message_ids : []).map((id) => requireUUID(id, "메일")))];
    if (ids.length === 0) throw new HttpError(422, "INVALID_MAIL", "옮길 메일이 필요해요.");
    if (ids.length > 200) throw new HttpError(422, "INVALID_MAIL", "한 번에 200통까지만 옮길 수 있어요.");
    const tagId = input.mail_tag_id ? requireUUID(input.mail_tag_id, "메일 태그") : null;
    const moved = await moveMessages(admin, userId, ids, tagId);
    const skipped = ids.filter((id) => !moved.includes(id));
    actions.push({
      tool: name,
      parameters: { message_ids: moved, mail_tag_id: tagId },
      result_ref: tagId ? { type: "mail_topic", id: tagId } : null,
      approval_required: false,
    });
    return { moved: moved.length, not_classified_yet: skipped.length ? skipped : undefined };
  }

  if (name === "create_mail_tag") {
    const topic = await addTopic(admin, userId, String(input.name ?? ""), input.description?.trim() || null);
    actions.push({ tool: name, parameters: { name: topic.name }, result_ref: { type: "mail_topic", id: topic.id }, approval_required: false });
    return { mail_tag_id: topic.id, name: topic.name };
  }

  if (name === "update_mail_tag") {
    const id = requireUUID(input.mail_tag_id, "메일 태그");
    if (input.name === undefined && input.hidden === undefined) {
      throw new HttpError(422, "INVALID_TOPIC", "바꿀 이름이나 숨김 여부가 필요해요.");
    }
    await updateTopic(admin, userId, id, { name: input.name, hidden: input.hidden });
    actions.push({ tool: name, parameters: { mail_tag_id: id, name: input.name, hidden: input.hidden }, result_ref: { type: "mail_topic", id }, approval_required: false });
    return { mail_tag_id: id, name: input.name, hidden: input.hidden };
  }

  if (name === "merge_mail_tags") {
    const into = requireUUID(input.into_mail_tag_id, "메일 태그");
    const from = [...new Set((Array.isArray(input.from_mail_tag_ids) ? input.from_mail_tag_ids : []).map((id) => requireUUID(id, "메일 태그")))];
    const before = new Map((await mailTopics(admin, userId)).map((topic) => [topic.id, topic.name]));
    const moved = await mergeTopics(admin, userId, from, into);
    if (input.new_name?.trim()) await updateTopic(admin, userId, into, { name: input.new_name });
    const merged = from.filter((id) => id !== into).map((id) => before.get(id) ?? id);
    actions.push({ tool: name, parameters: { from_mail_tag_ids: from, into_mail_tag_id: into, new_name: input.new_name }, result_ref: { type: "mail_topic", id: into }, approval_required: false });
    return { merged_and_deleted: merged, into: input.new_name?.trim() || before.get(into), moved_mails: moved };
  }

  if (name === "delete_mail_tag") {
    const id = requireUUID(input.mail_tag_id, "메일 태그");
    const topic = (await mailTopics(admin, userId)).find((t) => t.id === id);
    await deleteTopic(admin, userId, id);
    actions.push({ tool: name, parameters: { mail_tag_id: id, name: topic?.name }, result_ref: null, approval_required: false });
    return { deleted: topic?.name ?? id, mails_untagged: topic?.message_count ?? 0 };
  }

  throw new HttpError(422, "UNKNOWN_TOOL", "지원하지 않는 작업이에요.");
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}

function koTime(tz: string) {
  const format = new Intl.DateTimeFormat("ko-KR", {
    timeZone: tz, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return (iso: string) => format.format(new Date(iso));
}

async function ownedTag(admin: SupabaseClient, userId: string, id: string | undefined) {
  const row = check(
    await admin.from("calendar_categories").select("id, name, color")
      .eq("user_id", userId).eq("id", requireUUID(id, "태그")).maybeSingle(),
  ) as { id: string; name: string; color: string } | null;
  if (!row) throw new HttpError(404, "TAG_NOT_FOUND", "태그를 찾을 수 없어요.");
  return row;
}

function validTagName(value: string | undefined): string {
  const name = String(value ?? "").trim();
  if (!name || name.length > 30) throw new HttpError(422, "INVALID_TAG", "태그 이름은 1~30자여야 해요.");
  return name;
}

function validColor(value: string): string {
  const color = value.trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(color)) throw new HttpError(422, "INVALID_COLOR", "색은 #RRGGBB 형식이어야 해요.");
  return color;
}
