/** Words for names: initials and a steady hue. Pure functions. */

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
