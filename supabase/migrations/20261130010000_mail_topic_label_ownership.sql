-- Whether Navi created the topic's Gmail label (deleting the topic deletes it) or reused a label
-- the user already had (deleting the topic leaves it in Gmail).
alter table public.mail_topics add column gmail_label_owned boolean not null default false;

-- Every label linked so far was created by Navi (none matched an existing label's name).
update public.mail_topics set gmail_label_owned = true where gmail_label_id is not null;
