// AI mail organization: a fixed type per message and topics ("카이리 지원") that Claude creates
// from the mailbox. Only new inbox mail is classified, in batches, once; the user can rename or
// hide a topic and move a message to another topic.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check, HttpError, requireUUID } from "../_shared/http.ts";
import { structured } from "../_shared/llm.ts";
import { CLASSIFY_TOOL, MAIL_CLASSIFY_SYSTEM, MAIL_TYPES, type MailType } from "../_shared/prompts.ts";
import { userTimezone } from "../_shared/time.ts";
import { deleteTopicLabel, syncMessageLabels, syncTopicLabel, TOPIC_COLUMNS, type TopicRow as LabelTopic } from "./gmail_labels.ts";

/// Messages per Claude call, and per `POST /mail/classify` (the app calls again while
/// `remaining` is true).
const BATCH = 30;
const MAX_PER_REQUEST = 60;
/// Recent cache rows looked at for unclassified inbox mail and thread hints.
const CANDIDATES = 200;
/// Existing topics shown to Claude so new mail joins them instead of making look-alikes.
const TOPIC_CONTEXT = 40;

export interface Label {
  mail_type: MailType;
  topic_id: string | null;
}

interface TopicRow {
  id: string;
  name: string;
  description: string | null;
  is_hidden: boolean;
  last_message_at: string | null;
}

interface Candidate {
  id: string;
  label_ids: string[];
  thread_id: string | null;
  from: { name: string | null; email: string } | null;
  subject: string | null;
  snippet: string | null;
  received_at: string | null;
}

interface Classification {
  new_topics?: { key: string; name: string; description?: string }[];
  messages?: { index: number; type: string; topic?: string | null }[];
}

// MARK: Reading

/// Type and topic for the given cache rows (missing = not classified yet).
export async function labelsFor(admin: SupabaseClient, userId: string, ids: string[]): Promise<Map<string, Label>> {
  const labels = new Map<string, Label>();
  for (let start = 0; start < ids.length; start += 100) {
    const rows = check(
      await admin.from("mail_message_labels").select("message_id, mail_type, topic_id")
        .eq("user_id", userId).in("message_id", ids.slice(start, start + 100)),
    ) ?? [];
    for (const row of rows) labels.set(row.message_id, { mail_type: row.mail_type, topic_id: row.topic_id });
  }
  return labels;
}

/// Adds `mail_type` / `topic_id` (null until classified) to presented messages.
export async function withLabels<T extends { id: string }>(admin: SupabaseClient, userId: string, items: T[]) {
  const labels = await labelsFor(admin, userId, items.map((item) => item.id));
  return items.map((item) => {
    const label = labels.get(item.id);
    return { ...item, mail_type: label?.mail_type ?? null, topic_id: label?.topic_id ?? null };
  });
}

/// Every topic with its message count, newest activity first.
export async function listTopics(admin: SupabaseClient, userId: string) {
  const [topics, labeled] = await Promise.all([
    admin.from("mail_topics").select("id, name, description, is_hidden, last_message_at")
      .eq("user_id", userId).order("last_message_at", { ascending: false, nullsFirst: false }),
    admin.from("mail_message_labels").select("topic_id").eq("user_id", userId).not("topic_id", "is", null).limit(5000),
  ]);
  const counts = new Map<string, number>();
  for (const row of (check(labeled) ?? []) as { topic_id: string }[]) {
    counts.set(row.topic_id, (counts.get(row.topic_id) ?? 0) + 1);
  }
  return ((check(topics) ?? []) as TopicRow[]).map((topic) => ({
    id: topic.id,
    name: topic.name,
    is_hidden: topic.is_hidden,
    last_message_at: topic.last_message_at,
    message_count: counts.get(topic.id) ?? 0,
  }));
}

// MARK: User edits

