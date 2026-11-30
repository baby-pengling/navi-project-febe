// mail: Gmail through `mail_messages_cache`. The app only sees the cache's internal UUIDs.
//   GET   /mail/messages?filter=all|starred|label&label_id=&q=&cached=&page_token=
//         → {messages, next_page_token}  (list rows carry no body_html; `cached=true` answers
//         from the cache without Gmail; `topic_ids=a,b` answers a topic's mail from the cache)
//   GET   /mail/messages/:id
//   PATCH /mail/messages/:id/star-state {starred} → 204
//   PATCH /mail/messages/:id/read-state {read}    → 204
//   GET   /mail/labels
//   GET   /mail/briefing?date=YYYY-MM-DD   (important/unread mail of that day; no LLM yet)
//   GET   /mail/drafts, POST /mail/drafts, PATCH /mail/drafts/:id, POST /mail/drafts/:id/send
//   GET   /mail/messages/:id/summary   (Claude; cached per message in mail_message_summaries)
//   Organization (organize.ts): every message carries mail_type / topic_id (null until classified)
//   POST  /mail/classify                → {labels, topics, remaining}   (Claude, new inbox mail only)
//   GET   /mail/topics                  → {topics}
//   PATCH /mail/topics/:id {name?, hidden?} → 204
//   DELETE /mail/topics/:id             → 204   (mail stays, out of any topic)
//   PATCH /mail/messages/:id/topic {topic_id|null} → 204
//   Each topic is mirrored as a Gmail label of the same name (gmail_labels.ts), kept in step with
//   renames, hiding, and moves.

import { decodeBase64Url } from "jsr:@std/encoding@1";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check, empty, HttpError, json, match, requireUUID, serve } from "../_shared/http.ts";
import { Google, googleFor, mapLimit } from "../_shared/google.ts";
import { createDraft, type Draft, type DraftInput, mimeMessage, validDraft } from "../_shared/drafts.ts";
import { addDays, dayIn, isDay, startOfDay, userTimezone } from "../_shared/time.ts";
import { structured } from "../_shared/llm.ts";
import { MAIL_SUMMARY_SYSTEM, SUMMARY_TOOL, SUMMARY_VERSION } from "../_shared/prompts.ts";
import { classifyPending, deleteTopic, listTopics, setMessageTopic, updateTopic, withLabels } from "./organize.ts";
import { syncMessageLabels, topicLabelIds } from "./gmail_labels.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const PAGE_SIZE = 30;
const BODY_LIMIT = 20_000;
/// Bumped when body decoding changes; cached rows from an older decoder are fetched again.
/// 2: UTF-8 first, then the declared charset (fixes UTF-8 mail labeled euc-kr).
/// 3: HTML source whitespace collapsed and block edges counted once (no doubled line gaps).
/// 4: quoted mail keeps its <blockquote> depth as ">" prefixes.
const DECODER_VERSION = 4;

/// What the cache keeps per message (`mail_messages_cache.payload`).
interface CachedMail {
  thread_id: string;
  from: { name: string | null; email: string };
  to: string[];
  subject: string | null;
  snippet: string | null;
  body_text: string | null;
  body_html: string | null;
  received_at: string;
  message_id_header: string | null;
  references: string | null;
  decoder?: number;
}

interface GmailPart {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate: string;
  payload: GmailPart;
}

