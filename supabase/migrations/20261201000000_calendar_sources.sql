-- The user's Google calendars and their colors. `google_color` mirrors Google Calendar's
-- calendarList `backgroundColor` (refreshed whenever the `calendar` function reads the list);
-- `color_override` is a Navi-only color the user picked. Google is never changed.
-- Written only by the `calendar` Edge Function (service role).

create table public.calendar_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  -- Same key as calendar_events_cache.google_calendar_id ('primary' for the primary calendar).
  google_calendar_id text not null,
  name text not null,
  google_color text,
  color_override text,
  is_primary boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint calendar_sources_unique_google_calendar unique (user_id, google_calendar_id),
  constraint calendar_sources_google_color_hex check (google_color is null or google_color ~ '^#[0-9A-Fa-f]{6}$'),
  constraint calendar_sources_color_override_hex check (color_override is null or color_override ~ '^#[0-9A-Fa-f]{6}$')
);

alter table public.calendar_sources enable row level security;
revoke all on public.calendar_sources from anon, authenticated;
