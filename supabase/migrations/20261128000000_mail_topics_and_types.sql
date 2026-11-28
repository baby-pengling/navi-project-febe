-- AI mail organization: every cached message gets a type (fixed set), and messages about one
-- ongoing matter ("카이리 지원", "창업경진대회") share a topic that Claude creates from the
-- mailbox. Written only by the `mail` Edge Function; the app reads them through it.

-- ---------------------------------------------------------------------------
-- Topics: created by Claude, renamed or hidden by the user.
-- ---------------------------------------------------------------------------

create table public.mail_topics (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  -- What belongs here, written by Claude so later batches can match new mail to it.
  description text,
  is_hidden boolean not null default false,
  -- Newest message in the topic; topics quiet for 30 days show as "지난 주제".
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mail_topics_user_id_id_unique unique (user_id, id)
);

create unique index mail_topics_user_name_unique on public.mail_topics (user_id, lower(btrim(name)));
create index mail_topics_user_recent_idx on public.mail_topics (user_id, last_message_at desc);

-- ---------------------------------------------------------------------------
-- Per-message type and topic.
-- ---------------------------------------------------------------------------

create table public.mail_message_labels (
  message_id uuid primary key references public.mail_messages_cache (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  mail_type text not null
    check (mail_type in ('reply_needed', 'request', 'schedule', 'info', 'newsletter', 'notification')),
  topic_id uuid,
  -- The user moved this message by hand; later batches leave it alone.
  topic_set_by_user boolean not null default false,
  classified_at timestamptz not null default now(),
  constraint mail_message_labels_topic_same_user_fk
    foreign key (user_id, topic_id)
    references public.mail_topics (user_id, id)
    on delete set null (topic_id)
);

create index mail_message_labels_user_topic_idx on public.mail_message_labels (user_id, topic_id);

alter table public.mail_topics enable row level security;
alter table public.mail_message_labels enable row level security;
revoke all on public.mail_topics from anon, authenticated;
revoke all on public.mail_message_labels from anon, authenticated;
