import log from 'electron-log';
import { MemoryEntity, neutralizeMarkup, toModMemory, withDisplayContent } from '../db/entities/MemoryEntity';
import { InteractionMappingEvent, WWInteractionEvent } from '../models/InteractionEvents';
import { InteractionEventResult } from '../models/InteractionEventResult';
import { DatabaseSession } from '../models/DatabaseSession';
import { DeleteMemoryRequest } from '../models/GetMemoryRequest';
import { sendModNotification } from '../websocketServer';
import {
  ModSceneLineReveal,
  ModWebsocketMessageType,
  ModWebsocketNotificationType,
  SceneEndedReason,
} from '../models/ModWebsocketMessage';
import { completeWordTimes, wordStartsMs } from '../voice/lineTiming';
import { CaughtError } from '../models/CaughtError';
import { ClockState } from '../models/ModLogWebsocketMessage';
import { OnlineMappingType } from '../models/MappingSource';
import { getAllBrowserWindows } from './browserWindows';
import { DialogueLine, parseDialogueLines } from '../formatter/PromptFormatter';
import { attachMoodDeliveryNotes, castVoicesForLines } from '../formatter/VoiceCasting';
import { SentientSim } from '../models/SentientSim';
import { VoiceType } from '../models/VoiceType';
import { consumePacedScene } from './pacedScenes';
import { plainProviderError } from './providerErrorWords';
import type { SettingsService } from '../services/SettingsService';
import { ApiTypeName } from '../models/ApiType';
import { latestUsage } from '../billing/usageStatus';
import { UsageHeader } from '../billing/usageHeader';
import { SettingsEnum } from '../models/SettingsEnum';
import { BillingReturnKind } from '../billing/billingReturn';

function notifyAllWindows(message: string, ...args: unknown[]) {
  getAllBrowserWindows().forEach((wnd) => {
    if (!wnd.webContents.isDestroyed()) {
      wnd.webContents.send(message, ...args);
    }
  });
}

// O-6: dead-pipeline health signal. The renderer shows a badge; the game gets ONE
// non-pausing toast (message, never error — an error notification pauses the clock). Both
// say what the error means; the provider's own text goes to main.log.
export function notifyProviderHealth(health: { down: boolean; failures: number; lastError?: string }) {
  const plain = health.lastError ? plainProviderError(health.lastError).plain : undefined;
  if (health.lastError) {
    log.warn(`[ProviderHealth] ${health.failures} failures in a row, last: ${health.lastError}`);
  }
  notifyAllWindows('provider-health', { ...health, lastError: plain });
  if (health.down) {
    sendModNotification({
      type: ModWebsocketMessageType.NOTIFICATION,
      notification: {
        title: 'Sentient Sims',
        message: `The AI provider has failed ${health.failures} times in a row.${
          plain ? ` ${plain}` : ''
        } Sims will keep playing on their own until it recovers.`,
        message_type: ModWebsocketNotificationType.MESSAGE,
      },
    });
  }
}

// V-1: game clock -> renderer playback clock
export function notifyClockState(state: ClockState) {
  notifyAllWindows('clock-state', state);
}

export function notifySettingChanged(setting: string, value: unknown) {
  notifyAllWindows('setting-changed', setting, value);
}

// A scene's transcript row is written before any of it is spoken, and nothing on it
// names the scene. The observer is how ScenePlaybackRegistry recognises the row for a
// conversation it is airing (matched on the paced text), so a scene cut short can shrink
// its memory to what was actually said.
let sceneMemoryObserver: ((pacedText: string, memoryId: string) => void) | undefined;

export function setSceneMemoryObserver(observer?: (pacedText: string, memoryId: string) => void) {
  sceneMemoryObserver = observer;
}

