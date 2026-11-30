// calendar: Google Calendar through `calendar_events_cache`. Events carry the cache's internal
// UUID and the Navi-only category (set with the `set_event_category` RPC).
//   GET   /calendar/events?start=&end=&include_hidden=   (RFC3339; hidden categories excluded)
//   GET   /calendar/briefing/today
//   POST  /calendar/events {title, start_at, end_at, all_day, location, category_id} → {event}
//   PATCH /calendar/events/:id (same fields, all optional) → {event}
//   DELETE /calendar/events/:id → 204 (deletes it in Google Calendar too)
//   GET   /calendar/calendars → {calendars: [{id, name, google_color, color, is_visible, is_primary}], scope_missing}
//   PATCH /calendar/calendars/:id {color?: "#RRGGBB" | null, is_visible?: boolean} → {calendar}
//         (Navi-only: color null = back to Google's; hidden calendars drop out of event lists)
//   Each event carries `color`: the event's own Google color, else its calendar's (Navi override,
//   else Google's). A Navi category color, when set, wins on the client.
//   `cached=true` on GET /events answers from the cache without calling Google, so the app can
//   draw a month at once and then refresh it.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { check, empty, HttpError, json, match, requireUUID, serve } from "../_shared/http.ts";
import { Google, googleFor, mapLimit } from "../_shared/google.ts";
import { addDays, dayIn, startOfDay, userTimezone } from "../_shared/time.ts";

const CALENDAR = "https://www.googleapis.com/calendar/v3";
const MAX_RANGE_DAYS = 100;

/// What the cache keeps per event (`calendar_events_cache.payload`).
interface CachedEvent {
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  location: string | null;
  /** Hex of the event's own Google color (`colorId`); null = uses its calendar's color. */
  google_color?: string | null;
}

/// Google Calendar's event palette (`colorId` 1–11) as its current UI draws it.
const EVENT_COLORS: Record<string, string> = {
  "1": "#7986CB", "2": "#33B679", "3": "#8E24AA", "4": "#E67C73", "5": "#F6BF26", "6": "#F4511E",
  "7": "#039BE5", "8": "#616161", "9": "#3F51B5", "10": "#0B8043", "11": "#D50000",
};

/// A calendar from the user's Google Calendar list.
interface CalendarMeta {
  /** 'primary' for the primary calendar, else Google's calendar id. */
  key: string;
  name: string;
  color: string | null;
  isPrimary: boolean;
}

interface SourceRow {
  id: string;
  google_calendar_id: string;
  name: string;
  google_color: string | null;
  color_override: string | null;
  is_visible: boolean;
  is_primary: boolean;
}

interface GoogleEvent {
  id: string;
  status?: string;
  summary?: string;
  location?: string;
  colorId?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
}

interface CacheRow {
  id: string;
  google_calendar_id: string;
  google_event_id: string;
  category_id: string | null;
  payload: CachedEvent;
}

interface Category {
  id: string;
  name: string;
  color: string;
  is_visible: boolean;
}