serve("mail", async ({ req, url, route, user, admin, body }) => {
  const method = req.method;
  let params: Record<string, string> | null;

  if (method === "GET" && match(route, "messages")) {
    const filter = url.searchParams.get("filter") ?? "all";
    const labelId = url.searchParams.get("label_id");
    const q = url.searchParams.get("q")?.trim();
    const labelIds = filter === "starred" ? ["STARRED"] : filter === "label" && labelId ? [labelId] : ["INBOX"];
    const topicIds = url.searchParams.get("topic_ids");
    if (topicIds) {
      const ids = topicIds.split(",").filter(Boolean).slice(0, 50).map((id) => requireUUID(id, "주제"));
      return json({ messages: await withLabels(admin, user.id, await topicMessages(admin, user.id, ids)) });
    }
    if (url.searchParams.get("cached") === "true" && !q) {
      return json({ messages: await withLabels(admin, user.id, await cachedMessages(admin, user.id, labelIds)) });
    }
    const google = await googleFor(admin, user.id);
    const page = await listMessages(google, admin, user.id, {
      labelIds,
      q,
      pageToken: url.searchParams.get("page_token") ?? undefined,
    });
    return json({ messages: await withLabels(admin, user.id, page.messages), next_page_token: page.nextPageToken });
  }

  if (method === "POST" && match(route, "classify")) {
    return json(await classifyPending(admin, user.id));
  }

  if (method === "GET" && match(route, "topics")) {
    // The app loads topics on every mail load but calls classify only when it sees unsorted
    // mail, so Gmail labels catch up here too, after the response.
    const sync = syncMessageLabels(admin, user.id);
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(sync);
    else await sync;
    return json({ topics: await listTopics(admin, user.id) });
  }

  if (method === "PATCH" && (params = match(route, "topics/:id"))) {
    await updateTopic(admin, user.id, params.id, await body<{ name?: unknown; hidden?: unknown }>());
    return empty(204);
  }

  if (method === "DELETE" && (params = match(route, "topics/:id"))) {
    await deleteTopic(admin, user.id, params.id);
    return empty(204);
  }

  if (method === "PATCH" && (params = match(route, "messages/:id/topic"))) {
    const input = await body<{ topic_id?: unknown }>();
    await setMessageTopic(admin, user.id, params.id, input.topic_id ?? null);
    return empty(204);
  }

  if (method === "GET" && (params = match(route, "messages/:id/thread"))) {
    const selected = await cachedMessage(admin, user.id, params.id);
    const google = await googleFor(admin, user.id);
    const thread = await google.get<{ messages?: GmailMessage[] }>(
      `${GMAIL}/threads/${encodeURIComponent(selected.payload.thread_id)}?format=full`,
    );
    const messages = thread.messages ?? [];
    if (messages.length === 0) return json({ messages: [] });
    const rows = check(
      await admin.from("mail_messages_cache").upsert(
        messages.map((message) => ({
          user_id: user.id,
          gmail_message_id: message.id,
          label_ids: message.labelIds ?? [],
          payload: normalize(message),
          cached_at: new Date().toISOString(),
        })),
        { onConflict: "user_id,gmail_message_id" },
      ).select("id, gmail_message_id, label_ids, payload"),
    ) ?? [];
    const presented = rows.map((row) => present(row, true)).sort((a, b) => a.received_at.localeCompare(b.received_at));
    return json({ messages: await withLabels(admin, user.id, presented) });
  }

  if (method === "GET" && (params = match(route, "messages/:id"))) {
    const row = await cachedMessage(admin, user.id, params.id);
    // Rows cached since body_html existed answer at once. Older rows have only flattened text,
    // so those are fetched from Gmail once and written back.
    const answer = async (current: CacheRow) => json((await withLabels(admin, user.id, [present(current, true)]))[0]);
    if ("body_html" in row.payload && row.payload.decoder === DECODER_VERSION) return await answer(row);
    try {
      const google = await googleFor(admin, user.id);
      const fresh = await google.get<GmailMessage>(`${GMAIL}/messages/${row.gmail_message_id}?format=full`);
      const payload = normalize(fresh);
      await admin.from("mail_messages_cache").update({ payload, cached_at: new Date().toISOString() })
        .eq("user_id", user.id).eq("id", row.id);
      if (payload.body_text !== row.payload.body_text) await forgetSummaries(admin, user.id, [row.id]);
      return await answer({ ...row, payload });
    } catch (error) {
      console.warn("mail detail refresh failed:", error instanceof Error ? error.message : error);
      return await answer(row);
    }
  }

  if (method === "GET" && (params = match(route, "messages/:id/summary"))) {
    const row = await cachedMessage(admin, user.id, params.id);
    return json(await summarize(admin, user.id, row));
  }

  if (method === "PATCH" && (params = match(route, "messages/:id/star-state"))) {
    const { starred } = await body<{ starred?: boolean }>();
    if (typeof starred !== "boolean") throw new HttpError(422, "INVALID_BODY", "starred 값이 필요해요.");
    await modifyLabels(admin, user.id, params.id, starred ? { add: ["STARRED"] } : { remove: ["STARRED"] });
    return empty(204);
  }

  if (method === "PATCH" && (params = match(route, "messages/:id/read-state"))) {
    const { read } = await body<{ read?: boolean }>();
    if (typeof read !== "boolean") throw new HttpError(422, "INVALID_BODY", "read 값이 필요해요.");
    await modifyLabels(admin, user.id, params.id, read ? { remove: ["UNREAD"] } : { add: ["UNREAD"] });
    return empty(204);
  }

  if (method === "GET" && match(route, "labels")) {
    const google = await googleFor(admin, user.id);
    const [response, topicLabels] = await Promise.all([
      google.get<{ labels?: { id: string; name: string; type: string }[] }>(`${GMAIL}/labels`),
      topicLabelIds(admin, user.id),
    ]);
    const labels = (response.labels ?? [])
      // Labels linked to topics are shown as topics, not as Gmail categories.
      .filter((label) => label.type === "user" && !topicLabels.has(label.id))
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "ko"));
    return json({ labels });
  }

  if (method === "GET" && match(route, "briefing")) {
    const tz = await userTimezone(admin, user.id);
    const requested = url.searchParams.get("date");
    const day = isDay(requested) ? requested : dayIn(tz);
    const after = Math.floor(startOfDay(day, tz).getTime() / 1000);
    const before = Math.floor(startOfDay(addDays(day, 1), tz).getTime() / 1000);
    const google = await googleFor(admin, user.id);
    const { messages } = await listMessages(google, admin, user.id, {
      labelIds: ["INBOX"],
      q: `after:${after} before:${before} (is:important OR is:unread)`,
      max: 10,
    });
    return json({ date: day, categories: messages.length ? [{ name: "중요 메일", messages }] : [] });
  }

  if (method === "GET" && match(route, "drafts")) {
    const rows = check(
      await admin.from("mail_drafts").select("id, draft_payload, updated_at")
        .eq("user_id", user.id).eq("status", "pending").order("updated_at", { ascending: false }).limit(50),
    ) ?? [];
    return json({ drafts: rows.map(presentDraft) });
  }

  if (method === "POST" && match(route, "drafts")) {
    const draft = validDraft(await body<DraftInput>());
    const google = await googleFor(admin, user.id);
    return json(presentDraft(await createDraft(google, admin, user.id, draft)), 201);
  }

  if (method === "PATCH" && (params = match(route, "drafts/:id"))) {
    const existing = await pendingDraft(admin, user.id, params.id);
    const draft = validDraft(await body<DraftInput>());
    const google = await googleFor(admin, user.id);
    const message = await mimeMessage(admin, user.id, draft);
    await google.request("PUT", `${GMAIL}/drafts/${existing.gmail_draft_id}`, { id: existing.gmail_draft_id, message });
    const row = check(
      await admin.from("mail_drafts").update({ draft_payload: draft })
        .eq("user_id", user.id).eq("id", existing.id)
        .select("id, draft_payload, updated_at").single(),
    );
    return json(presentDraft(row!));
  }

  if (method === "POST" && (params = match(route, "drafts/:id/send"))) {
    const existing = await pendingDraft(admin, user.id, params.id);
    const google = await googleFor(admin, user.id);
    try {
      await google.request("POST", `${GMAIL}/drafts/send`, { id: existing.gmail_draft_id });
    } catch (error) {
      await admin.from("mail_drafts").update({
        status: "failed",
        failed_at: new Date().toISOString(),
        error_code: error instanceof HttpError ? error.code : "INTERNAL",
      }).eq("user_id", user.id).eq("id", existing.id);
      throw error;
    }
    check(
      await admin.from("mail_drafts").update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("user_id", user.id).eq("id", existing.id),
    );
    return empty(202);
  }

  return null;
});

