import { describe, it, expect } from 'vitest';
import { streamedReveal } from 'renderer/voice/streamedReveal';

describe('streamedReveal', () => {
  it('starts partial, grows, and closes once when the stream ends', () => {
    const timing = streamedReveal();
    timing.report([0, 100], false, true);

    expect(timing.start()).toEqual({ charMs: [0, 100], partial: true });
    expect(timing.report([0, 100, 200], false, true)).toEqual({ charMs: [0, 100, 200], partial: true });
    expect(timing.report([0, 100, 200, 300], true, true)).toEqual({ charMs: [0, 100, 200, 300], partial: false });
    // Closed already: the line's end owes nothing
    expect(timing.end()).toBeNull();
  });

  it('closes at the line’s end when the stream never finished', () => {
    // A dropped connection or a stop(): no final report arrives
    const timing = streamedReveal();
    timing.report([0, 100], false, true);
    timing.start();
    timing.report([0, 100, 200], false, true);

    expect(timing.end()).toEqual({ charMs: [0, 100, 200], partial: false });
    expect(timing.end()).toBeNull();
  });

  it('closes with the last good times when the alignment stops matching the text', () => {
    const timing = streamedReveal();
    timing.report([0, 100], false, true);
    timing.start();

    // A mismatch sends nothing while the stream runs...
    expect(timing.report(null, false, true)).toBeNull();
    // ...and the final report still closes the line
    expect(timing.report(null, true, true)).toEqual({ charMs: [0, 100], partial: false });
  });

  it('starts closed when the whole stream arrived before the first sample', () => {
    const timing = streamedReveal();
    timing.report([0, 100], false, true);
    timing.report([0, 100, 200], true, true);

    expect(timing.start()).toEqual({ charMs: [0, 100, 200], partial: false });
    expect(timing.end()).toBeNull();
  });

  it('starts with no timing when none matches, and owes nothing', () => {
    const timing = streamedReveal();
    timing.report(null, false, true);

    expect(timing.start()).toBeNull();
    expect(timing.report([0, 100], false, true)).toBeNull();
    expect(timing.end()).toBeNull();
  });

  it('starts open with no words when the stream has timed nothing yet', () => {
    const timing = streamedReveal();
    timing.report([], false, true);

    expect(timing.start()).toEqual({ charMs: [], partial: true });
    expect(timing.end()).toEqual({ charMs: [], partial: false });
  });

  it('sends no more of a stopped line, only its closing', () => {
    const timing = streamedReveal();
    timing.report([0, 100], false, true);
    timing.start();

    // stop(): the session is no longer live while the stream winds down
    expect(timing.report([0, 100, 200], false, false)).toBeNull();
    expect(timing.report([0, 100, 200, 300], true, false)).toEqual({ charMs: [0, 100, 200, 300], partial: false });
    expect(timing.end()).toBeNull();
  });

  it('closes a stopped line at its end when the stream never reported its end', () => {
    const timing = streamedReveal();
    timing.report([0, 100], false, true);
    timing.start();
    timing.report([0, 100, 200], false, false);

    expect(timing.end()).toEqual({ charMs: [0, 100, 200], partial: false });
  });
});