export function notifyNewMemoryAdded(
  memory: MemoryEntity,
  options?: { notifyMod?: boolean; modDisplayAction?: string },
) {
  log.debug('Sending new memory added to renderer');
  notifyAllWindows('on-new-memory-added', memory);
  // Bookkeeping rows (e.g. outcome memories) skip the mod: memory_created triggers subtitle
  // display and pauses the game clock, which only dialogue memories should do
  if (options?.notifyMod === false) {
    return;
  }
  // Display-only action override for the game-bound copy (e.g. "Chat (viewer): ..." shows
  // the Twitch asker's name in the memories window while the stored row — and every prompt
  // that later reads it — keeps the clean speaker)
  const modBound = options?.modDisplayAction ? { ...memory, action: options.modDisplayAction } : memory;
  const paced = consumePacedScene(memory.content);
  sendModNotification({
    type: ModWebsocketMessageType.MEMORY_CREATED,
    // The Flash memories window can't render a null content, and one bad row in its
    // list blanks the whole window on every redraw (see withDisplayContent). The name
    // tags are renderer-only (V-4).
    memory: withDisplayContent(toModMemory(modBound)),
    paced,
  });
  // After memory_created: a scene that already closed rewrites the row here, and the
  // mod must hear of the row before it hears of the edit
  if (paced && memory.content && memory.id) {
    try {
      sceneMemoryObserver?.(memory.content, memory.id);
    } catch (err) {
      log.warn('Scene memory observer failed', err);
    }
  }
}

export function notifyMemoryDeleted(deleteMemoryRequest: DeleteMemoryRequest) {
  log.debug('Sending memory deleted to renderer');
  notifyAllWindows('on-memory-deleted', deleteMemoryRequest);
  sendModNotification({
    type: ModWebsocketMessageType.MEMORY_DELETED,
    memory_id: deleteMemoryRequest.id,
  });
}

export function notifyPatreonLinking(isLinking: boolean) {
  log.debug(`Sending isLinking to renderer: ${isLinking}`);
  notifyAllWindows('on-linking-patreon', isLinking);
}

export function notifyMemoryEdited(memory: MemoryEntity) {
  log.debug('Sending memory edited to renderer');
  notifyAllWindows('on-memory-edited', memory);
  sendModNotification({
    type: ModWebsocketMessageType.MEMORY_EDITED,
    // Same strip as memory_created: the V-4 name tags are renderer-only and the mod's
    // SentientMemory ctor took them as unexpected kwargs (live 2026-08-15)
    memory: withDisplayContent(toModMemory(memory)),
  });
}

export function notifyLocationChanged() {
  log.debug('Notifying renderer location changed');
  notifyAllWindows('on-location-changed');
}

export function notifyRefreshAuth() {
  log.debug('Notifying renderer to refresh auth');
  notifyAllWindows('refresh-auth');
}

export function notifyRefreshUserAttributes() {
  log.debug('Notifying renderer to refresh user attributes');
  notifyAllWindows('refresh-user-attributes');
}

export function notifyBillingReturn(kind: BillingReturnKind) {
  log.debug(`Notifying renderer of the billing return: ${kind}`);
  notifyAllWindows('billing-return', kind);
}

export function notifyGoogleAuthComplete(code: string, state: string) {
  log.debug('Notifying renderer google auth complete');
  notifyAllWindows('google-auth-complete', code, state);
}

export function sendChatGeneration(response: InteractionEventResult) {
  log.debug('Sending on-chat-generation from ai controller');
  notifyAllWindows('on-chat-generation', response);
}

export type PlayTTSVoiceOptions = {
  // Which provider's voices to cast onto lines; undefined means the active TTS setup
  // has no per-sim voices, so lines stay uncast and play with the settings default
  voiceType?: VoiceType;
  // Voice ids the user pinned to specific sims, keyed by sim id
  voiceOverrides?: Map<string, string>;
  // Deliver each line in the speaker's current mood (an audio tag on v3/v4). Undefined
  // means on; the ElevenLabs settings tab has the switch.
  moodTags?: boolean;
};

// Monotonic dispatch counter: the renderer orders queued scenes by it, so a scene
// dispatched earlier can never be leapfrogged by a later one of the same rank
let voiceDispatchSeq = 0;