serve("calendar", async ({ req, url, route, user, admin, body }) => {
  const method = req.method;
  let params: Record<string, string> | null;

  if (method === "GET" && match(route, "events")) {
    const start = parseInstant(url.searchParams.get("start"), "start");
    const end = parseInstant(url.searchParams.get("end"), "end");
    if (end <= start || end.getTime() - start.getTime() > MAX_RANGE_DAYS * 86_400_000) {
      throw new HttpError(422, "INVALID_RANGE", "조회 기간을 확인해 주세요.");
    }
    const includeHidden = url.searchParams.get("include_hidden") === "true";
    if (url.searchParams.get("cached") === "true") {
      return json({ events: await cachedEvents(admin, user.id, start, end, includeHidden) });
    }
    const tz = await userTimezone(admin, user.id);
    return json({ events: await listEvents(admin, user.id, tz, start, end, includeHidden) });
  }

  if (method === "GET" && match(route, "calendars")) {
    const google = await googleFor(admin, user.id);
    const { calendars, scopeMissing } = await calendarList(google, admin, user.id, true);
    const rows = await sourceRows(admin, user.id);
    const visible = new Set(calendars.map((c) => c.key));
    return json({
      calendars: rows.filter((row) => visible.has(row.google_calendar_id)).map(presentSource),
      scope_missing: scopeMissing,
    });
  }

  if (method === "PATCH" && (params = match(route, "calendars/:id"))) {
    const input = await body<{ color?: string | null; is_visible?: boolean }>();
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if ("color" in input) {
      const color = input.color ?? null;
      if (color !== null && !/^#[0-9A-Fa-f]{6}$/.test(color)) {
        throw new HttpError(422, "INVALID_COLOR", "색상 값이 올바르지 않아요.");
      }
      update.color_override = color?.toUpperCase() ?? null;
    }
    if ("is_visible" in input) {
      if (typeof input.is_visible !== "boolean") throw new HttpError(422, "INVALID_VISIBILITY", "표시 설정 값이 올바르지 않아요.");
      update.is_visible = input.is_visible;
    }
    const row = check(
      await admin.from("calendar_sources")
        .update(update)
        .eq("user_id", user.id).eq("id", requireUUID(params.id, "캘린더"))
        .select("id, google_calendar_id, name, google_color, color_override, is_visible, is_primary").maybeSingle(),
    ) as SourceRow | null;
    if (!row) throw new HttpError(404, "CALENDAR_NOT_FOUND", "캘린더를 찾을 수 없어요.");
    return json({ calendar: presentSource(row) });
  }

  if (method === "GET" && match(route, "briefing/today")) {
    const tz = await userTimezone(admin, user.id);
    const today = dayIn(tz);
    const events = await listEvents(admin, user.id, tz, startOfDay(today, tz), startOfDay(addDays(today, 1), tz), false);
    return json({ date: today, events });
  }

  if (method === "POST" && match(route, "events")) {
    const input = await body<EventInput>();
    const tz = await userTimezone(admin, user.id);
    const event = googleFields(input, tz, true);
    const categoryId = await ownedCategory(admin, user.id, input.category_id);
    const google = await googleFor(admin, user.id);
    const created = await google.request<GoogleEvent>("POST", `${CALENDAR}/calendars/primary/events`, event);
    const [row] = await cache(admin, user.id, "primary", [created], tz, categoryId);
    return json({ event: await present(admin, user.id, row) }, 201);
  }

  if (method === "DELETE" && (params = match(route, "events/:id"))) {
    const existing = await cachedEvent(admin, user.id, params.id);
    const google = await googleFor(admin, user.id);
    try {
      await google.request(
        "DELETE",
        `${CALENDAR}/calendars/${encodeURIComponent(existing.google_calendar_id)}/events/${encodeURIComponent(existing.google_event_id)}`,
      );
    } catch (error) {
      // Already gone in Google (404, or 410 for an event deleted earlier): just drop the cache row.
      if (!(error instanceof HttpError && (error.code === "GOOGLE_NOT_FOUND" || error.code === "GOOGLE_GONE"))) throw error;
    }
    check(await admin.from("calendar_events_cache").delete().eq("user_id", user.id).eq("id", existing.id));
    return empty(204);
  }

  if (method === "PATCH" && (params = match(route, "events/:id"))) {
    const existing = await cachedEvent(admin, user.id, params.id);

    const input = await body<EventInput>();
    const tz = await userTimezone(admin, user.id);
    const patch = googleFields({ ...existing.payload, ...input }, tz, false);
    const categoryId = "category_id" in input ? await ownedCategory(admin, user.id, input.category_id) : undefined;
    const google = await googleFor(admin, user.id);
    const updated = await google.request<GoogleEvent>(
      "PATCH",
      `${CALENDAR}/calendars/${encodeURIComponent(existing.google_calendar_id)}/events/${encodeURIComponent(existing.google_event_id)}`,
      patch,
    );
    const [row] = await cache(admin, user.id, existing.google_calendar_id, [updated], tz, categoryId);
    return json({ event: await present(admin, user.id, row) });
  }

  return null;
});

// MARK: Reading

