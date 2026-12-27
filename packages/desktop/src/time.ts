/** What time it is, and doing something later. Tests bring their own. */
export interface Time {
  now(): number;
  /** Runs something later. Gives back what calls it off. */
  after(ms: number, run: () => void): () => void;
}

export const realTime: Time = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
