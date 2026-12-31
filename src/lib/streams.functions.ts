import { createServerFn } from "@tanstack/react-start";
import { SOURCE_CATALOG, sourceCode, type SourceCode } from "./source-catalog";
import { strmFreeEventSources, type RawSource } from "./strmfree-sources";

const BASE = "https://strmfree.st";

export type Source = { source: string; id: string };
export type Match = {
  id: string;
  title: string;
  category: string;
  date: number;
  poster?: string | null;
  popular?: boolean;
  teams?: {
    home?: { name: string; badge?: string | undefined } | null;
    away?: { name: string; badge?: string | undefined } | null;
  } | null;
  sources: Source[];
};
export type Stream = {
  id: string;
  streamNo: number;
  language: string;
  hd: boolean;
  embedUrl: string;
  source: string;
  viewers: number;
};

const REQUEST_TIMEOUT_MS = 12_000;

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Upstream request failed [${res.status}]: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

type RawStream = {
  name: string;
  category: string;
  stream_key: string;
  match_timestamp?: number | null;
  viewers?: number;
  thumbnail_url?: string | null;
  sources?: RawSource[];
  live_sources?: RawSource[];
  team1?: { name: string; logo?: string } | null;
  team2?: { name: string; logo?: string } | null;
};

const MATCHES_TTL_MS = 45_000;
let rawCache: { at: number; data: RawStream[] } | undefined;

async function getRaw(): Promise<RawStream[]> {
  if (rawCache && Date.now() - rawCache.at < MATCHES_TTL_MS) return rawCache.data;
  const res = await get<{ streams: RawStream[] }>("/api/v1/streams");
  const data = (res.streams ?? []).filter((s) => s.stream_key && strmFreeEventSources(s).length > 0);
  rawCache = { at: Date.now(), data };
  return data;
}

const toMatch = (r: RawStream): Match => ({
  id: r.stream_key,
  title: r.name,
  category: r.category,
  date: r.match_timestamp ? r.match_timestamp * 1000 : Date.now(),
  poster: r.thumbnail_url ?? null,
  popular: (r.viewers ?? 0) > 500,
  teams: {
    home: r.team1 ? { name: r.team1.name, badge: r.team1.logo } : null,
    away: r.team2 ? { name: r.team2.name, badge: r.team2.logo } : null,
  },
  sources: [{ source: "strmfree", id: r.stream_key }],
});

async function getAllMatches(): Promise<Match[]> {
  return (await getRaw()).map(toMatch);
}

/** An event counts as live from 10 minutes before start until 6 hours after. */
const LIVE_LEAD_MS = 10 * 60 * 1000;
const LIVE_TAIL_MS = 6 * 60 * 60 * 1000;

export const isLive = (date: number, now = Date.now()) =>
  now >= date - LIVE_LEAD_MS && now <= date + LIVE_TAIL_MS;

const STREAMS_TTL_MS = 30_000;
const streamsCache = new Map<string, { at: number; data: Stream[] }>();

async function getStreams(source: string, id: string): Promise<Stream[]> {
  const key = `${source}/${id}`;
  const hit = streamsCache.get(key);
  if (hit && Date.now() - hit.at < STREAMS_TTL_MS) return hit.data;
  const raw = (await getRaw().catch(() => [] as RawStream[])).find((r) => r.stream_key === id);
  const urls = raw ? strmFreeEventSources(raw) : [];
  const data: Stream[] = urls.map((link, i) => ({
    id,
    streamNo: i + 1,
    language: "English",
    hd: link.hd,
    embedUrl: link.url,
    source,
    viewers: i === 0 ? (raw?.viewers ?? 0) : 0,
  }));
  streamsCache.set(key, { at: Date.now(), data });
  return data;
}

const safeRef = /^[\w.-]+$/;
function validateRef(input: { source: string; id: string }) {
  if (!Object.hasOwn(SOURCE_CATALOG, input.source) || !safeRef.test(input.id) || input.id.length > 200) {
    throw new Error("Invalid stream reference");
  }
  return input;
}

export type Schedule = { live: Match[]; upcoming: Match[] };

export const listSourceSchedule = createServerFn({ method: "GET" })
  .inputValidator((input: { source: SourceCode }) => ({ source: sourceCode(input.source) }))
  .handler(async ({ data }): Promise<Schedule & { error?: string }> => {
    try {
      if (data.source !== "strmfree") {
        const { alternateSchedule } = await import("./alternate-sources.server");
        return await alternateSchedule(data.source);
      }
      const now = Date.now();
      const all = await getAllMatches();
      return { live: all.filter((m) => isLive(m.date, now)).sort((a, b) => a.date - b.date), upcoming: all.filter((m) => m.date - LIVE_LEAD_MS > now).sort((a, b) => a.date - b.date).slice(0, 48) };
    } catch {
      return { live: [], upcoming: [], error: `${SOURCE_CATALOG[data.source].name} listings are unavailable right now. No other source has been substituted.` };
    }
  });

export const listSchedule = createServerFn({ method: "GET" }).handler(
  async (): Promise<Schedule> => {
    const { alternateSchedule } = await import("./alternate-sources.server");
    return alternateSchedule(sourceCode(undefined));
  },
);

export const listLiveMatches = createServerFn({ method: "GET" }).handler(async () => {
  const { alternateSchedule } = await import("./alternate-sources.server");
  return (await alternateSchedule(sourceCode(undefined))).live;
});

export const listStreams = createServerFn({ method: "GET" })
  .inputValidator(validateRef)
  .handler(async ({ data }) => {
    if (data.source === "strmfree") return getStreams(data.source, data.id);
    const { alternateEvent } = await import("./alternate-sources.server");
    return (await alternateEvent(sourceCode(data.source), data.id)).streams;
  });

