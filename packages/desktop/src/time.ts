/** What time it is, and doing something later. Tests bring their own. */
export interface Time {
  now(): number;
  /** Runs something later. Gives back what calls it off. */
  after(ms: number, run: () => void): () => void;
}

/** What one look may add to a `lasting`: more than the pause between two, and little enough for a night's sleep to be nothing. */
const LOOK_MS = 2000;

/** How long something was seen to last. A Mac that slept, or a clock that was set, adds no more than one look does. */
export function lasting(time: Time) {
  let seenAt: number | undefined;
  let ms = 0;
  return {
    /** Whether it was seen, and isn't over. */
    on: () => seenAt !== undefined,
    /** It is still so. Gives back for how long it has been. */
    seen(): number {
      const now = time.now();
      if (seenAt !== undefined) ms += Math.min(Math.max(now - seenAt, 0), LOOK_MS);
      seenAt = now;
      return ms;
    },
    over(): void {
      seenAt = undefined;
      ms = 0;
    },
  };
}

export const realTime: Time = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