/// `PATCH /mail/topics/:id {name?, hidden?}`.
export async function updateTopic(
  admin: SupabaseClient,
  userId: string,
  id: string,
  input: { name?: unknown; hidden?: unknown },
) {
  const change: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 40) throw new HttpError(422, "INVALID_NAME", "주제 이름은 1~40자로 입력해 주세요.");
    change.name = name;
  }
  if (input.hidden !== undefined) {
    if (typeof input.hidden !== "boolean") throw new HttpError(422, "INVALID_BODY", "hidden 값이 올바르지 않아요.");
    change.is_hidden = input.hidden;
  }
  const { data, error } = await admin.from("mail_topics").update(change)
    .eq("user_id", userId).eq("id", requireUUID(id, "주제")).select("id").maybeSingle();
  if (error?.code === "23505") throw new HttpError(409, "TOPIC_NAME_TAKEN", "같은 이름의 주제가 이미 있어요.");
  check({ data, error });
  if (!data) throw new HttpError(404, "TOPIC_NOT_FOUND", "주제를 찾을 수 없어요.");
  // The Gmail label follows the new name / visibility.
  await syncTopicLabel(admin, userId, data.id);
}

/// `DELETE /mail/topics/:id`: deletes the topic and its Gmail label (if Navi made it). Its mail
/// stays, out of any topic, and is not sorted again.
export async function deleteTopic(admin: SupabaseClient, userId: string, id: string) {
  const topic = check(
    await admin.from("mail_topics").select(TOPIC_COLUMNS).eq("user_id", userId).eq("id", requireUUID(id, "주제")).maybeSingle(),
  ) as LabelTopic | null;
  if (!topic) throw new HttpError(404, "TOPIC_NOT_FOUND", "주제를 찾을 수 없어요.");
  await deleteTopicLabel(admin, userId, topic);
  // Gmail no longer has the label on these messages, so nothing is left to sync for them.
  check(
    await admin.from("mail_message_labels").update({ gmail_synced: true }).eq("user_id", userId).eq("topic_id", topic.id),
  );
  // mail_message_labels.topic_id is set to null by the foreign key.
  check(await admin.from("mail_topics").delete().eq("user_id", userId).eq("id", topic.id));
}

/// `PATCH /mail/messages/:id/topic {topic_id}`: moves a message (null takes it out of its topic).
/// Later batches leave a message the user placed alone.
export async function setMessageTopic(admin: SupabaseClient, userId: string, messageId: string, topicId: unknown) {
  if (topicId !== null && typeof topicId !== "string") throw new HttpError(422, "INVALID_BODY", "topic_id 값이 필요해요.");
  const id = requireUUID(messageId, "메일");
  if (topicId) {
    const topic = check(
      await admin.from("mail_topics").select("id").eq("user_id", userId).eq("id", requireUUID(topicId, "주제")).maybeSingle(),
    );
    if (!topic) throw new HttpError(404, "TOPIC_NOT_FOUND", "주제를 찾을 수 없어요.");
  }
  const row = check(
    await admin.from("mail_message_labels").update({ topic_id: topicId, topic_set_by_user: true, gmail_synced: false })
      .eq("user_id", userId).eq("message_id", id).select("message_id").maybeSingle(),
  );
  if (!row) throw new HttpError(409, "MAIL_NOT_CLASSIFIED", "아직 정리되지 않은 메일이에요. 잠시 후 다시 시도해 주세요.");
  if (topicId) {
    const message = check(
      await admin.from("mail_messages_cache").select("received_at:payload->>received_at")
        .eq("user_id", userId).eq("id", id).maybeSingle(),
    ) as { received_at: string | null } | null;
    if (message?.received_at) await touchTopics(admin, userId, new Map([[topicId as string, message.received_at]]));
  }
  // Gmail gets the new topic's label and loses the old one.
  await syncMessageLabels(admin, userId, [id]);
}

