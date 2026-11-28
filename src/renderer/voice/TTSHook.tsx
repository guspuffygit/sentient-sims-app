import { DialogueLine } from 'main/sentient-sims/formatter/PromptFormatter';

export type SpeakOptions = {
  // false: a voice test; the clip plays at once whatever the game clock says
  // (audioPlayback PlaybackOptions.followsClock). Default true.
  followsClock?: boolean;
};

// When each word of a line is spoken, measured from the moment its audio started: either
// ElevenLabs' per-codepoint start times (charMs, a prefix while the line streams in) or
// word start times synthesized from the audio's duration (wordMs). The main process turns
// it into the mod's scene_line.reveal (util/notifyRenderer.ts sceneLineReveal).
export type LineReveal = {
  charMs?: number[];
  wordMs?: number[];
  partial: boolean;
  // Date.now() when the first sample sounded (the mod and the app share a clock)
  startedAtMs: number;
  // The playback rate at start (playbackClock.ts)
  rate: number;
  source: 'elevenlabs' | 'estimate';
};

// A streamed line's timing after it started: the codepoint times so far, and whether more
// will follow. The last one a line sends has partial false.
export type LineRevealUpdate = { charMs: number[]; partial: boolean };

export interface TTSHook {
  speak: (text: string, options?: SpeakOptions) => Promise<void>;
  // onLineStart fires as each line begins playing so callers can sync external
  // displays (the in-game subtitle) to the audio; voiced is false when the line has no
  // audio and is only held for reading time; reveal carries the line's word timing when
  // there is one. onLineRevealUpdate fires when a streamed line's timing grows, and once
  // to close it. onLineEnd fires when its playback (or
  // hold) is over, including after a playback error or a cancelled session.
  // shouldContinue is consulted before each line starts (with the index of that line and
  // the lines being spoken): false ends the scene after the line playing right now,
  // without cutting it off (a sim walking away ends the conversation, it does not glitch
  // the audio; a scene yielding to a player reply still finishes its line's chunks).
  // It is asked again before the gap after a line, so a scene that is done hands over at
  // once. stop() is the mid-word version.
  speakLines?: (
    lines: DialogueLine[],
    onLineStart?: (line: DialogueLine, voiced: boolean, reveal?: LineReveal) => void,
    onLineEnd?: (line: DialogueLine) => void,
    shouldContinue?: (nextIndex: number, entries: DialogueLine[]) => boolean,
    onLineRevealUpdate?: (line: DialogueLine, reveal: LineRevealUpdate) => void,
  ) => Promise<void>;
  stop: () => void;
  isPlaying: boolean;
  clearQueue?: () => void;
  isProcessing?: boolean;
  queueLength?: number;
  error?: string;
}