export function playTTSLines(
  lines: DialogueLine[],
  sims?: SentientSim[],
  options?: PlayTTSVoiceOptions & {
    paced?: boolean;
    preamble?: string;
    pacedText?: string;
    // V-2: front of the renderer's scene queue
    priority?: boolean;
    // Which conversation these lines belong to, so the game can end it partway
    sceneId?: string;
    participantSimIds?: string[];
  },
) {
  log.debug('Sending on-voice');
  let castLines = lines;
  if (sims && sims.length > 0 && options?.voiceType) {
    castLines = castVoicesForLines(lines, sims, options.voiceType, options.voiceOverrides);
    if (options.moodTags !== false) {
      castLines = attachMoodDeliveryNotes(castLines, sims);
      castLines
        .filter((line) => line.deliveryNote)
        .forEach((line) => {
          log.debug(`[TTS] ${line.speaker} delivery: [${line.deliveryNote}]`);
        });
    }
  }
  notifyAllWindows('on-voice', castLines, {
    seq: ++voiceDispatchSeq,
    paced: options?.paced ?? false,
    preamble: options?.preamble,
    pacedText: options?.pacedText,
    priority: options?.priority ?? false,
    sceneId: options?.sceneId,
    participantSimIds: options?.participantSimIds,
  });
}

// The game ending a conversation partway: the renderer drops whatever of that scene
// it has left. 'hard' also cuts the line that is playing right now.
export function notifySceneStop(payload: { sceneId: string; mode: 'soft' | 'hard' }) {
  notifyAllWindows('scene-stop', payload);
}

// The lot is going away: the renderer stops the line playing now and drops every queued
// scene, whether or not it carries a scene id.
export function notifySceneStopAll() {
  notifyAllWindows('scene-stop-all');
}

// The renderer's word timing for a line as it starts playing: per-codepoint start times
// from ElevenLabs (charMs, a prefix while the line streams) or ready-made word times
// (wordMs, synthesized for Kokoro), plus when and how fast playback started. `partial`
// says more timing will follow in an update; the mod holds the line open until one
// arrives with it false.
export type LineRevealInput = {
  charMs?: number[];
  wordMs?: number[];
  partial: boolean;
  startedAtMs: number;
  rate: number;
  source: 'elevenlabs' | 'estimate';
};

// The reveal the mod gets for a line, or undefined when there is nothing to time it by.
// The words are counted on the neutralized text, which is what the mod shows
// (neutralizeMarkup swaps one codepoint for one codepoint, so boundaries agree). A final
// list that stops short of the last word is filled out, so no word stays hidden.
export function sceneLineReveal(
  text: string,
  reveal: LineRevealInput | undefined,
  followsClock: boolean,
): ModSceneLineReveal | undefined {
  if (!reveal) return undefined;
  const shown = neutralizeMarkup(text);
  const wordMs = reveal.wordMs ?? wordStartsMs(shown, reveal.charMs ?? []).word_ms;
  if (wordMs.length === 0 && !reveal.partial) return undefined;
  return {
    word_ms: reveal.partial ? wordMs : completeWordTimes(shown, wordMs),
    started_at_ms: reveal.startedAtMs,
    rate: reveal.rate,
    follows_clock: followsClock,
    partial: reveal.partial,
    source: reveal.source,
  };
}

// Called as each scene line starts playing so the in-game subtitle appears in step
// with the voice playback; the preamble (the scene's driving action) heads each
// line's subtitle section in-game
export function sendSceneLineToMod(
  line: DialogueLine & {
    preamble?: string;
    voiced?: boolean;
    sceneId?: string;
    participantSimIds?: string[];
    reveal?: LineRevealInput;
    followsClock?: boolean;
  },
) {
  const reveal = sceneLineReveal(line.text, line.reveal, line.followsClock !== false);
  sendModNotification({
    type: ModWebsocketMessageType.SCENE_LINE,
    speaker: line.speaker,
    // Scene lines land in the same Flash htmlText list as memories — see neutralizeMarkup
    text: neutralizeMarkup(line.text),
    preamble: line.preamble ? neutralizeMarkup(line.preamble) : line.preamble,
    // false when no audio plays for the line (TTS off, fetch failed): the mod moves the
    // speaker's mouth only while a voice is heard. Omitted (undefined) means voiced.
    voiced: line.voiced,
    // Who is talking to whom, so the mod can end the conversation when they stop
    // being together. A scene with no ids (a solo reply) is simply not watched.
    scene_id: line.sceneId,
    speaker_sim_id: line.simId,
    participant_sim_ids: line.participantSimIds,
    // More of this same line follows (a long reply aired in sentence chunks): the mod
    // keeps the mouth open through the gap instead of closing it at this chunk's end
    continues: line.continues,
    // When each word is spoken, so the mod reveals the subtitle with the voice; absent
    // when nothing times the line (no audio, or timing that did not match the text)
    ...(reveal ? { reveal } : {}),
  });
}