async function listEvents(
  admin: SupabaseClient,
  userId: string,
  tz: string,
  start: Date,
  end: Date,
  includeHidden: boolean,
) {
  const google = await googleFor(admin, userId);
  const [{ calendars: list }, categories] = await Promise.all([calendarList(google, admin, userId), categoriesById(admin, userId)]);
  const sources = await calendarSources(admin, userId);
  const calendars = list.map((calendar) => calendar.key)
    .filter((key) => includeHidden || sources.get(key)?.is_visible !== false);
  const perCalendar = await mapLimit(calendars, 5, async (calendarId) => {
    const query = new URLSearchParams({
      timeMin: start.toISOString(),
      timeMax: end.toISOString(),
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "250",
    });
    const response = await google.get<{ items?: GoogleEvent[] }>(
      `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events?${query}`,
    );
    const items = (response.items ?? []).filter((event) => event.status !== "cancelled");
    const rows = await cache(admin, userId, calendarId, items, tz);
    await pruneDeleted(admin, userId, calendarId, start, end, rows, items.length === 250);
    return rows;
  });

  return perCalendar.flat()
    .filter((row) => includeHidden || !row.category_id || categories.get(row.category_id)?.is_visible !== false)
    .sort((a, b) => a.payload.start_at.localeCompare(b.payload.start_at))
    .map((row) => presentWith(row, categories, sources));
}

/// Cached events overlapping [start, end), without calling Google.
async function cachedEvents(admin: SupabaseClient, userId: string, start: Date, end: Date, includeHidden: boolean) {
  const [rows, categories] = await Promise.all([
    admin.from("calendar_events_cache")
      .select("id, google_calendar_id, google_event_id, category_id, payload")
      .eq("user_id", userId)
      .lt("payload->>start_at", end.toISOString())
      .gt("payload->>end_at", start.toISOString())
      .order("payload->>start_at")
      .limit(1000),
    categoriesById(admin, userId),
  ]);
  const sources = await calendarSources(admin, userId);
  return ((check(rows) ?? []) as CacheRow[])
    .filter((row) => includeHidden || sources.get(row.google_calendar_id)?.is_visible !== false)
    .filter((row) => includeHidden || !row.category_id || categories.get(row.category_id)?.is_visible !== false)
    .map((row) => presentWith(row, categories, sources));
}

/// Drops cache rows in [start, end) that Google no longer returned (deleted or moved out in
/// Google Calendar), so the cached view never shows ghosts. Skipped when Google's page was full,
/// since then the answer may be incomplete.
async function pruneDeleted(
  admin: SupabaseClient,
  userId: string,
  calendarId: string,
  start: Date,
  end: Date,
  kept: CacheRow[],
  truncated: boolean,
) {
  if (truncated) return;
  let query = admin.from("calendar_events_cache").delete()
    .eq("user_id", userId).eq("google_calendar_id", calendarId)
    .lt("payload->>start_at", end.toISOString())
    .gt("payload->>end_at", start.toISOString());
  if (kept.length) query = query.not("id", "in", `(${kept.map((row) => row.id).join(",")})`);
  check(await query);
}

async function cachedEvent(admin: SupabaseClient, userId: string, id: string): Promise<CacheRow> {
  const row = check(
    await admin.from("calendar_events_cache")
      .select("id, google_calendar_id, google_event_id, category_id, payload")
      .eq("user_id", userId).eq("id", requireUUID(id, "일정")).maybeSingle(),
  ) as CacheRow | null;
  if (!row) throw new HttpError(404, "EVENT_NOT_FOUND", "일정을 찾을 수 없어요.");
  return row;
}

/// The calendar list changes rarely; keep it per worker for a few minutes so month navigation
/// doesn't pay for it every time.
const calendarLists = new Map<string, { calendars: CalendarMeta[]; scopeMissing: boolean; expiresAt: number }>();

