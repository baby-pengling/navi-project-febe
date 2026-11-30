// What the LLM gets to know about the user: profile, todos, calendar/mail caches. Read from
// the caches the mail/calendar functions keep fresh, so a prompt never waits on Google.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check } from "./http.ts";
import { addDays, dayIn, startOfDay, userTimezone } from "./time.ts";

export interface Snapshot {
  tz: string;
  today: string;
  /// Prompt text: one "## section" per source.
  text: string;
  /// "오늘 일정 3개 · 중요 메일 1개 · 미완료 할 일 3개" (the chat's "참고한 정보").
  sources: string;
}

export async function snapshot(
  admin: SupabaseClient,
  userId: string,
  { days = 1, mail = true, todos = true, from }: { days?: number; mail?: boolean; todos?: boolean; from?: string } = {},
): Promise<Snapshot> {
  const tz = await userTimezone(admin, userId);
  const today = dayIn(tz);
  const first = from ?? today;
  const start = startOfDay(first, tz);
  const end = startOfDay(addDays(first, days), tz);

  const [profile, events, tags, mailTags, openTodos, mails] = await Promise.all([
    memory(admin, userId),
    eventsBetween(admin, userId, start, end),
    eventTags(admin, userId),
    mail ? mailTopics(admin, userId) : Promise.resolve([]),
    todos ? activeTodos(admin, userId) : Promise.resolve([]),
    mail ? recentMail(admin, userId, tz) : Promise.resolve([]),
  ]);

  const time = (iso: string) =>
    new Intl.DateTimeFormat("ko-KR", {
      timeZone: tz, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(iso));

  const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));
  const sections = [
    `## 사용자\n- 지금: ${time(new Date().toISOString())} (${tz})\n- 역할: ${profile.role ?? "미입력"}\n- 관심사: ${profile.interests.join(", ") || "미입력"}`,
    `## 일정 (${first}부터 ${days}일)\n` + (events.length
      ? events.map((e) => eventLine(e, time, tagNames)).join("\n")
      : "- 없음"),
    "## 일정 태그\n" + (tags.length
      ? tags.map((tag) => `- [tag:${tag.id}] ${tag.name} (${tag.color})`).join("\n")
      : "- 없음"),
  ];
  if (todos) {
    sections.push("## 미완료 할 일\n" + (openTodos.length
      ? openTodos.map((t) => `- [todo:${t.id}] ${t.title} (날짜 ${t.date}${t.due_at ? `, 마감 ${time(t.due_at)}` : ""})`).join("\n")
      : "- 없음"));
  }
  if (mail) {
    const topicNames = new Map(mailTags.map((tag) => [tag.id, tag.name]));
    sections.push("## 최근 받은 메일 (3일, 중요·안읽음)\n" + (mails.length
      ? mails.map((m) => mailLine(m, time, topicNames)).join("\n")
      : "- 없음"));
    sections.push("## 메일 태그 (앱의 메일 주제 탭, Gmail 라벨과 같음)\n" + (mailTags.length
      ? mailTags.map((tag) => `- [mail_tag:${tag.id}] ${tag.name} (메일 ${tag.message_count}통${tag.is_hidden ? ", 숨김" : ""})`).join("\n")
      : "- 없음"));
  }

  const label = days === 1 && first === today ? "오늘 일정" : "일정";
  const sources = [
    `${label} ${events.length}개`,
    mail ? `중요 메일 ${mails.length}개` : null,
    todos ? `미완료 할 일 ${openTodos.length}개` : null,
  ].filter(Boolean).join(" · ");

  return { tz, today, text: sections.join("\n\n"), sources };
}

async function memory(admin: SupabaseClient, userId: string) {
  const rows = check(
    await admin.from("user_memory").select("key, value").eq("user_id", userId),
  ) as { key: string; value: string }[] | null;
  return {
    role: rows?.find((row) => row.key === "role")?.value ?? null,
    interests: (rows ?? []).filter((row) => row.key === "interest_tag").map((row) => row.value),
  };
}