// MARK: Messages

async function listMessages(
  google: Google,
  admin: SupabaseClient,
  userId: string,
  options: { labelIds: string[]; q?: string; max?: number; pageToken?: string },
) {
  const query = new URLSearchParams({ maxResults: String(options.max ?? PAGE_SIZE) });
  options.labelIds.forEach((id) => query.append("labelIds", id));
  if (options.q) query.set("q", options.q);
  if (options.pageToken) query.set("pageToken", options.pageToken);
  const list = await google.get<{ messages?: { id: string }[]; nextPageToken?: string }>(`${GMAIL}/messages?${query}`);
  const nextPageToken = list.nextPageToken ?? null;
  const ids = (list.messages ?? []).map((m) => m.id);
  if (ids.length === 0) return { messages: [], nextPageToken };

  // Message content never changes in Gmail, only labels. Cached messages get a cheap
  // labels-only fetch; only new ones are downloaded in full.
  const known = (check(
    await admin.from("mail_messages_cache").select(LIST_COLUMNS)
      .eq("user_id", userId).in("gmail_message_id", ids),
  ) ?? []).map(listRow);
  const byGmailId = new Map(known.map((row) => [row.gmail_message_id, row]));
  // Rows decoded by an older decoder are downloaded again, like new mail.
  const current = (id: string) => byGmailId.get(id)?.payload.decoder === DECODER_VERSION;
  const newIds = ids.filter((id) => !current(id));
  const knownIds = ids.filter((id) => current(id));
  const redecoded = new Map(ids.filter((id) => byGmailId.has(id) && !current(id)).map((id) => [id, byGmailId.get(id)!]));

  const [fresh, labels] = await Promise.all([
    mapLimit(newIds, 10, (id) => google.get<GmailMessage>(`${GMAIL}/messages/${id}?format=full`)),
    mapLimit(knownIds, 10, (id) => google.get<{ id: string; labelIds?: string[] }>(`${GMAIL}/messages/${id}?format=minimal`)),
  ]);

  const now = new Date().toISOString();
  if (fresh.length) {
    const inserted = check(
      await admin.from("mail_messages_cache").upsert(
        fresh.map((message) => ({
          user_id: userId,
          gmail_message_id: message.id,
          label_ids: message.labelIds ?? [],
          payload: normalize(message),
          cached_at: now,
        })),
        { onConflict: "user_id,gmail_message_id" },
      ).select(LIST_COLUMNS),
    ) ?? [];
    for (const row of inserted.map(listRow)) byGmailId.set(row.gmail_message_id, row);
    // Summaries written from garbled text are dropped so they regenerate from the fixed body.
    const changed = [...redecoded].filter(([id, old]) => byGmailId.get(id)?.payload.body_text !== old.payload.body_text);
    await forgetSummaries(admin, userId, changed.map(([, old]) => old.id));
  }
  const relabeled = labels.filter((message) => {
    const row = byGmailId.get(message.id)!;
    return !sameLabels(row.label_ids, message.labelIds ?? []);
  });
  await mapLimit(relabeled, 10, async (message) => {
    const row = byGmailId.get(message.id)!;
    row.label_ids = message.labelIds ?? [];
    await admin.from("mail_messages_cache").update({ label_ids: row.label_ids, cached_at: now })
      .eq("user_id", userId).eq("id", row.id);
  });

  const messages = ids.flatMap((id) => {
    const row = byGmailId.get(id);
    return row ? [present(row)] : [];
  });
  return { messages, nextPageToken };
}