/// The calendars checked in the user's Google Calendar list (always including primary), with
/// their Google colors, mirrored into `calendar_sources`. Reading the list needs the
/// `calendar.calendarlist.readonly` scope; without it (accounts connected before it was
/// requested) this falls back to the primary calendar and Google's colors stay unknown.
async function calendarList(
  google: Google,
  admin: SupabaseClient,
  userId: string,
  fresh = false,
): Promise<{ calendars: CalendarMeta[]; scopeMissing: boolean }> {
  const cached = calendarLists.get(userId);
  if (!fresh && cached && cached.expiresAt > Date.now()) return cached;
  let response: {
    items?: {
      id: string;
      primary?: boolean;
      selected?: boolean;
      summary?: string;
      summaryOverride?: string;
      backgroundColor?: string;
    }[];
  };
  try {
    response = await google.get(`${CALENDAR}/users/me/calendarList?minAccessRole=reader`);
  } catch (error) {
    if (error instanceof HttpError && error.code === "GOOGLE_SCOPE_MISSING") {
      const fallback = { calendars: [{ key: "primary", name: "기본 캘린더", color: null, isPrimary: true }], scopeMissing: true };
      calendarLists.set(userId, { ...fallback, expiresAt: Date.now() + 5 * 60_000 });
      return fallback;
    }
    throw error;
  }
  const calendars: CalendarMeta[] = (response.items ?? [])
    .filter((calendar) => calendar.primary || calendar.selected)
    .map((calendar) => ({
      key: calendar.primary ? "primary" : calendar.id,
      name: calendar.summaryOverride?.trim() || calendar.summary?.trim() || calendar.id,
      color: /^#[0-9A-Fa-f]{6}$/.test(calendar.backgroundColor ?? "") ? calendar.backgroundColor!.toUpperCase() : null,
      isPrimary: !!calendar.primary,
    }));
  if (!calendars.some((calendar) => calendar.isPrimary)) {
    calendars.unshift({ key: "primary", name: "기본 캘린더", color: null, isPrimary: true });
  }
  // Mirror names and Google colors; never touches the user's Navi override.
  const now = new Date().toISOString();
  check(
    await admin.from("calendar_sources").upsert(
      calendars.map((calendar) => ({
        user_id: userId,
        google_calendar_id: calendar.key,
        name: calendar.name,
        google_color: calendar.color,
        is_primary: calendar.isPrimary,
        updated_at: now,
      })),
      { onConflict: "user_id,google_calendar_id" },
    ),
  );
  const result = { calendars, scopeMissing: false };
  calendarLists.set(userId, { ...result, expiresAt: Date.now() + 5 * 60_000 });
  return result;
}

async function sourceRows(admin: SupabaseClient, userId: string): Promise<SourceRow[]> {
  return (check(
    await admin.from("calendar_sources")
      .select("id, google_calendar_id, name, google_color, color_override, is_visible, is_primary")
      .eq("user_id", userId)
      .order("is_primary", { ascending: false })
      .order("name"),
  ) ?? []) as SourceRow[];
}

/// google_calendar_id → its `calendar_sources` row.
async function calendarSources(admin: SupabaseClient, userId: string): Promise<Map<string, SourceRow>> {
  return new Map((await sourceRows(admin, userId)).map((row) => [row.google_calendar_id, row]));
}

function presentSource(row: SourceRow) {
  return {
    id: row.id,
    name: row.name,
    google_color: row.google_color,
    color: row.color_override ?? row.google_color,
    is_overridden: row.color_override !== null,
    is_visible: row.is_visible,
    is_primary: row.is_primary,
  };
}

/// Upserts events into the cache and returns their rows. `categoryId` is only written when
/// given, so a refresh never clears a category the user picked.
async function cache(
  admin: SupabaseClient,
  userId: string,
  calendarId: string,
  events: GoogleEvent[],
  tz: string,
  categoryId?: string | null,
): Promise<CacheRow[]> {
  if (events.length === 0) return [];
  const now = new Date().toISOString();
  const rows = check(
    await admin.from("calendar_events_cache").upsert(
      events.map((event) => ({
        user_id: userId,
        google_calendar_id: calendarId,
        google_event_id: event.id,
        payload: normalize(event, tz),
        cached_at: now,
        ...(categoryId === undefined ? {} : { category_id: categoryId }),
      })),
      { onConflict: "user_id,google_calendar_id,google_event_id" },
    ).select("id, google_calendar_id, google_event_id, category_id, payload"),
  ) as CacheRow[];
  const order = new Map(events.map((event, index) => [event.id, index]));
  return rows.sort((a, b) => order.get(a.google_event_id)! - order.get(b.google_event_id)!);
}

