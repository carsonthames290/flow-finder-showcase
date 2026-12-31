import { test } from "node:test";
import { strict as assert } from "node:assert";
import { normalizePPV, ppvSchedule, ppvStreams } from "./ppv-sources";

const row = (id: number, fields: Record<string, unknown> = {}) => ({ id, name: `Event ${id}`,
  starts_at: 100, ends_at: 200, always_live: 0, iframe: `https://streamer.st/embed/event-${id}`, ...fields });
const payload = (rows: unknown[]) => ({ streams: [{ category: "Basketball", streams: rows }] });

test("PPV shows current live games and 24/7 channels, not ended or future games", () => {
  const events = normalizePPV(payload([row(1), row(2, { always_live: "0", starts_at: 201, ends_at: 300 }),
    row(3, { ends_at: 149 }), row(4, { always_live: "1", starts_at: 0, ends_at: 0 })]));
  const schedule = ppvSchedule(events, 150_000);
  assert.deepEqual(schedule.live.map((event) => event.id), ["1", "4"]);
  assert.deepEqual(schedule.upcoming.map((event) => event.id), ["2"]);
  assert.equal(schedule.live[0]?.category, "Basketball");
  assert.equal(schedule.live[0]?.sources[0]?.source, "ppv");
});

test("PPV includes only this game's unique main and backup player links", () => {
  const events = normalizePPV(payload([row(1, { source_tag: "HD | NBA TV", viewers: "724", substreams: [
    { iframe: "https://streamer.st/embed/event-1_540p", source_tag: "SD | NBA TV" },
    { iframe: "https://streamer.st/embed/event-1", source_tag: "HD | Duplicate" },
    { iframe: "javascript:alert(1)" }, { iframe: "https://user:password@example.com/embed" },
  ] }), row(2)]));
  const event = events[0]; assert.ok(event);
  const streams = ppvStreams(event);
  assert.deepEqual(streams.map((stream) => stream.embedUrl), ["https://streamer.st/embed/event-1", "https://streamer.st/embed/event-1_540p"]);
  assert.equal(streams[0]?.hd, true);
  assert.equal(streams[1]?.hd, false);
  assert.deepEqual(streams.map((stream) => stream.viewers), [724, 0]);
});

test("PPV preserves events with a backup-only player and category-level always-live flag", () => {
  const events = normalizePPV({ streams: [{ category: "24/7 Streams", always_live: true, streams: [
    row(1, { iframe: null, substreams: [{ iframe: "https://streamer.st/embed/backup" }] }),
    row(2, { iframe: "not a url" }), row(1),
  ] }] });
  assert.deepEqual(ppvSchedule(events, 500_000).live.map((event) => event.id), ["1"]);
  assert.equal(events[0]?.links[0]?.iframe, "https://streamer.st/embed/backup");
});