/// The fields of `mail_messages_cache.payload` prompts use.
export interface MailPayload {
  from?: { name: string | null; email: string };
  subject?: string | null;
  snippet?: string | null;
  body_text?: string | null;
  received_at: string;
}

export interface EventLine {
  id: string;
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  location: string | null;
  category_id: string | null;
}

export interface EventTag {
  id: string;
  name: string;
  color: string;
}

/// "- [event:…] 11. 30. (월) 17:30~… 제목 @장소 #태그" (`#태그` only when tagged).
export function eventLine(e: EventLine, time: (iso: string) => string, tagNames: Map<string, string>): string {
  const tag = e.category_id ? tagNames.get(e.category_id) : undefined;
  return `- [event:${e.id}] ${e.all_day ? `종일 ${time(e.start_at).split(" ").slice(0, 3).join(" ")}` : `${time(e.start_at)}~${time(e.end_at)}`} ${e.title}` +
    `${e.location ? ` @${e.location}` : ""}${tag ? ` #${tag}` : ""}`;
}

/// The user's calendar categories ("일정 태그" in the app), oldest first.
export async function eventTags(admin: SupabaseClient, userId: string): Promise<EventTag[]> {
  return (check(
    await admin.from("calendar_categories").select("id, name, color").eq("user_id", userId).order("created_at"),
  ) ?? []) as EventTag[];
}

export async function eventsBetween(
  admin: SupabaseClient,
  userId: string,
  start: Date,
  end: Date,
  limit = 100,
): Promise<EventLine[]> {
  const rows = check(
    await admin.from("calendar_events_cache").select("id, payload, category_id")
      .eq("user_id", userId)
      .lt("payload->>start_at", end.toISOString())
      .gt("payload->>end_at", start.toISOString())
      .order("payload->>start_at")
      .limit(limit),
  ) as { id: string; payload: Omit<EventLine, "id" | "category_id">; category_id: string | null }[] | null;
  return (rows ?? [])
    .map((row) => ({ id: row.id, ...row.payload, category_id: row.category_id }))
    .sort((a, b) => a.start_at.localeCompare(b.start_at));
}

export async function activeTodos(admin: SupabaseClient, userId: string) {
  return (check(
    await admin.from("todos").select("id, title, date, due_at, category_id")
      .eq("user_id", userId).eq("status", "active").is("parent_id", null)
      .order("date").limit(40),
  ) ?? []) as { id: string; title: string; date: string; due_at: string | null; category_id: string | null }[];
}

async function recentMail(admin: SupabaseClient, userId: string, tz: string) {
  const since = startOfDay(addDays(dayIn(tz), -2), tz).toISOString();
  const rows = check(
    await admin.from("mail_messages_cache").select("id, label_ids, payload")
      .eq("user_id", userId).gte("payload->>received_at", since)
      .order("payload->>received_at", { ascending: false }).limit(40),
  ) as { id: string; label_ids: string[]; payload: MailPayload }[] | null;
  const picked = (rows ?? [])
    .filter((row) => row.label_ids.includes("IMPORTANT") || row.label_ids.includes("UNREAD"))
    .slice(0, 10);
  return await withTopics(admin, userId, picked.map(mailItem));
}

export interface MailItem {
  id: string;
  received_at: string;
  from: string;
  subject: string;
  snippet: string;
  topic_id: string | null;
}

export function mailItem(row: { id: string; payload: MailPayload }): MailItem {
  return {
    id: row.id,
    received_at: row.payload.received_at,
    from: row.payload.from?.name || row.payload.from?.email || "",
    subject: row.payload.subject ?? "(제목 없음)",
    snippet: (row.payload.snippet ?? "").slice(0, 160),
    topic_id: null,
  };
}

