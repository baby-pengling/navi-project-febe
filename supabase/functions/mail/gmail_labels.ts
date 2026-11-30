// Mirrors mail topics as Gmail labels: topic "카이리 지원" → label "카이리 지원" on each of
// its messages (an existing label with that name is reused). Renaming or hiding a topic renames or hides the label. Everything here is
// best-effort: a Gmail failure is logged and retried on the next sync, never shown to the user.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check, HttpError } from "../_shared/http.ts";
import { type Google, googleFor } from "../_shared/google.ts";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
/// Unsynced messages handled per sync (classify calls repeat, so a backlog drains over calls).
const SYNC_LIMIT = 300;

interface GmailLabel {
  id: string;
  name: string;
  type: string;
  labelListVisibility?: string;
}

interface TopicRow {
  id: string;
  name: string;
  is_hidden: boolean;
  gmail_label_id: string | null;
  /// Navi created the label (deleting the topic deletes it) rather than reusing the user's own.
  gmail_label_owned: boolean;
}

const TOPIC_COLUMNS = "id, name, is_hidden, gmail_label_id, gmail_label_owned";

/// Gmail label name for a topic. "/" would nest a level deeper, so it becomes a look-alike.
export function labelName(topicName: string) {
  return topicName.trim().replace(/\//g, "∕");
}

/// Gmail label ids linked to the user's topics (kept out of `GET /mail/labels`; topics show them).
export async function topicLabelIds(admin: SupabaseClient, userId: string): Promise<Set<string>> {
  const rows = (check(
    await admin.from("mail_topics").select("gmail_label_id").eq("user_id", userId).not("gmail_label_id", "is", null),
  ) ?? []) as { gmail_label_id: string }[];
  return new Set(rows.map((row) => row.gmail_label_id));
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/// One user's Gmail labels, loaded once per sync.
class Labels {
  private constructor(
    private readonly google: Google,
    private readonly admin: SupabaseClient,
    private readonly userId: string,
    private labels: GmailLabel[],
  ) {}

  static async open(admin: SupabaseClient, userId: string) {
    const google = await googleFor(admin, userId);
    return new Labels(google, admin, userId, await Labels.list(google));
  }

  private static async list(google: Google) {
    return (await google.get<{ labels?: GmailLabel[] }>(`${GMAIL}/labels`)).labels ?? [];
  }

  /// Label id of an existing, linked topic label (null if the topic has none or it was deleted in Gmail).
  linked(topic: TopicRow) {
    return topic.gmail_label_id && this.labels.some((label) => label.id === topic.gmail_label_id)
      ? topic.gmail_label_id
      : null;
  }

  /// The topic's label id: renames/re-hides a linked label that drifted, adopts a label that
  /// already has the name, or creates one. Saves the id on the topic.
  async ensure(topic: TopicRow): Promise<string> {
    const name = labelName(topic.name);
    const visibility = topic.is_hidden ? "labelHide" : "labelShow";
    let owned = topic.gmail_label_owned;
    let label = this.labels.find((item) => item.id === this.linked(topic));
    if (!label) {
      label = this.labels.find((item) => item.type === "user" && same(item.name, name));
      owned = false;
    }
    if (label) {
      if (label.name !== name || (label.labelListVisibility ?? "labelShow") !== visibility) {
        label = await this.patch(label, name, visibility);
      }
    } else {
      label = await this.insert(name, visibility);
      owned = true;
    }
    if (topic.gmail_label_id !== label.id || topic.gmail_label_owned !== owned) {
      check(
        await this.admin.from("mail_topics").update({ gmail_label_id: label.id, gmail_label_owned: owned })
          .eq("user_id", this.userId).eq("id", topic.id),
      );
      topic.gmail_label_id = label.id;
      topic.gmail_label_owned = owned;
    }
    return label.id;
  }

  private async patch(label: GmailLabel, name: string, visibility: string): Promise<GmailLabel> {
    const updated = await this.google.request<GmailLabel>("PATCH", `${GMAIL}/labels/${label.id}`, {
      name,
      labelListVisibility: visibility,
    });
    this.labels = this.labels.map((item) => item.id === label.id ? updated : item);
    return updated;
  }

  private async insert(name: string, visibility: string): Promise<GmailLabel> {
    try {
      const created = await this.google.request<GmailLabel>("POST", `${GMAIL}/labels`, {
        name,
        labelListVisibility: visibility,
        messageListVisibility: "show",
      });
      this.labels.push(created);
      return created;
    } catch (error) {
      // Created meanwhile (another request, or the user in Gmail): use that one.
      this.labels = await Labels.list(this.google);
      const existing = this.labels.find((item) => same(item.name, name));
      if (existing) return existing;
      throw error;
    }
  }

  async modify(messageIds: string[], add: string[], remove: string[]) {
    for (let start = 0; start < messageIds.length; start += 1000) {
      await this.google.request("POST", `${GMAIL}/messages/batchModify`, {
        ids: messageIds.slice(start, start + 1000),
        addLabelIds: add,
        removeLabelIds: remove,
      });
    }
  }
}

/// Puts each unsynced message's topic label on in Gmail and takes other topic labels off.
/// `messageIds` limits it to those messages (a single move); otherwise drains the backlog.
export async function syncMessageLabels(admin: SupabaseClient, userId: string, messageIds?: string[]) {
  try {
    let query = admin.from("mail_message_labels").select("message_id, topic_id")
      .eq("user_id", userId).eq("gmail_synced", false);
    if (messageIds) query = query.in("message_id", messageIds);
    const pending = (check(await query.limit(SYNC_LIMIT)) ?? []) as { message_id: string; topic_id: string | null }[];
    if (pending.length === 0) return;

    const gmailIds = new Map<string, string>();
    for (let start = 0; start < pending.length; start += 100) {
      const rows = (check(
        await admin.from("mail_messages_cache").select("id, gmail_message_id")
          .eq("user_id", userId).in("id", pending.slice(start, start + 100).map((row) => row.message_id)),
      ) ?? []) as { id: string; gmail_message_id: string }[];
      for (const row of rows) gmailIds.set(row.id, row.gmail_message_id);
    }

    const topics = (check(await admin.from("mail_topics").select(TOPIC_COLUMNS).eq("user_id", userId)) ?? []) as TopicRow[];
    const byId = new Map(topics.map((topic) => [topic.id, topic]));
    const labels = await Labels.open(admin, userId);

    const groups = new Map<string | null, string[]>();
    for (const row of pending) {
      const key = row.topic_id && byId.has(row.topic_id) ? row.topic_id : null;
      groups.set(key, [...(groups.get(key) ?? []), row.message_id]);
    }

    for (const [topicId, ids] of groups) {
      try {
        const add = topicId ? [await labels.ensure(byId.get(topicId)!)] : [];
        const remove = topics.map((topic) => labels.linked(topic)).filter((id): id is string => !!id && !add.includes(id));
        const targets = ids.flatMap((id) => gmailIds.get(id) ?? []);
        if (targets.length && (add.length || remove.length)) await labels.modify(targets, add, remove);
        // Only rows still in this topic: a move made meanwhile stays unsynced for the next pass.
        const done = admin.from("mail_message_labels").update({ gmail_synced: true })
          .eq("user_id", userId).in("message_id", ids);
        check(await (topicId ? done.eq("topic_id", topicId) : done.is("topic_id", null)));
      } catch (error) {
        console.warn("gmail label sync failed:", topicId, error instanceof Error ? error.message : error);
      }
    }
  } catch (error) {
    console.warn("gmail label sync skipped:", error instanceof Error ? error.message : error);
  }
}

/// Renames / re-hides a topic's Gmail label after the user edits the topic.
export async function syncTopicLabel(admin: SupabaseClient, userId: string, topicId: string) {
  try {
    const topic = check(
      await admin.from("mail_topics").select(TOPIC_COLUMNS).eq("user_id", userId).eq("id", topicId).maybeSingle(),
    ) as TopicRow | null;
    // A topic without a label yet gets one with its current name when its first message is labeled.
    if (!topic?.gmail_label_id) return;
    await (await Labels.open(admin, userId)).ensure(topic);
  } catch (error) {
    console.warn("gmail topic label update failed:", topicId, error instanceof Error ? error.message : error);
  }
}

/// Before a topic is deleted: deletes its Gmail label (which takes it off every message) when
/// Navi created it. A label the user already had stays in Gmail.
export async function deleteTopicLabel(admin: SupabaseClient, userId: string, topic: TopicRow) {
  if (!topic.gmail_label_id || !topic.gmail_label_owned) return;
  try {
    const google = await googleFor(admin, userId);
    await google.request("DELETE", `${GMAIL}/labels/${topic.gmail_label_id}`);
  } catch (error) {
    // Already gone in Gmail is fine; anything else leaves the label behind (logged).
    if (error instanceof HttpError && error.code === "GOOGLE_NOT_FOUND") return;
    console.warn("gmail topic label delete failed:", topic.id, error instanceof Error ? error.message : error);
  }
}

export { TOPIC_COLUMNS, type TopicRow };
