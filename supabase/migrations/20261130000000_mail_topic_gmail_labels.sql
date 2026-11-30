-- Each mail topic is mirrored as a Gmail label with the same name and put on the topic's
-- messages, so the organization shows up in Gmail too. Renaming or hiding a topic renames or
-- hides its label. Written only by the `mail` Edge Function (gmail_labels.ts).

-- The Gmail label for this topic; null until its first message is labeled.
alter table public.mail_topics add column gmail_label_id text;

-- Whether Gmail carries this message's current topic label. Cleared when the topic changes;
-- the next sync puts the new label on and takes other topic labels off.
alter table public.mail_message_labels add column gmail_synced boolean not null default false;

-- Messages without a topic need nothing in Gmail; messages already in a topic are backfilled.
update public.mail_message_labels set gmail_synced = true where topic_id is null;

create index mail_message_labels_unsynced_idx
  on public.mail_message_labels (user_id) where not gmail_synced;