/// Moves many messages at once (the assistant's bulk version of `setMessageTopic`). Returns the
/// ids actually moved; unclassified or unknown messages are skipped.
export async function moveMessages(admin: SupabaseClient, userId: string, messageIds: string[], topicId: string | null) {
  if (topicId) {
    const topic = check(await admin.from("mail_topics").select("id").eq("user_id", userId).eq("id", topicId).maybeSingle());
    if (!topic) throw new HttpError(404, "TOPIC_NOT_FOUND", "주제를 찾을 수 없어요.");
  }
  const moved: string[] = [];
  for (let start = 0; start < messageIds.length; start += 100) {
    const rows = (check(
      await admin.from("mail_message_labels").update({ topic_id: topicId, topic_set_by_user: true, gmail_synced: false })
        .eq("user_id", userId).in("message_id", messageIds.slice(start, start + 100)).select("message_id"),
    ) ?? []) as { message_id: string }[];
    moved.push(...rows.map((row) => row.message_id));
  }
  if (topicId && moved.length) {
    const latest = (check(
      await admin.from("mail_messages_cache").select("received_at:payload->>received_at")
        .eq("user_id", userId).in("id", moved.slice(0, 100))
        .order("payload->>received_at", { ascending: false }).limit(1),
    ) ?? []) as { received_at: string | null }[];
    if (latest[0]?.received_at) await touchTopics(admin, userId, new Map([[topicId, latest[0].received_at]]));
  }
  // Gmail gets the new topic's label and loses the others (300 per sync pass).
  for (let start = 0; start < moved.length; start += 300) {
    await syncMessageLabels(admin, userId, moved.slice(start, start + 300));
  }
  return moved;
}

/// Merges topics into `intoId`: their mail moves over (Gmail labels follow), then they are
/// deleted. Returns how many messages moved.
export async function mergeTopics(admin: SupabaseClient, userId: string, fromIds: string[], intoId: string) {
  const sources = fromIds.filter((id) => id !== intoId);
  if (sources.length === 0) throw new HttpError(422, "INVALID_TOPIC", "합칠 다른 주제가 필요해요.");
  const found = (check(
    await admin.from("mail_topics").select("id").eq("user_id", userId).in("id", [...sources, intoId]),
  ) ?? []) as { id: string }[];
  if (found.length !== sources.length + 1) throw new HttpError(404, "TOPIC_NOT_FOUND", "주제를 찾을 수 없어요.");
  const messages = (check(
    await admin.from("mail_message_labels").select("message_id").eq("user_id", userId).in("topic_id", sources).limit(5000),
  ) ?? []) as { message_id: string }[];
  // Move first, so the sync still knows the old topics' labels and takes them off.
  const moved = await moveMessages(admin, userId, messages.map((row) => row.message_id), intoId);
  for (const id of sources) await deleteTopic(admin, userId, id);
  return moved.length;
}

/// A topic the user asked for by name (an existing one with that name is reused).
export async function addTopic(admin: SupabaseClient, userId: string, name: string, description: string | null) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40) throw new HttpError(422, "INVALID_NAME", "주제 이름은 1~40자로 입력해 주세요.");
  return await createTopic(admin, userId, trimmed, description);
}

// MARK: Classification

