/**
 * Times for people. Every time the kit shows goes through here: in the words
 * somebody would use, in the viewer's own time zone, with the exact one on hover.
 */
import { useEffect, useState } from "react";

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

/** "09:41", "13:05". */
export function clock(ms: number): string {
  const p = localParts(ms);
  return `${pad2(p.h)}:${pad2(p.mi)}`;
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
 * How long ago:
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
 * A time in something read from top to bottom, such as a conversation: the clock time today, "13:03 yesterday",
 * "19:22 Dec 21" (with the year when it is not this year).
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

/** The full stamp for a tooltip: "Dec 22, 2026, 11:34". */
export function fullStamp(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  const p = localParts(ms);
  return `${MONTHS[p.mo]} ${p.d}, ${p.y}, ${clock(ms)}`;
}

export interface WhenProps {
  /** ISO 8601. */
  iso: string;
  /** "ago" (the default): "2 min ago". "at": "13:03 yesterday". */
  form?: "ago" | "at";
  /** The clock to go by. Without it the words keep up by themselves. */
  now?: Date;
  className?: string;
}

/** A time in words, with the exact one on hover. What isn't a time is shown as it is. */
export function When({ iso, form = "ago", now, className }: WhenProps) {
  const [own, setOwn] = useState(() => new Date());
  useEffect(() => {
    if (now) return;
    const tick = () => setOwn(new Date());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [iso, now]);

  const ms = parseWhen(iso);
  if (!Number.isFinite(ms)) return <>{iso}</>;
  return (
    <time className={className} dateTime={iso} title={fullStamp(ms)} suppressHydrationWarning>
      {(form === "at" ? at : ago)(ms, (now ?? own).getTime())}
    </time>
  );
}