/// Every cached message in the given topics, newest first (a topic's tab, whatever its age).
async function topicMessages(admin: SupabaseClient, userId: string, topicIds: string[]) {
  if (topicIds.length === 0) return [];
  const labeled = (check(
    await admin.from("mail_message_labels").select("message_id")
      .eq("user_id", userId).in("topic_id", topicIds).limit(300),
  ) ?? []) as { message_id: string }[];
  const rows: CacheRow[] = [];
  const ids = labeled.map((row) => row.message_id);
  for (let start = 0; start < ids.length; start += 100) {
    const chunk = check(
      await admin.from("mail_messages_cache").select(LIST_COLUMNS)
        .eq("user_id", userId).in("id", ids.slice(start, start + 100)),
    ) ?? [];
    rows.push(...chunk.map(listRow));
  }
  return rows.map((row) => present(row)).sort((a, b) => b.received_at.localeCompare(a.received_at));
}

interface CacheRow {
  id: string;
  gmail_message_id: string;
  label_ids: string[];
  payload: CachedMail;
}

/// List columns: every payload field except the (large) HTML body, read back with `listRow`.
const LIST_COLUMNS = [
  "id", "gmail_message_id", "label_ids",
  "thread_id:payload->>thread_id", "from:payload->from", "to:payload->to", "subject:payload->>subject",
  "snippet:payload->>snippet", "body_text:payload->>body_text", "received_at:payload->>received_at",
  "message_id_header:payload->>message_id_header", "references:payload->>references", "decoder:payload->decoder",
].join(", ");