/// `POST /mail/classify`: classifies up to MAX_PER_REQUEST unclassified inbox messages (newest
/// first) and returns their labels, every topic, and whether more are waiting.
export async function classifyPending(admin: SupabaseClient, userId: string) {
  const candidates = (check(
    await admin.from("mail_messages_cache")
      .select(
        "id, label_ids, thread_id:payload->>thread_id, from:payload->from, subject:payload->>subject, snippet:payload->>snippet, received_at:payload->>received_at",
      )
      .eq("user_id", userId)
      .order("payload->>received_at", { ascending: false })
      .limit(CANDIDATES),
  ) ?? []) as Candidate[];
  const existing = await labelsFor(admin, userId, candidates.map((row) => row.id));
  const pending = candidates.filter((row) => !existing.has(row.id) && row.label_ids.includes("INBOX"));
  const batch = pending.slice(0, MAX_PER_REQUEST);
  if (batch.length === 0) {
    // Nothing new to classify: still catch Gmail up (backfill, earlier failures).
    await syncMessageLabels(admin, userId);
    return { labels: [], topics: await listTopics(admin, userId), remaining: false };
  }

  // A conversation keeps the topic its earlier messages already have.
  const threadTopic = new Map<string, string>();
  for (const row of candidates) {
    const topic = existing.get(row.id)?.topic_id;
    if (row.thread_id && topic && !threadTopic.has(row.thread_id)) threadTopic.set(row.thread_id, topic);
  }

  const tz = await userTimezone(admin, userId);
  const topics = (check(
    await admin.from("mail_topics").select("id, name, description, is_hidden, last_message_at")
      .eq("user_id", userId).order("last_message_at", { ascending: false, nullsFirst: false }).limit(TOPIC_CONTEXT),
  ) ?? []) as TopicRow[];

  const labels: {
    message_id: string;
    user_id: string;
    mail_type: MailType;
    topic_id: string | null;
    gmail_synced: boolean;
  }[] = [];
  const touched = new Map<string, string>();
  for (let start = 0; start < batch.length; start += BATCH) {
    const chunk = batch.slice(start, start + BATCH);
    const keys = new Map(topics.map((topic, index) => [`T${index + 1}`, topic]));
    const result = await structured<Classification>({
      system: MAIL_CLASSIFY_SYSTEM,
      messages: [{ role: "user", content: classificationInput(chunk, keys, threadTopic, tz) }],
      tool: CLASSIFY_TOOL,
      maxTokens: 8000,
    });

    // New topics first (reusing an existing one with the same name), so messages can point at them.
    const created = new Map<string, TopicRow>();
    for (const proposal of result.new_topics ?? []) {
      const name = proposal.name?.trim().slice(0, 40);
      if (!proposal.key || !name) continue;
      const same = topics.find((topic) => topic.name.trim().toLowerCase() === name.toLowerCase());
      created.set(proposal.key, same ?? await createTopic(admin, userId, name, proposal.description ?? null));
      if (!same) topics.unshift(created.get(proposal.key)!);
    }

    for (const item of result.messages ?? []) {
      const row = chunk[item.index - 1];
      if (!row || labels.some((label) => label.message_id === row.id)) continue;
      const type = (MAIL_TYPES as readonly string[]).includes(item.type) ? item.type as MailType : "info";
      const topic = item.topic ? (keys.get(item.topic) ?? created.get(item.topic)) : undefined;
      labels.push({ message_id: row.id, user_id: userId, mail_type: type, topic_id: topic?.id ?? null, gmail_synced: !topic });
      if (topic && row.received_at) {
        if (row.thread_id && !threadTopic.has(row.thread_id)) threadTopic.set(row.thread_id, topic.id);
        if (!touched.has(topic.id) || touched.get(topic.id)! < row.received_at) touched.set(topic.id, row.received_at);
      }
    }
    // Anything Claude skipped still gets a type, so it isn't sent again on every sync.
    for (const row of chunk) {
      if (!labels.some((label) => label.message_id === row.id)) {
        labels.push({ message_id: row.id, user_id: userId, mail_type: "info", topic_id: null, gmail_synced: true });
      }
    }
  }

  if (labels.length) {
    check(
      await admin.from("mail_message_labels").upsert(labels, { onConflict: "message_id", ignoreDuplicates: true }),
    );
  }
  await touchTopics(admin, userId, touched);
  // New topic labels go on in Gmail (best-effort; leftovers retry on the next classify).
  await syncMessageLabels(admin, userId);
  return {
    labels: labels.map(({ message_id, mail_type, topic_id }) => ({ message_id, mail_type, topic_id })),
    topics: await listTopics(admin, userId),
    remaining: pending.length > batch.length,
  };
}