/// Fills `topic_id` from `mail_message_labels` (null when unclassified or in no topic).
export async function withTopics(admin: SupabaseClient, userId: string, items: MailItem[]): Promise<MailItem[]> {
  const topics = new Map<string, string | null>();
  for (let start = 0; start < items.length; start += 100) {
    const rows = (check(
      await admin.from("mail_message_labels").select("message_id, topic_id")
        .eq("user_id", userId).in("message_id", items.slice(start, start + 100).map((item) => item.id)),
    ) ?? []) as { message_id: string; topic_id: string | null }[];
    for (const row of rows) topics.set(row.message_id, row.topic_id);
  }
  return items.map((item) => ({ ...item, topic_id: topics.get(item.id) ?? null }));
}

/// "- [mail:…] 11. 30. (월) 09:12 보낸 사람 — 제목: 미리보기 #태그".
export function mailLine(m: MailItem, time: (iso: string) => string, topicNames: Map<string, string>, snippet = true): string {
  const tag = m.topic_id ? topicNames.get(m.topic_id) : undefined;
  return `- [mail:${m.id}] ${time(m.received_at)} ${m.from} — ${m.subject}${snippet && m.snippet ? `: ${m.snippet}` : ""}${tag ? ` #${tag}` : ""}`;
}

export interface MailTopic {
  id: string;
  name: string;
  is_hidden: boolean;
  message_count: number;
}

/// The user's mail topics ("메일 태그" to the user), most recently active first, with counts.
export async function mailTopics(admin: SupabaseClient, userId: string): Promise<MailTopic[]> {
  const [topics, labeled] = await Promise.all([
    admin.from("mail_topics").select("id, name, is_hidden")
      .eq("user_id", userId).order("last_message_at", { ascending: false, nullsFirst: false }).limit(60),
    admin.from("mail_message_labels").select("topic_id").eq("user_id", userId).not("topic_id", "is", null).limit(5000),
  ]);
  const counts = new Map<string, number>();
  for (const row of (check(labeled) ?? []) as { topic_id: string }[]) counts.set(row.topic_id, (counts.get(row.topic_id) ?? 0) + 1);
  return ((check(topics) ?? []) as Omit<MailTopic, "message_count">[])
    .map((topic) => ({ ...topic, message_count: counts.get(topic.id) ?? 0 }));
}

/// Owner-checked `{type, id}` a chat message or command points at, as prompt text.
export async function attachment(
  admin: SupabaseClient,
  userId: string,
  ref: { type: string; id: string },
): Promise<string | null> {
  if (ref.type === "mail_message") {
    const row = check(
      await admin.from("mail_messages_cache").select("payload").eq("user_id", userId).eq("id", ref.id).maybeSingle(),
    ) as { payload: MailPayload } | null;
    if (!row) return null;
    const mail = row.payload;
    return `## 사용자가 보고 있는 메일 [mail:${ref.id}]\n보낸 사람: ${mail.from?.name ?? ""} <${mail.from?.email ?? ""}>\n` +
      `제목: ${mail.subject ?? "(제목 없음)"}\n받은 시각: ${mail.received_at}\n\n${(mail.body_text ?? mail.snippet ?? "").slice(0, 6000)}`;
  }
  if (ref.type === "calendar_event") {
    const row = check(
      await admin.from("calendar_events_cache").select("payload").eq("user_id", userId).eq("id", ref.id).maybeSingle(),
    ) as { payload: Omit<EventLine, "id" | "category_id"> } | null;
    if (!row) return null;
    const e = row.payload;
    return `## 사용자가 보고 있는 일정 [event:${ref.id}]\n${e.title} (${e.all_day ? "종일" : `${e.start_at} ~ ${e.end_at}`})${e.location ? ` @${e.location}` : ""}`;
  }
  if (ref.type === "todo") {
    const row = check(
      await admin.from("todos").select("title, date, due_at, status").eq("user_id", userId).eq("id", ref.id).maybeSingle(),
    ) as { title: string; date: string; due_at: string | null; status: string } | null;
    if (!row) return null;
    return `## 사용자가 보고 있는 할 일 [todo:${ref.id}]\n${row.title} (날짜 ${row.date}, 마감 ${row.due_at ?? "없음"}, ${row.status === "done" ? "완료" : "미완료"})`;
  }
  return null;
}