// What a streamed line reports after it started: the characters timed so far, and
// whether more will follow
export type LineRevealUpdateInput = { charMs: number[]; partial: boolean };

// More of a streamed line's word times: the first line of a scene starts playing before
// ElevenLabs has timed all of it, so its scene_line went out partial and this fills it in.
// The closing update (partial false) names every word, timed or not: the mod skips an
// update with no times, and the line must not stay open.
export function sendSceneLineRevealUpdateToMod(
  line: DialogueLine & { sceneId?: string; reveal: LineRevealUpdateInput },
) {
  const text = neutralizeMarkup(line.text);
  const wordMs = wordStartsMs(text, line.reveal.charMs).word_ms;
  sendModNotification({
    type: ModWebsocketMessageType.SCENE_LINE_REVEAL_UPDATE,
    speaker: line.speaker,
    text,
    scene_id: line.sceneId,
    reveal: {
      word_ms: line.reveal.partial ? wordMs : completeWordTimes(text, wordMs),
      partial: line.reveal.partial,
    },
  });
}

// Called when a scene line's audio has finished so the mod stops the speaker's mouth
export function sendSceneLineEndedToMod(line: DialogueLine & { sceneId?: string }) {
  sendModNotification({
    type: ModWebsocketMessageType.SCENE_LINE_ENDED,
    speaker: line.speaker,
    scene_id: line.sceneId,
    continues: line.continues,
  });
}

// A conversation thread between the player and a sim closed on the sim's side (they said
// their piece, or the thread went idle): the chat window can say so. Nothing else changes.
export function sendConversationClosedToMod(payload: {
  simIds: string[];
  simNames: string[];
  speaker: string;
  reason: string;
}) {
  sendModNotification({
    type: ModWebsocketMessageType.CONVERSATION_CLOSED,
    sim_ids: payload.simIds,
    sim_names: payload.simNames,
    speaker: payload.speaker,
    reason: payload.reason,
  });
}

// The conversation is over, however it ended: the mod stops watching its sims.
export function sendSceneEndedToMod(sceneId: string, reason: SceneEndedReason) {
  sendModNotification({
    type: ModWebsocketMessageType.SCENE_ENDED,
    scene_id: sceneId,
    reason,
  });
}

export function sendPlayerVoiceMessageToMod(text: string) {
  sendModNotification({
    type: ModWebsocketMessageType.PLAYER_VOICE_MESSAGE,
    text,
  });
}

// The memories window's dictation: the transcript fills its text box ('' = nothing heard)
export function sendPlayerVoiceDraftToMod(text: string) {
  sendModNotification({
    type: ModWebsocketMessageType.PLAYER_VOICE_DRAFT,
    text,
  });
}

// `speaker` (V-3) is the player's persona label; the mod echoes the heard line under it,
// so it MUST equal the speaker the reply is generated with (playerSpeakerLabel).
// `mode` (V-8): 'chat' = talk to the sim, 'command' = an order the sim will act on.
// `quiet`: an error with nothing to act on, which the game says in passing on the voice
// label where any other error is a notification.
// `canCancel`: this app drops the recording on `voice_cancel`, so the label may offer it.
export function sendPlayerVoiceStatusToMod(
  status: 'listening' | 'transcribing' | 'cancelled' | 'error',
  detail?: string,
  extra?: { speaker?: string; mode?: 'chat' | 'command' | 'dictate'; quiet?: boolean; canCancel?: boolean },
) {
  sendModNotification({
    type: ModWebsocketMessageType.PLAYER_VOICE_STATUS,
    status,
    detail,
    speaker: extra?.speaker,
    mode: extra?.mode,
    quiet: extra?.quiet,
    can_cancel: extra?.canCancel,
  });
}

// The chords the game overlay listens for (D8); the mod re-sends them whenever the
// overlay (re)loads, so this only has to reach the mod once per change
export function sendVoiceHotkeysToMod(bindings: { talk: string; command: string; mode: 'hold' | 'toggle' }) {
  sendModNotification({
    type: ModWebsocketMessageType.VOICE_HOTKEYS,
    talk: bindings.talk,
    command: bindings.command,
    mode: bindings.mode,
  });
}

