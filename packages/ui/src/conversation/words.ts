/**
 * Words for times and names. Pure functions; `now` is always passed in, and
 * times are shown in the viewer's own time zone (via the runtime's local
 * clock), never in a fixed offset.
 */

/** Parse an ISO 8601 stamp into epoch milliseconds; NaN when it is not one. */
export function parseWhen(iso: string): number {
  if (!iso) return NaN;
  const s = iso.trim();
  // A UTC stamp without a zone ("2026-12-22 17:05:00") means UTC.
  const stamped = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? s.replace(" ", "T") + "Z" : s;
  return Date.parse(stamped);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface Parts {
  y: number;
  mo: number; // 0-11
  d: number;
  h: number;
  mi: number;
}

function localParts(ms: number): Parts {
  const d = new Date(ms);
  return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes() };
}

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/** Day number in the viewer's zone, so midnight is where they live. */
export function localDay(ms: number): number {
  const p = localParts(ms);
  return Math.floor(Date.UTC(p.y, p.mo, p.d) / 86400000);
}

/** "9:41 AM", "12:05 PM", "12:03 AM". */
export function clock(ms: number): string {
  const p = localParts(ms);
  const h12 = p.h % 12 || 12;
  return `${h12}:${pad2(p.mi)} ${p.h < 12 ? "AM" : "PM"}`;
}

function dayWord(ms: number, nowMs: number): "today" | "yesterday" | "other" {
  const n = localDay(ms);
  const k = localDay(nowMs);
  if (n === k) return "today";
  if (n === k - 1) return "yesterday";
  return "other";
}

/** A date as a word: "Today", "Yesterday", or "Mon, Dec 21". */
export function dayLabel(ms: number, nowMs: number): string {
  const w = dayWord(ms, nowMs);
  if (w === "today") return "Today";
  if (w === "yesterday") return "Yesterday";
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** The heading over a day divider: "Today", "Yesterday", "Mon, Dec 21". */
export function dayDivider(ms: number, nowMs: number): string {
  return dayLabel(ms, nowMs);
}

/**
 * The one relative form used on cards and rows:
 * "just now", "15 min ago", "5 h ago", the clock time for something older
 * than twelve hours but still today, "yesterday", then "Dec 20" (and the
 * year when it is not this year: "Dec 20, 2025").
 */
export function ago(ms: number, nowMs: number): string {
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return "";
  const diff = nowMs - ms;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 12 * 60) return `${Math.round(mins / 60)} h ago`;
  const w = dayWord(ms, nowMs);
  if (w === "today") return clock(ms);
  if (w === "yesterday") return "yesterday";
  const p = localParts(ms);
  const nowYear = localParts(nowMs).y;
  const date = `${MONTHS[p.mo]} ${p.d}`;
  return p.y === nowYear ? date : `${date}, ${p.y}`;
}

/**
 * A time inside the conversation: the clock time today, "1:03 PM yesterday",
 * "7:22 PM Dec 21" (with the year when it is not this year).
 */
export function at(ms: number, nowMs: number): string {
  if (!Number.isFinite(ms)) return "";
  const c = clock(ms);
  const w = dayWord(ms, nowMs);
  if (w === "today") return c;
  if (w === "yesterday") return `${c} yesterday`;
  const p = localParts(ms);
  const nowYear = localParts(nowMs).y;
  const date = `${MONTHS[p.mo]} ${p.d}`;
  return `${c} ${p.y === nowYear ? date : `${date}, ${p.y}`}`;
}

/** The full stamp for a tooltip: "Dec 22, 2026, 11:34 AM". */
export function fullStamp(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  const p = localParts(ms);
  return `${MONTHS[p.mo]} ${p.d}, ${p.y}, ${clock(ms)}`;
}

// ---------- names ----------

const STOP_WORDS = new Set(["the", "of", "and", "a", "an"]);

/** Split a name into words on spaces, hyphens, underscores, dots and slashes. */
export function nameWords(name: string): string[] {
  return name
    .trim()
    .split(/[\s\-_./]+/)
    .filter(Boolean);
}

function letters(w: string): string {
  const m = w.match(/[\p{L}\p{N}]/gu);
  return m ? m.join("").toUpperCase() : "";
}