// deno-lint-ignore no-explicit-any
function listRow(raw: any): CacheRow {
  const { id, gmail_message_id, label_ids, ...payload } = raw;
  return { id, gmail_message_id, label_ids, payload: payload as CachedMail };
}

const sameLabels = (a: string[], b: string[]) => a.length === b.length && a.every((label) => b.includes(label));

/// The newest cached messages with all of `labelIds`, without calling Gmail.
async function cachedMessages(admin: SupabaseClient, userId: string, labelIds: string[]) {
  const rows = check(
    await admin.from("mail_messages_cache").select(LIST_COLUMNS)
      .eq("user_id", userId).filter("label_ids", "cs", JSON.stringify(labelIds))
      .order("payload->>received_at", { ascending: false }).limit(PAGE_SIZE),
  ) ?? [];
  return rows.map((raw) => present(listRow(raw)));
}

async function forgetSummaries(admin: SupabaseClient, userId: string, messageIds: string[]) {
  if (messageIds.length === 0) return;
  check(await admin.from("mail_message_summaries").delete().eq("user_id", userId).in("message_id", messageIds));
}

async function cachedMessage(admin: SupabaseClient, userId: string, id: string): Promise<CacheRow> {
  const row = check(
    await admin.from("mail_messages_cache").select("id, gmail_message_id, label_ids, payload")
      .eq("user_id", userId).eq("id", requireUUID(id, "메일")).maybeSingle(),
  );
  if (!row) throw new HttpError(404, "MAIL_NOT_FOUND", "메일을 찾을 수 없어요.");
  return row as CacheRow;
}

/// `withHtml` only for the detail view; list rows stay small.
function present(row: CacheRow, withHtml = false) {
  const mail = row.payload;
  return {
    id: row.id,
    thread_id: mail.thread_id,
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    snippet: mail.snippet,
    body_text: mail.body_text,
    ...(withHtml ? { body_html: mail.body_html ?? null } : {}),
    received_at: mail.received_at,
    starred: row.label_ids.includes("STARRED"),
    unread: row.label_ids.includes("UNREAD"),
    label_ids: row.label_ids,
  };
}

async function modifyLabels(
  admin: SupabaseClient,
  userId: string,
  id: string,
  change: { add?: string[]; remove?: string[] },
) {
  const row = await cachedMessage(admin, userId, id);
  const google = await googleFor(admin, userId);
  const updated = await google.request<{ labelIds?: string[] }>(
    "POST",
    `${GMAIL}/messages/${row.gmail_message_id}/modify`,
    { addLabelIds: change.add ?? [], removeLabelIds: change.remove ?? [] },
  );
  check(
    await admin.from("mail_messages_cache").update({ label_ids: updated.labelIds ?? [] })
      .eq("user_id", userId).eq("id", row.id),
  );
}

function normalize(message: GmailMessage): CachedMail {
  const header = (name: string) =>
    message.payload.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
  return {
    thread_id: message.threadId,
    from: parseAddress(header("From") ?? ""),
    to: (header("To") ?? "").split(",").map((a) => parseAddress(a).email).filter(Boolean),
    subject: header("Subject"),
    snippet: message.snippet ? decodeEntities(message.snippet) : null,
    body_text: bodyText(message.payload)?.slice(0, BODY_LIMIT) ?? null,
    body_html: htmlBody(message.payload, 1_000_000),
    received_at: new Date(Number(message.internalDate)).toISOString(),
    message_id_header: header("Message-ID") ?? header("Message-Id"),
    references: header("References"),
    decoder: DECODER_VERSION,
  };
}

