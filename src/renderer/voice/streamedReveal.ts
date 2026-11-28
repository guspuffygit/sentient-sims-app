// What a streamed line tells the mod about its word timing, and when.
//
// The line starts with the characters timed so far and says more will follow. Each later
// report from the stream extends it. Exactly one closing report (partial false) ends it,
// whatever became of the stream (finished, dropped, stopped, timing that stopped matching
// the text), because the mod keeps the line open until it hears one.

import { LineRevealUpdate } from './TTSHook';

export function streamedReveal() {
  // The newest usable times; a report with none keeps the last good ones
  let latest: number[] | null = null;
  let final = false;
  // The line started partial, so a closing report is owed
  let open = false;

  const close = (): LineRevealUpdate => {
    open = false;
    return { charMs: latest ?? [], partial: false };
  };

  return {
    // A timing report from the stream (null: the alignment does not match the text).
    // Returns what to send the mod, if anything. `live` is false once the line's
    // session was stopped: no more of the line goes out then, only its closing report.
    report(charMs: number[] | null, isFinal: boolean, live: boolean): LineRevealUpdate | null {
      if (charMs) latest = charMs;
      if (isFinal) final = true;
      if (!open) return null;
      if (final) return close();
      return charMs && live ? { charMs, partial: true } : null;
    },

    // The first sample sounded. Returns the timing the line starts with, or null when
    // there is none to use (the line then shows whole).
    start(): LineRevealUpdate | null {
      if (!latest) return null;
      if (final) return { charMs: latest, partial: false };
      open = true;
      return { charMs: latest, partial: true };
    },

    // The line is over. Returns the closing report when one is still owed.
    end(): LineRevealUpdate | null {
      return open ? close() : null;
    },
  };
}