/**
 * The candidate initials for one name, shortest first. Two letters are the
 * first letters of the first two meaningful words ("team-alpha lead" -> TL);
 * a single-word name takes its first two letters ("alice" -> AL). Longer
 * candidates take the first letters of later words in turn, then further
 * letters of the words, so two names that start alike can still be told
 * apart ("team-alpha library" -> TLI, "team-alpha lead" stays TL).
 */
export function candidatesFor(name: string): string[] {
  const words = nameWords(name).map(letters).filter(Boolean);
  const meaningful = words.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  const ws = meaningful.length ? meaningful : words;
  const out: string[] = [];
  if (ws.length === 0) return [name.toUpperCase().slice(0, 2) || "?"];
  const firsts = ws.map((w) => w.charAt(0));
  // Two letters: the first letter of the first two words ("team-indigo" -> TI,
  // "team-alpha lead" -> TA), or a single word's first two letters ("alice" -> AL).
  out.push(ws.length > 1 ? firsts[0]! + firsts[1]! : ws[0]!.slice(0, 2));
  // Then the first letters of the later words, one more each step, so a name
  // sharing its first two letters extends from the front: TA, TAL, THEN TALI.
  for (let take = 3; take <= ws.length; take++) out.push(firsts.slice(0, take).join(""));
  if (ws.length === 1) {
    const solo = ws[0]!;
    for (let d = 3; d <= solo.length; d++) out.push(solo.slice(0, d));
    return Array.from(new Set(out));
  }
  // Then, only if later words still collide, more letters of the first word
  // and finally the rest of the words' letters ("cedar-creek lead" -> CEL).
  const depth = Math.max(...ws.map((w) => w.length));
  for (let d = 2; d <= depth; d++) {
    for (let wi = 0; wi < ws.length; wi++) {
      const w = ws[wi]!;
      if (w.length <= d) continue;
      out.push(firsts.map((c, i) => (i === wi ? w.slice(0, d) : c)).join(""));
    }
  }
  const unique = Array.from(new Set(out)).filter((c) => c.length >= 2);
  if (unique.length === 0) unique.push((ws.join("") || name.toUpperCase()).slice(0, 2));
  return unique;
}

/**
 * Two letters that tell apart names sharing a prefix. The first is the
 * first letter of the first meaningful word; the second is the next word's
 * ("team-alpha builder" -> TA). When that collides with a name in `taken`,
 * the next word's letter is added ("team-alpha-beta builder" -> TAB), and
 * only then more letters of the words, so the result only ever gets longer
 * and never equals a name already taken.
 */
export function initials(name: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  if (!name.trim()) return "";
  const candidates = candidatesFor(name);
  for (const c of candidates) if (!used.has(c)) return c;
  return candidates[candidates.length - 1] ?? "";
}

/**
 * Initials for a list of names, all at once: every name gets two letters
 * when two suffice, and names that would collide are lengthened together
 * until each is distinct.
 */
export function initialsFor(names: readonly string[]): Map<string, string> {
  const unique = Array.from(new Set(names));
  const out = new Map<string, string>();
  const pool = new Map<string, string[]>();
  for (const n of unique) {
    pool.set(n, candidatesFor(n));
  }
  // Candidate index each name is at; raise colliding names one step at a time.
  const idx = new Map<string, number>();
  for (const n of unique) idx.set(n, 0);
  for (let guard = 0; guard < 64; guard++) {
    const byInitial = new Map<string, string[]>();
    for (const n of unique) {
      const cand = pool.get(n)!;
      const cur = cand[Math.min(idx.get(n)!, cand.length - 1)] ?? "";
      const list = byInitial.get(cur) ?? [];
      list.push(n);
      byInitial.set(cur, list);
    }
    let collisions = 0;
    for (const group of byInitial.values()) {
      if (group.length < 2) continue;
      collisions++;
      // Raise all but the first (in input order) one step.
      for (const n of group.slice(1)) {
        const cand = pool.get(n)!;
        idx.set(n, Math.min(idx.get(n)! + 1, cand.length - 1));
      }
    }
    if (collisions === 0) break;
  }
  for (const n of unique) {
    const cand = pool.get(n)!;
    out.set(n, cand[Math.min(idx.get(n)!, cand.length - 1)] ?? "");
  }
  return out;
}

// ---------- colour ----------

/** How many hues the stylesheet defines for agents. */
const HUES = 8;

/** A steady hue for a name: the same one on every screen and in every session. */
export function hueOf(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (Math.imul(h, 31) + name.charCodeAt(i)) >>> 0;
  return h % HUES;
}