function parseAddress(value: string): { name: string | null; email: string } {
  const angled = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (angled) return { name: angled[1].trim() || null, email: angled[2].trim() };
  return { name: null, email: value.trim() };
}

function bodyText(part: GmailPart): string | null {
  const html = findPart(part, "text/html");
  if (html?.body?.data) {
    const readable = htmlToText(decodeText(html));
    if (readable) return readable;
  }
  const plain = findPart(part, "text/plain");
  if (plain?.body?.data) return decodeText(plain).trim();
  return null;
}

function htmlBody(part: GmailPart, limit = 200_000): string | null {
  const html = findPart(part, "text/html");
  return html?.body?.data ? decodeText(html).slice(0, limit) : null;
}

function findPart(part: GmailPart, mimeType: string): GmailPart | null {
  if (part.mimeType === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return null;
}

function decodeText(part: GmailPart): string {
  const contentType = part.headers?.find((header) => header.name.toLowerCase() === "content-type")?.value ?? "";
  const charset = contentType.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1] ?? "utf-8";
  const bytes = decodeBase64Url(part.body?.data ?? "");
  // Many Korean mails declare euc-kr / ks_c_5601-1987 but carry UTF-8 (or Gmail hands back
  // UTF-8). Valid UTF-8 is almost never accidental, so it wins over the declared charset.
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: use the declared charset.
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/// Markers while converting (private-use chars that never appear in mail text): a block edge,
/// and entering / leaving a <blockquote>.
const BLOCK = "\uE000";
const QUOTE_IN = "\uE001";
const QUOTE_OUT = "\uE002";

/// HTML mail as readable text with the line breaks a browser would show. Source whitespace
/// (Gmail puts "\r\n" between tags) is collapsed like HTML does; block edges (div, p, li…)
/// become one line break, each <br> adds one, and a paragraph with a normal margin starts
/// after a blank line. At most one blank line in a row. Lines inside quoted mail start with one
/// ">" per <blockquote> level, so the app can indent each earlier message.
function htmlToText(html: string): string {
  const text = decodeEntities(
    html
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
      .replace(/<!--([\s\S]*?)-->/g, "")
      .replace(/\s+/g, " ")
      .replace(/<a\b[^>]*href=["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_match, href, label) => {
        const text = label.replace(/<[^>]+>/g, "").trim();
        return text ? `[${/^https?:\/\//i.test(text) ? "링크 열기" : text}](${href})` : "";
      })
      .replace(/<li\b[^>]*>/gi, `${BLOCK}- `)
      .replace(/<h[1-6]\b[^>]*>/gi, `\n${BLOCK}# `)
      .replace(/<br\s*\/?>/gi, "\n")
      // Gmail's "<p style="margin:0px">" lines sit back to back; other paragraphs get a gap.
      .replace(/<p\b([^>]*)>/gi, (_match, attrs) => /margin\s*:\s*0(px)?\s*(;|["'])/i.test(attrs) ? BLOCK : `\n${BLOCK}`)
      .replace(/<blockquote\b[^>]*>/gi, `${BLOCK}${QUOTE_IN}`)
      .replace(/<\/blockquote>/gi, `${BLOCK}${QUOTE_OUT}`)
      .replace(/<\/?(p|div|li|ul|ol|tr|table|section|article|header|footer|h[1-6])\b[^>]*>/gi, BLOCK)
      .replace(/<\/t[dh]>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  );
  const lines = text
    // Each run of block edges and breaks: one line break for the edges, plus one per <br>.
    // Quote markers in the run apply to the line after it.
    .replace(/[ \t]*[\uE000-\uE002\n](?:[ \t]*[\uE000-\uE002\n])*[ \t]*/g, (run) => {
      const breaks = (run.match(/\n/g) ?? []).length + (run.includes(BLOCK) ? 1 : 0);
      return "\n".repeat(Math.min(2, breaks)) + run.replace(/[^\uE001\uE002]/g, "");
    })
    .replace(/[ \t]{2,}/g, " ")
    .split("\n");
  // Prefix each line with its quote depth (blank lines too, so a quote stays one block).
  let depth = 0;
  const out = lines.map((line) => {
    for (const mark of line.match(/[\uE001\uE002]/g) ?? []) depth = Math.max(0, depth + (mark === QUOTE_IN ? 1 : -1));
    const content = line.replace(/[\uE001\uE002]/g, "").trim();
    return depth ? `${">".repeat(depth)}${content ? ` ${content}` : ""}` : content;
  });
  return out.join("\n").replace(/^(>*\n)+/, "").replace(/(\n>*)+$/, "").trim();
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

// MARK: Summary

interface Summary {
  summary: string[];
  reply_suggestion: string;
  suggested_todos: { title: string; due_at?: string }[];
}

/// Cached per (message, prompt version); a miss waits for Claude and stores the result.
async function summarize(admin: SupabaseClient, userId: string, row: CacheRow) {
  const cached = check(
    await admin.from("mail_message_summaries").select("summary_data, reply_suggestion, suggested_todos")
      .eq("user_id", userId).eq("message_id", row.id).eq("source_version", SUMMARY_VERSION).maybeSingle(),
  );
  if (cached) {
    return { summary: cached.summary_data, reply_suggestion: cached.reply_suggestion, suggested_todos: cached.suggested_todos };
  }

  const tz = await userTimezone(admin, userId);
  const mail = row.payload;
  const now = new Intl.DateTimeFormat("ko-KR", { timeZone: tz, dateStyle: "full", timeStyle: "short" }).format(new Date());
  const result = await structured<Summary>({
    system: `${MAIL_SUMMARY_SYSTEM}\n\n지금: ${now} (${tz})`,
    messages: [{
      role: "user",
      content: `보낸 사람: ${mail.from.name ?? ""} <${mail.from.email}>\n받는 사람: ${mail.to.join(", ")}\n` +
        `받은 시각: ${mail.received_at}\n제목: ${mail.subject ?? "(제목 없음)"}\n\n` +
        `<mail_body>\n${(mail.body_text ?? mail.snippet ?? "").slice(0, 12_000)}\n</mail_body>`,
    }],
    tool: SUMMARY_TOOL,
    maxTokens: 1024,
  });
  const summary = {
    summary: (result.summary ?? []).map((line) => line.trim()).filter(Boolean),
    reply_suggestion: result.reply_suggestion?.trim() || null,
    suggested_todos: (result.suggested_todos ?? [])
      .filter((todo) => todo.title?.trim())
      .map((todo) => ({
        title: todo.title.trim(),
        due_at: todo.due_at && !Number.isNaN(Date.parse(todo.due_at)) ? new Date(todo.due_at).toISOString() : null,
      })),
  };
  check(
    await admin.from("mail_message_summaries").upsert({
      user_id: userId,
      message_id: row.id,
      summary_data: summary.summary,
      reply_suggestion: summary.reply_suggestion,
      suggested_todos: summary.suggested_todos,
      source_version: SUMMARY_VERSION,
      generated_at: new Date().toISOString(),
    }, { onConflict: "user_id,message_id,source_version" }),
  );
  return summary;
}

// MARK: Drafts

async function pendingDraft(admin: SupabaseClient, userId: string, id: string) {
  const row = check(
    await admin.from("mail_drafts").select("id, gmail_draft_id, status")
      .eq("user_id", userId).eq("id", requireUUID(id, "임시 보관 메일")).maybeSingle(),
  );
  if (!row) throw new HttpError(404, "DRAFT_NOT_FOUND", "임시 보관 메일을 찾을 수 없어요.");
  if (row.status !== "pending") throw new HttpError(409, "DRAFT_ALREADY_SENT", "이미 보낸 메일이에요.");
  return row as { id: string; gmail_draft_id: string };
}

function presentDraft(row: { id: string; draft_payload: Draft | null; updated_at: string }) {
  const draft = row.draft_payload;
  return {
    id: row.id,
    to: draft?.to ?? [],
    subject: draft?.subject ?? "",
    body: draft?.body ?? "",
    reply_to_message_id: draft?.reply_to_message_id ?? null,
    updated_at: row.updated_at,
  };
}