export function playTTS(text: string, sims?: SentientSim[], options?: PlayTTSVoiceOptions) {
  const lines = parseDialogueLines(
    text,
    sims?.map((sim) => sim.name),
  );

  // parseDialogueLines drops anything that isn't attributed dialogue, which is right for
  // screenplay-format output but would swallow half of a prose response. Only speak line by
  // line when every line of the response was accounted for; otherwise read the whole thing.
  const nonEmptyLineCount = text.split('\n').filter((line) => line.trim().length > 0).length;
  if (lines.length < nonEmptyLineCount) {
    playTTSLines([{ speaker: 'Narrator', text: text.trim() }], sims, options);
    return;
  }

  playTTSLines(lines, sims, options);
}

// The settings that change what the in-game status tab says about the app
export const APP_STATUS_SETTINGS: string[] = [
  SettingsEnum.TTS_ENABLED,
  SettingsEnum.TTS_API_TYPE,
  SettingsEnum.VOICE_INPUT_ENABLED,
  SettingsEnum.VOICE_INPUT_HOTKEY_MODE,
  SettingsEnum.AI_API_TYPE,
  SettingsEnum.AI_PROVIDER_CONFIGS,
  SettingsEnum.DEFAULT_AI_PROVIDER_CONFIG_ID,
];

function appStatusUsage() {
  const usage = latestUsage();
  if (!usage) {
    return {};
  }
  return {
    usage_percent: usage.percent,
    usage_state: usage.state,
    chat_lane: usage.lane,
  };
}

export function notifyUsage(header: UsageHeader) {
  notifyAllWindows('usage', header);
}

// Runs inside the mod's connect handler, so a failure is logged, never thrown
export function sendAppStatusToMod(settings: SettingsService) {
  try {
    const configs = settings.aiProviderConfigs;
    const config = configs.find((c) => c.id === settings.defaultAiProviderConfigId) ?? configs.at(0);
    sendModNotification({
      type: ModWebsocketMessageType.APP_STATUS,
      tts_enabled: settings.ttsEnabled,
      tts_provider: ApiTypeName(settings.ttsApiType),
      voice_input_enabled: settings.voiceInputEnabled,
      voice_input_mode: settings.voiceInputHotkeyMode,
      ai_provider: ApiTypeName(config ? config.apiType : settings.aiApiType),
      ...appStatusUsage(),
    });
  } catch (err) {
    log.error('Unable to send the app status to the mod', err);
  }
}

export function sendPopUpNotification(message?: string) {
  if (message) {
    notifyAllWindows('popup-notification', message);
  }
}

export function sendPopUpCaughtErrorNotification(caughtError: CaughtError) {
  notifyAllWindows('caught-error-popup-notification', caughtError);
}

export function notifyMapAnimation(event: WWInteractionEvent) {
  log.debug('Notifying renderer to begin mapping animation', JSON.stringify(event, null, 2));
  notifyAllWindows('on-map-animation', event);
}

export function notifyGameDayChanged(gameDay: number) {
  notifyAllWindows('on-game-day-changed', gameDay);
}

export function notifySimsChanged() {
  log.debug('Notifying renderer sims changed');
  notifyAllWindows('on-sims-changed');
}

export function notifyOnlineMappingsChanged(mappingType: OnlineMappingType) {
  log.debug(`Notifying renderer online ${mappingType} changed`);
  notifyAllWindows('on-online-mappings-changed', mappingType);
}

export function notifyUnmappedInteractionChanged() {
  log.debug('Notifying unmapped interactions changed');
  notifyAllWindows('on-interactions-changed');
}

export function notifyDatabaseLoaded(databaseSession: DatabaseSession) {
  log.debug('Sending database loaded');
  notifyAllWindows('on-database-loaded', databaseSession.sessionId);
}

export function notifyMapInteraction(event: InteractionMappingEvent) {
  log.debug('Notifying renderer to begin mapping interaction', JSON.stringify(event, null, 2));
  notifyAllWindows('on-map-interaction', event);
}
