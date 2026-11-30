-- Navi-only show/hide per Google calendar ("내 캘린더" checkboxes). Hidden calendars' events
-- are left out of event lists unless `include_hidden=true`. Google is never changed.
alter table public.calendar_sources add column is_visible boolean not null default true;