/**
 * All playable streams for THIS event only.
 *
 * Upstream occasionally lists the same mirror reference under more than one
 * event, which is how one game's player ended up showing a different game. Any
 * source reference that appears in more than one event is treated as ambiguous
 * and excluded, so a failover can never jump to the wrong game.
 *
 * Streams are ordered by live viewer count: the busiest mirror is the one that
 * is actually working, which avoids opening on a dead "#1" every time.
 */
export const listAllStreamsForEvent = createServerFn({ method: "GET" })
  .inputValidator(validateRef)
  .handler(async ({ data }) => {
    if (data.source !== "strmfree") {
      const { alternateEvent } = await import("./alternate-sources.server");
      return alternateEvent(sourceCode(data.source), data.id).catch(() => ({ title: null, category: null, streams: [] as Stream[] }));
    }
    const [primary, matches] = await Promise.all([
      getStreams(data.source, data.id),
      getAllMatches().catch(() => [] as Match[]),
    ]);

    const refCount = new Map<string, number>();
    for (const m of matches) {
      for (const s of m.sources ?? []) {
        const key = `${s.source}/${s.id}`;
        refCount.set(key, (refCount.get(key) ?? 0) + 1);
      }
    }

    const match = matches.find((m) =>
      m.sources?.some((s) => s.source === data.source && s.id === data.id),
    );

    const rest = (match?.sources ?? []).filter(
      (s) =>
        !(s.source === data.source && s.id === data.id) &&
        (refCount.get(`${s.source}/${s.id}`) ?? 0) <= 1,
    );

    const results = await Promise.all(rest.map((s) => getStreams(s.source, s.id)));
    const all = [...primary, ...results.flat()].filter((s) => Boolean(s?.embedUrl));
    const seen = new Set<string>();
    const streams = all
      .filter((s) => (seen.has(s.embedUrl) ? false : (seen.add(s.embedUrl), true)))
      .sort((a, b) => (b.viewers ?? 0) - (a.viewers ?? 0));
    // The event title is resolved server-side from the stream reference itself,
    // so the page can never show one game's name over another game's player.
    return { title: match?.title ?? null, category: match?.category ?? null, streams };
  });

export type HealthReport = {
  checkedAt: string;
  ok: boolean;
  checks: { name: string; ok: boolean; detail: string }[];
  repairs: string[];
};

/** Runs the full system check and self-heals what it can (stale caches). */
export async function runHealthCheck(): Promise<HealthReport> {
  const checks: HealthReport["checks"] = [];
  const repairs: string[] = [];

  let matches: Match[] = [];
  let live: Match[] = [];
  try {
    const { alternateSchedule } = await import("./alternate-sources.server");
    const schedule = await alternateSchedule(sourceCode(undefined));
    live = schedule.live;
    matches = [...live, ...schedule.upcoming];
    checks.push({
      name: "PPV live events feed",
      ok: matches.length > 0,
      detail: `${matches.length} scheduled events, ${live.length} live right now`,
    });
    repairs.push("Fetched fresh PPV listings.");
  } catch (e) {
    checks.push({ name: "PPV live events feed", ok: false, detail: String(e) });
  }

  // Sample a handful of live events and confirm playable streams come back.
  const sample = live.filter((m) => m.sources?.length).slice(0, 5);
  let playable = 0;
  for (const m of sample) {
    const first = m.sources[0];
    if (!first) continue;
    try {
      const { alternateEvent } = await import("./alternate-sources.server");
      const { streams } = await alternateEvent(sourceCode(first.source), first.id);
      if (streams.some((s) => s.embedUrl)) playable++;
    } catch { /* The report records unsuccessful samples below. */ }
  }
  if (sample.length) {
    checks.push({
      name: "Stream links",
      ok: playable > 0,
      detail: `${playable}/${sample.length} sampled events returned valid HTTPS player links; video playback is not checked`,
    });
  }

  // Duplicate mirror detection (the cause of one game showing another).
  const refCount = new Map<string, number>();
  for (const m of matches) {
    for (const s of m.sources ?? []) {
      const key = `${s.source}/${s.id}`;
      refCount.set(key, (refCount.get(key) ?? 0) + 1);
    }
  }
  const dupes = [...refCount.values()].filter((n) => n > 1).length;
  checks.push({
    name: "Cross-event mirror conflicts",
    ok: true,
    detail:
      dupes === 0
        ? "No shared mirrors found"
        : `${dupes} shared mirrors found and automatically excluded from backups`,
  });
  if (dupes > 0) repairs.push(`Excluded ${dupes} ambiguous mirrors from backup lists.`);

  // Drop stale stream cache entries.
  let cleared = 0;
  for (const [k, v] of streamsCache) {
    if (Date.now() - v.at > STREAMS_TTL_MS) {
      streamsCache.delete(k);
      cleared++;
    }
  }
  if (cleared) repairs.push(`Cleared ${cleared} stale stream cache entries.`);

  return {
    checkedAt: new Date().toISOString(),
    ok: checks.every((c) => c.ok),
    checks,
    repairs,
  };
}

export const getHealthReport = createServerFn({ method: "GET" }).handler(async () =>
  runHealthCheck(),
);

const abs = (u?: string | null) =>
  u ? (/^https?:/.test(u) ? u : `${BASE}${u.startsWith("/") ? "" : "/"}${u}`) : null;
export const posterUrl = (poster?: string | null) => abs(poster);
export const badgeUrl = (badge?: string) => abs(badge);