async function createTopic(admin: SupabaseClient, userId: string, name: string, description: string | null): Promise<TopicRow> {
  const { data, error } = await admin.from("mail_topics").insert({ user_id: userId, name, description })
    .select("id, name, description, is_hidden, last_message_at").single();
  if (error?.code === "23505") {
    // Created meanwhile (another classify request): use that one.
    const row = check(
      await admin.from("mail_topics").select("id, name, description, is_hidden, last_message_at")
        .eq("user_id", userId).ilike("name", name).limit(1).maybeSingle(),
    );
    if (row) return row as TopicRow;
  }
  return check({ data, error }) as TopicRow;
}

/// Moves each topic's `last_message_at` forward to the given time.
async function touchTopics(admin: SupabaseClient, userId: string, latest: Map<string, string>) {
  for (const [id, at] of latest) {
    check(
      await admin.from("mail_topics").update({ last_message_at: at, updated_at: new Date().toISOString() })
        .eq("user_id", userId).eq("id", id).or(`last_message_at.is.null,last_message_at.lt."${at}"`),
    );
  }
}

const GMAIL_CATEGORIES: Record<string, string> = {
  CATEGORY_PROMOTIONS: "프로모션",
  CATEGORY_SOCIAL: "소셜",
  CATEGORY_UPDATES: "업데이트",
  CATEGORY_FORUMS: "포럼",
  IMPORTANT: "중요",
};

/// The user message for one batch: existing topics with keys, then numbered messages.
function classificationInput(
  chunk: Candidate[],
  topics: Map<string, TopicRow>,
  threadTopic: Map<string, string>,
  tz: string,
): string {
  const keyOf = new Map([...topics].map(([key, topic]) => [topic.id, key]));
  const threadCounts = new Map<string, number>();
  for (const row of chunk) if (row.thread_id) threadCounts.set(row.thread_id, (threadCounts.get(row.thread_id) ?? 0) + 1);
  const groups = new Map<string, string>();
  const time = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "short" });

  const topicLines = [...topics].map(([key, topic]) =>
    `${key}. ${topic.name}${topic.description ? ` — ${topic.description}` : ""}${topic.is_hidden ? " (사용자가 숨김)" : ""}`
  );
  const messageLines = chunk.map((row, index) => {
    const facts = [
      `보낸 사람: ${row.from?.name ? `${row.from.name} <${row.from.email}>` : row.from?.email ?? "알 수 없음"}`,
      row.received_at ? `받은 시각: ${time.format(new Date(row.received_at))}` : null,
    ];
    const gmail = row.label_ids.map((label) => GMAIL_CATEGORIES[label]).filter(Boolean);
    if (gmail.length) facts.push(`Gmail 분류: ${gmail.join(", ")}`);
    if (row.thread_id && (threadCounts.get(row.thread_id) ?? 0) > 1) {
      if (!groups.has(row.thread_id)) groups.set(row.thread_id, `대화${groups.size + 1}`);
      facts.push(`같은 대화: ${groups.get(row.thread_id)}`);
    }
    const known = row.thread_id ? threadTopic.get(row.thread_id) : undefined;
    if (known && keyOf.has(known)) facts.push(`대화의 기존 주제: ${keyOf.get(known)}`);
    return [
      `[${index + 1}] ${facts.filter(Boolean).join(" | ")}`,
      `제목: ${row.subject ?? "(제목 없음)"}`,
      `미리보기: ${(row.snippet ?? "").replace(/\s+/g, " ").slice(0, 240)}`,
    ].join("\n");
  });
  return [
    "## 기존 주제",
    topicLines.length ? topicLines.join("\n") : "(없음)",
    "",
    `## 메일 (${chunk.length}통)`,
    messageLines.join("\n\n"),
  ].join("\n");
}