function normalize(event: GoogleEvent, tz: string): CachedEvent {
  const allDay = !!event.start.date;
  const instant = (time: { date?: string; dateTime?: string }) =>
    time.dateTime ? new Date(time.dateTime).toISOString() : startOfDay(time.date!, tz).toISOString();
  return {
    title: event.summary?.trim() || "(제목 없음)",
    start_at: instant(event.start),
    end_at: instant(event.end),
    all_day: allDay,
    location: event.location?.trim() || null,
    google_color: (event.colorId && EVENT_COLORS[event.colorId]) || null,
  };
}

async function categoriesById(admin: SupabaseClient, userId: string): Promise<Map<string, Category>> {
  const rows = check(
    await admin.from("calendar_categories").select("id, name, color, is_visible").eq("user_id", userId),
  ) as Category[] | null;
  return new Map((rows ?? []).map((category) => [category.id, category]));
}

async function present(admin: SupabaseClient, userId: string, row: CacheRow) {
  const [categories, sources] = await Promise.all([categoriesById(admin, userId), calendarSources(admin, userId)]);
  return presentWith(row, categories, sources);
}

function presentWith(row: CacheRow, categories: Map<string, Category>, sources: Map<string, SourceRow>) {
  const category = row.category_id ? categories.get(row.category_id) : undefined;
  const { google_color, ...payload } = row.payload;
  const source = sources.get(row.google_calendar_id);
  return {
    id: row.id,
    ...payload,
    // Navi id of the event's calendar (not Google's), so the client can show/hide by calendar.
    calendar_id: source?.id ?? null,
    color: google_color ?? (source ? source.color_override ?? source.google_color : null) ?? null,
    category: category ? { id: category.id, name: category.name, color: category.color } : null,
  };
}

// MARK: Writing

interface EventInput {
  title?: string;
  start_at?: string;
  end_at?: string;
  all_day?: boolean;
  location?: string | null;
  category_id?: string | null;
}

/// Google Calendar fields for a create (all required) or a full patch from merged values.
function googleFields(input: EventInput, tz: string, creating: boolean) {
  const title = input.title?.trim();
  if (!title) throw new HttpError(422, "INVALID_TITLE", "일정 제목을 입력해 주세요.");
  const start = parseInstant(input.start_at ?? null, "start_at");
  const end = parseInstant(input.end_at ?? null, "end_at");
  if (end <= start) throw new HttpError(422, "INVALID_RANGE", "종료 시간은 시작 시간 이후여야 해요.");

  // A patch sends explicit nulls so switching between timed and all-day clears the other field.
  const cleared = creating ? undefined : null;
  const allDay = input.all_day ?? false;
  return {
    summary: title,
    location: input.location?.trim() || cleared,
    ...(allDay
      ? {
        start: { date: dayIn(tz, start), dateTime: cleared },
        // Google's all-day end date is exclusive.
        end: { date: addDays(dayIn(tz, new Date(end.getTime() - 1)), 1), dateTime: cleared },
      }
      : {
        start: { dateTime: start.toISOString(), timeZone: tz, date: cleared },
        end: { dateTime: end.toISOString(), timeZone: tz, date: cleared },
      }),
  };
}

async function ownedCategory(admin: SupabaseClient, userId: string, id: string | null | undefined) {
  if (!id) return null;
  const row = check(
    await admin.from("calendar_categories").select("id")
      .eq("user_id", userId).eq("id", requireUUID(id, "카테고리")).maybeSingle(),
  );
  if (!row) throw new HttpError(404, "CATEGORY_NOT_FOUND", "카테고리를 찾을 수 없어요.");
  return row.id as string;
}

function parseInstant(value: string | null, field: string): Date {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new HttpError(422, "INVALID_DATE", `${field} 값이 올바르지 않아요.`);
  }
  return date;
}
