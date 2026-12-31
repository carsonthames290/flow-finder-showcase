import type { Match, Schedule, Stream } from "./streams.functions";

type PPVLink = { iframe: string; locale: string; label: string };
export type PPVEvent = {
  id: string; name: string; category: string; poster: string | null;
  starts: number; ends: number; alwaysLive: boolean; viewers: number; links: PPVLink[];
};
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" ? value : "";
const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
const enabled = (value: unknown) => value === true || value === 1 || value === "1";
function link(value: unknown): PPVLink | null {
  const row = record(value);
  try {
    const url = new URL(text(row["iframe"]));
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return { iframe: url.href, locale: text(row["locale"]) || "Live", label: text(row["source_tag"]) };
  } catch { return null; }
}

export function normalizePPV(payload: unknown): PPVEvent[] {
  const groups = record(payload)["streams"];
  if (!Array.isArray(groups)) throw new Error("Invalid PPV listing response");
  const events: PPVEvent[] = [];
  const ids = new Set<string>();
  for (const group of groups) {
    const category = record(group);
    const rows = category["streams"];
    if (!Array.isArray(rows)) continue;
    for (const value of rows) {
      const row = record(value);
      const id = String(row["id"] ?? "");
      const name = text(row["name"]);
      const backups = row["substreams"];
      const seen = new Set<string>();
      const links = [row, ...(Array.isArray(backups) ? backups : [])].map(link)
        .filter((item): item is PPVLink => item !== null)
        .filter((item) => seen.has(item.iframe) ? false : (seen.add(item.iframe), true));
      if (!/^\d+$/.test(id) || !name || !links.length || ids.has(id)) continue;
      ids.add(id);
      events.push({ id, name, category: text(row["category_name"]) || text(category["category"]) || "Sports",
        poster: text(row["poster"]) || null, starts: number(row["starts_at"]), ends: number(row["ends_at"]),
        alwaysLive: enabled(row["always_live"]) || enabled(category["always_live"]), viewers: number(row["viewers"]), links });
    }
  }
  return events;
}

export function ppvSchedule(rows: PPVEvent[], now = Date.now()): Schedule {
  const match = (row: PPVEvent): Match => ({ id: row.id, title: row.name, category: row.category,
    date: row.alwaysLive ? now : row.starts * 1000, poster: row.poster, sources: [{ source: "ppv", id: row.id }] });
  return {
    live: rows.filter((row) => row.alwaysLive || (row.starts * 1000 <= now && row.ends * 1000 > now))
      .sort((a, b) => Number(a.alwaysLive) - Number(b.alwaysLive) || b.viewers - a.viewers).map(match),
    upcoming: rows.filter((row) => !row.alwaysLive && row.starts * 1000 > now).sort((a, b) => a.starts - b.starts).map(match),
  };
}

export function ppvStreams(row: PPVEvent): Stream[] {
  return row.links.map((item, index) => ({ id: row.id, source: "ppv", streamNo: index + 1,
    embedUrl: item.iframe, language: item.label || item.locale, hd: /\b(HD|FHD|1080p|720p)\b/i.test(item.label),
    viewers: index === 0 ? row.viewers : 0 }));
}