/** The Timer port on Node's setTimeout. */
import type { Timer } from "@ase/application";

export const systemTimer: Timer = {
  after(ms) {
    let handle: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => {
      handle = setTimeout(resolve, ms);
    });
    return { elapsed, cancel: () => clearTimeout(handle) };
  },
};
