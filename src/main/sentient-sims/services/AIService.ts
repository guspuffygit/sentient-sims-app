import log from 'electron-log';
import { randomUUID } from 'crypto';
import { PLAYER_VOICE_PERSONA_LABELS, playerPersonaFlavor } from '../models/PlayerVoicePersona';
import {
  ChatContinueInteractionEvent,
  ChatInteractionEvent,
  ContinueInteractionEvent,
  DoSomethingInteractionEvent,
  InteractionEvent,
  InteractionEvents,
  InteractionMappingEvent,
  SSEvent,
  SSEventType,
  WWEventType,
  WWInteractionEvent,
  WantsInteractionEvent,
} from '../models/InteractionEvents';
import { getRandomItem } from '../util/getRandomItem';
import { isDegeneratePreAction } from '../util/degeneratePreAction';
import { synthesizeInteractionDescription } from '../util/synthesizePreAction';
import { InteractionEventResult, InteractionEventStatus, LLMExchange } from '../models/InteractionEventResult';
import {
  notifyMapAnimation,
  notifyMapInteraction,
  playTTS,
  playTTSLines,
  PlayTTSVoiceOptions,
  sendChatGeneration,
  sendSceneLineToMod,
} from '../util/notifyRenderer';
import { VoiceType, voiceTypeForTTS } from '../models/VoiceType';
import { markScenePaced } from '../util/pacedScenes';
import { applySimAliasNames } from '../util/simAliases';
import { canSpeak } from '../util/speechCapability';
import { SceneAbortedError } from '../exceptions/SceneAbortedError';
import { GenerationCallControl } from './GenerationService';
import { GenerationOptions, PromptRequestBuilderOptions } from './PromptRequestBuilderService';
import { containsPlayerSim } from '../util/eventContainsPlayerSim';
import { ApiType } from '../models/ApiType';
import {
  defaultClassificationPrompt,
  defaultWantsPrefixes,
  defaultWantsPrompt,
  directedSceneBudgetMs,
  interactionDeadlineMs,
  minimumGenerationMs,
  retiredSentientSimsAIModels,
  thoughtMemoryFloor,
} from '../constants';
import {
  BuffEventRequest,
  BuffDescriptionRequest,
  ClassificationRequest,
  OneShotRequest,
  OpenAIRequestBuilder,
} from '../models/OpenAIRequestBuilder';
import { OpenAICompatibleRequest } from '../models/OpenAICompatibleRequest';
import { MessageImage } from '../models/OpenAIMessage';
import { promptFor } from '../pipeline/prompts';
import { StageId } from '../pipeline/stages';
import { SimsGenerateResponse } from '../models/SimsGenerateResponse';
import {
  buildBriefingSystemPrompt,
  buildLeanActorSystemPrompt,
  buildLeanActorUserMessage,
  buildSceneReviewSystemPrompt,
  buildSceneSalienceSystemPrompt,
  buildSpeechSystemPrompt,
  carriedBeat,
  deceptionFraming,
  DIRECTOR_REVIEW_SYSTEM_PROMPT,
  LEAN_CONTINUATION_LINE,
  patterLine,
  alreadySaidLine,
  ALREADY_SAID_LINES,
  patterUsedWords,
  ownCharacterBlock,
  performersAlreadyTalking,
  splitLeanOpening,
  LEAN_ELSEWHERE_HEADING,
  withContentFreeHint,
} from '../pipeline/prompts/scene';
import { buildDiaryOnlySystemPrompt } from '../pipeline/prompts/consolidation';
import { DirectedSceneRequest } from '../models/DirectedSceneRequest';
import { SentientSim } from '../models/SentientSim';
import {
  cleanAIClassificationOutput,
  cleanupAIOutput,
  DialogueLine,
  escapeRegExp,
  formatSceneForChatWindow,
  formatAction,
  formatCoarseDateTime,
  formatListToString,
  formatSlimSentientSim,
  isDegenerateOutput,
  parseDialogueLines,
  splitLinesForPacing,
} from '../formatter/PromptFormatter';
import { splitLinesForAiring } from '../util/airingChunks';
import { hasVoiceTags, splitVoiceTags, stripVoiceTags } from '../util/voiceTags';
import { RecentThoughts } from '../util/recentThoughts';
import { supportsAudioTags } from '../clients/ElevenLabsTTSRequest';
import { isElevenLabsSpeechModel } from '../models/SentientSimsAITTSSettings';
import { formatSelfStatus, TodaysPlanBlock } from '../util/formatSelfStatus';
import { PlayerConversation, PlayerConversationService } from './PlayerConversationService';
import { MemoryEntity } from '../db/entities/MemoryEntity';
import { heuristicImportance } from './MemoryAnnotationService';
import { InputFormatter } from '../formatter/InputOutputFormatting';
import { MythoMaxFormatter } from '../formatter/MythoMaxFormatter';
import { NovelAIFormatter } from '../formatter/NovelAIFormatter';
import { AIModel } from '../models/AIModel';
import { DefaultFormatter } from '../formatter/DefaultFormatter';
import { InteractionDescription } from '../descriptions/interactionDescriptions';
import { PromptHistoryMode } from '../models/PromptHistoryMode';
import { sendModNotification } from '../websocketServer';
import { ModAddBuff, ModWebsocketMessageType } from '../models/ModWebsocketMessage';
import { ParticipantDTO } from '../db/dto/ParticipantDTO';
import { ApiContext } from './ApiContext';
import { AIActionType, actionTypeForEvent } from '../models/AIActionType';
import { ResolvedProviderConfig } from '../models/AIProviderConfig';
import { ModelSettings } from '../modelSettings';
import { assertDiaryIsProse, repairDiary } from '../util/diaryProse';
import { SceneState } from './SceneService';
import { isBelowChild, lifeStageOf } from '../util/simLifeStage';
import {
  INTIMATE_SCENE_FRAMING,
  INTIMATE_SOLO_FRAMING,
  intimateOutputProblem,
  isAdultAge,
  isRefusal,
  keepIntimateRowForDiary,
  namesOutsideAct,
} from '../util/intimateScene';
import { describeUnmappedAct } from '../util/unmappedAct';
import { MemoryTrace } from '../models/MemoryTrace';
import { pngToPaintingDds } from '../image/paintingDds';
import { ImageGenerationRequest, ImageGenerationResponse } from '../models/ImageGeneration';

// Actors are asked for a bare subtitle, but models still sneak in speaker labels,
// quotation marks, and parenthetical notes — strip everything but the spoken words
function extractSubtitle(rawText: string, speakerNames: string[]): string {
  const cleaned = cleanupAIOutput(rawText);
  let subtitle =
    cleaned
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  speakerNames.forEach((name) => {
    subtitle = subtitle.replace(new RegExp(`^${escapeRegExp(name)}\\s*:\\s*`, 'i'), '');
  });
  subtitle = subtitle.replace(/^\([^)]*\)\s*/, '');
  const quoted = /^"(.*)"$/s.exec(subtitle);
  if (quoted) {
    subtitle = quoted[1];
  }
  return subtitle.trim();
}

// A performance that opens with someone ELSE's speaker label is not this actor's line —
// live 2026-08-17: in a continued voice scene the actor put "The Voice: Let's just say
// I've been watching…" in THINK, and that invented line aired as the sim's own thought,
// was voiced by TTS, and entered their memories as something the player said.
export function isForeignSpeakerLine(text: string, actorName: string | undefined, speakerNames: string[]): boolean {
  const others = [...Object.values(PLAYER_VOICE_PERSONA_LABELS), ...speakerNames].filter(
    (name) => !actorName || name.toLowerCase() !== actorName.toLowerCase(),
  );
  return others.some((name) => new RegExp(`^["'(]*${escapeRegExp(name)}\\s*[:\\-—]`, 'i').test(text.trim()));
}

// Actors answer in a two-line SAY/THINK format. Models drift — labels missing, reordered,
// text on the line after the label — so parsing is tolerant: tagged lines win, and with no
// tags at all the first non-empty line is taken as the spoken one (the pre-monologue shape).
// multiLineSay (player-facing replies): a SAY that runs to several paragraphs keeps every
// untagged line that follows it until THINK, instead of airing only its first paragraph.
export function parseActorPerformance(
  rawText: string,
  speakerNames: string[],
  options: { multiLineSay?: boolean } = {},
): { say: string; think: string } {
  const lines = cleanupAIOutput(rawText)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let say = '';
  let think = '';
  let pendingTag: 'SAY' | 'THINK' | undefined;
  // The tag the previous line was assigned to, so a paragraph break inside SAY continues it
  let lastTag: 'SAY' | 'THINK' | undefined;
  const untagged: string[] = [];
  const assign = (tag: 'SAY' | 'THINK', text: string) => {
    if (tag === 'SAY' && !say) {
      say = text;
    } else if (tag === 'THINK' && !think) {
      think = text;
    }
    lastTag = tag;
  };
  lines.forEach((line) => {
    const tagMatch = /^(SAY|THINK)\s*[:-]\s*(.*)$/i.exec(line);
    if (tagMatch) {
      const tag = tagMatch[1].toUpperCase() as 'SAY' | 'THINK';
      const text = extractSubtitle(tagMatch[2], speakerNames);
      if (text) {
        assign(tag, text);
        pendingTag = undefined;
      } else {
        // Bare label — the text is on the next line
        pendingTag = tag;
      }
      return;
    }
    if (pendingTag) {
      assign(pendingTag, extractSubtitle(line, speakerNames));
      pendingTag = undefined;
      return;
    }
    if (options.multiLineSay && lastTag === 'SAY' && say && !think) {
      const more = extractSubtitle(line, speakerNames);
      if (more) {
        say = `${say} ${more}`;
      }
      return;
    }
    untagged.push(line);
  });
  if (!say && untagged.length > 0) {
    say = extractSubtitle(untagged.join('\n'), speakerNames);
  }
  return { say, think };
}

// Per-character verdicts from the scores stage: how memorable the scene was for them and
// how strongly it leaves them wanting to change course (the Action Score that, over
// threshold, will promote them into an Action Scene).
export type SceneScore = {
  memory: number;
  action: number;
  action_reason?: string;
  // V-5a: the scene's own continue signal rides the scorer (structured JSON, runs on both
  // dialogue and solo paths, fails soft) — never the reviewer, which is the stage that
  // already misbehaved by continuing on its own
  unfinished?: boolean;
  continue?: number;
  // Player-facing beats only: the character has said their piece to the player and would
  // let the conversation end here. Closes the conversation thread.
  done?: boolean;
};

/**
 * What an actor is told when the director's briefing has no section for them: the scene
 * prefix (location, date, season, weather, postures) and the actor's own
 * <CHARACTER_IN_INTERACTION> block. Never the other performers' blocks, the labelled
 * <PAST_REFLECTIONS>/<KNOWN_FACTS> of other sims or the retrieved memories: the director is
 * the only stage allowed to decide what of another sim's private context an actor may see,
 * and a failed briefing must not bypass that. A character block is recognised by its first
 * line, which formatSentientSim writes as `<name> is a <gender> <age>.`.
 */
export function buildFallbackActorPrompt(name: string, scenePrefix: string, participants: string): string {
  const own = ownCharacterBlock(name, participants);
  return [`You are playing ${name}.`, scenePrefix.trim(), own].filter((part) => part.length > 0).join('\n\n');
}

// The scores stage answers with one JSON object mapping character names to their scores.
// Tolerant of prose around the JSON, string numbers, and out-of-range values (clamped 1-10);
// unknown names are dropped rather than guessed.
export function parseSceneScores(rawText: string, names: string[]): Map<string, SceneScore> {
  const scores = new Map<string, SceneScore>();
  const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
  if (!jsonMatch) {
    return scores;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    return scores;
  }
  if (!parsed || typeof parsed !== 'object') {
    return scores;
  }
  const clamp = (value: unknown): number | undefined => {
    const num = typeof value === 'string' ? Number(value) : value;
    if (typeof num !== 'number' || Number.isNaN(num)) {
      return undefined;
    }
    return Math.min(10, Math.max(1, Math.round(num)));
  };
  Object.entries(parsed as Record<string, unknown>).forEach(([key, value]) => {
    const name = names.find((candidate) => candidate.toLowerCase() === key.trim().toLowerCase());
    if (!name || !value || typeof value !== 'object') {
      return;
    }
    const verdict = value as {
      memory?: unknown;
      action?: unknown;
      action_reason?: unknown;
      unfinished?: unknown;
      continue?: unknown;
      done?: unknown;
    };
    const memory = clamp(verdict.memory);
    const action = clamp(verdict.action);
    if (memory === undefined && action === undefined) {
      return;
    }
    const flag = (raw: unknown): boolean | undefined => {
      if (typeof raw === 'boolean') {
        return raw;
      }
      return typeof raw === 'string' ? raw.trim().toLowerCase() === 'true' : undefined;
    };
    scores.set(name, {
      memory: memory ?? 3,
      action: action ?? 1,
      action_reason: typeof verdict.action_reason === 'string' ? verdict.action_reason : undefined,
      unfinished: flag(verdict.unfinished),
      continue: clamp(verdict.continue),
      done: flag(verdict.done),
    });
  });
  return scores;
}

// The reviewer returns one `Name: line` per row; rows that don't start with a known
// speaker (commentary, headers) are discarded
function parseReviewedLines(rawText: string, speakerNames: string[]): DialogueLine[] {
  const lines: DialogueLine[] = [];
  // V-5b: delivered lines are numbered for the reviewer; the numbers may come back
  cleanupAIOutput(rawText.replace(/^\s*\d+[.)]\s+/gm, ''))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .forEach((line) => {
      const name = speakerNames.find((speaker) => new RegExp(`^${escapeRegExp(speaker)}\\s*:`, 'i').test(line));
      if (name) {
        // A voice tag ([laughs]) moves to ttsText; a bare tag is not a line
        const reviewed = splitVoiceTags({ speaker: name, text: extractSubtitle(line, speakerNames) });
        if (reviewed.text.length > 1) {
          lines.push(reviewed);
        }
      }
    });
  return lines;
}

// A voiceOnly line (sounds with no words) is heard, never read: it has no place in a memory
// row, a carried transcript, the next round or a conversation action
function toTranscript(lines: DialogueLine[]): string {
  return lines
    .filter((line) => !line.voiceOnly)
    .map((line) => `${line.speaker}: ${line.text}`)
    .join('\n');
}

// The voice performs `[moans]` rather than dropping it: ElevenLabs v3 / v4, on the user's own
// key or the Sentient Sims AI voice. Kokoro and the older Eleven models get every tag stripped,
// so a line of sounds alone would say nothing.
export function voiceReadsTags(settings: {
  ttsEnabled: boolean;
  ttsApiType: ApiType;
  elevenLabsTtsSettings: { model: string };
  sentientSimsAITtsSettings: { model: string };
}): boolean {
  if (!settings.ttsEnabled) {
    return false;
  }
  if (settings.ttsApiType === ApiType.ElevenLabs) {
    return supportsAudioTags(settings.elevenLabsTtsSettings.model);
  }
  // The hosted ElevenLabs voice is sent the tagged line too (useSentientSimsTTS lineRequest)
  const hostedModel = settings.sentientSimsAITtsSettings.model;
  return (
    settings.ttsApiType === ApiType.SentientSimsAI &&
    isElevenLabsSpeechModel(hostedModel) &&
    supportsAudioTags(hostedModel)
  );
}

export type DirectedGenerationOptions = {
  action?: string;
  continueScene?: boolean;
  // V-5a: which round of a self-continuing scene this is (1 = the opening beat) and the
  // lines the previous rounds already aired, so the continuation sees them before the
  // mod's POST /memories lands the transcript
  round?: number;
  carriedLines?: DialogueLine[];
  // Lean pipeline: each performer's <KNOWN_FACTS> as round 1 computed them, reused by every
  // later round so the actor's system prompt is identical across the scene (prefix cache)
  factsBySim?: Map<string, string>;
  // Identifies the whole conversation across its rounds. Minted on round 1 and carried
  // into every continuation, so the game can end all of it at once when the sims in it
  // walk apart or one leaves the lot (ScenePlaybackRegistry).
  sceneId?: string;
  // When the game gives up on the request this scene answers. Set on a request the game
  // is blocked on; a continuation round nobody is waiting on carries none.
  deadlineAt?: number;
  // Fires when the game ends the scene, cutting short whatever provider call is in flight
  signal?: AbortSignal;
  // A reaction the game fired (the cat watching the guitar): the lone actor's thought is
  // written as a monologue row and nothing is voiced or subtitled; no desire is armed
  silentThought?: boolean;
  // A chat beat opens with a line the player already typed: it drives the scene and seeds the
  // transcript the actors reply to, the sim who said it takes no actor turn, and it stays out
  // of the aired scene (the mod already showed it, and it rides along as the memory's action)
  playerLine?: DialogueLine;
  // What the playerLine's speaker IS, for speakers outside the player-voice personas
  // (e.g. Twitch 'Chat'). Overrides the persona flavor sentence.
  playerLineFlavor?: string;
  // Display-only speaker for the game (e.g. "Chat (viewer)"): decorates the scene-line
  // subtitle and the mod-bound memory copy; the model and the stored row see only
  // playerLine.speaker. Keep the first word identical to playerLine.speaker — the mod's
  // memories window sections on it, and its 30s subtitle dedupe compares full strings.
  playerLineDisplaySpeaker?: string;
  directorModel?: string;
  // Parallel to event.sentient_sims order
  actorModels?: (string | undefined)[];
  // Real game events return the memory to the mod, which saves it back via POST /memories
  // when the interaction completes; the scenario tester has no mod, so it saves directly
  saveMemory?: boolean;
  // Twitch !ask: the app speaks the viewer's typed question in a dedicated chat voice before
  // the sim's reply. spokenText is what is voiced ("nova asks: ..."); the in-game subtitle
  // still comes from the direct playerLine send, so the prepended TTS line is flagged
  // skipSceneLine. Continuations never set this (playerLine is cleared alongside it).
  speakPlayerLine?: { voiceId: string; spokenText: string };
  // A measurement, not a conversation (the self-knowledge battery): the reply joins no
  // thread and starts none
  standalone?: boolean;
  // The bench replaying a conversation: a reply's follow-through action is chosen but never
  // dispatched, and every verdict is reported here
  suggestActionsOnly?: boolean;
  onConversationAction?: (result: { simId: string; acted: boolean; action?: string; target?: string }) => void;
  // A Wicked Whims patter round (WickedWhimsPatter): the same animation a little later,
  // carried beat + the patter line, and only `speakerIds` take an actor turn. Everyone else stays
  // in the scene (the prompt, monologueOnly), so a lone speaker is still not a THINK call.
  patter?: boolean;
  speakerIds?: string[];
};

// What the queue knows about a request the game is blocked on: when it reached the queue
export type InteractionRequestContext = {
  arrivedAt?: number;
  // The mod says the game's reaction system fired this event: one silent thought, no scene
  reaction?: boolean;
};

type RequestDeadline = {
  deadlineAt?: number;
  reaction?: boolean;
};

// Which pipeline stage a one-shot call is, and how it can be cut short: the scene's stop
// signal, and the time the game gives up on the request it serves
export type OneShotOptions = {
  stageId?: StageId;
  // The Sim whose spoken line this is; a Sim pinned to a provider config goes there
  simId?: string;
  // Usage purpose when the action type does not say enough (sim vs location description)
  purpose?: string;
  signal?: AbortSignal;
  deadlineAt?: number;
  images?: MessageImage[];
  // The player pressed a button and sees the result, so it is left out of provider health
  interactive?: boolean;
};

export type DeferredInteractionResult = {
  result: InteractionEventResult;
  play: () => void;
};

type PlaybackOptions = {
  deferPlayback?: boolean;
  onPlaybackReady?: (play: () => void) => void;
  // Speak the whole output as this speaker. First-person generations (wants) have no
  // `Name:` prefix, so without this the dialogue parser falls back to Narrator and TTS
  // loses the sim's cast/pinned voice.
  ttsSpeaker?: string;
  // Stream the output to the game as paced scene lines (subtitle per line, timed to
  // playback) instead of suppressing it with the unpaced memory block — for solo
  // player-directed generations that should still show on screen.
  pacedSubtitles?: boolean;
  // Nothing is voiced: the actor cannot speak (util/speechCapability), so the output is
  // kept as text only
  silent?: boolean;
  // V-2: play this scene next (front of the renderer's scene queue) — the reply to
  // something the player just said
  priority?: boolean;
};

export type ResolvedInteractionPreAction =
  | { preAction: string; result?: never }
  | { preAction?: never; result: InteractionEventResult };

function once(callback: () => void): () => void {
  let called = false;
  return () => {
    if (!called) {
      called = true;
      callback();
    }
  };
}

// FLOODGATES EXPERIMENT: a group social keeps every member of the conversation as a
// performer (a three-sim discussion plays as a three-sim scene) instead of narrowing to
// an actor+partner pair. Beyond the cap, the in-game actor keeps the first slot
// (pre-actions attribute the interaction to them), the player sim is always kept, and
// the rest fill randomly. Relationships are trimmed to the kept set — the event carries
// pairwise bits for the whole group, and bits referencing sims outside the event crash
// formatSims' lookup.
export const MAX_SCENE_PERFORMERS = 8;

export function toPrimaryInteractionEvent<T extends SSEvent>(event: T): T {
  if (event.sentient_sims.length <= MAX_SCENE_PERFORMERS) {
    return event;
  }
  const [actor, ...others] = event.sentient_sims;
  const playerSim = actor.is_player_sim ? undefined : others.find((sim) => sim.is_player_sim);
  const kept = [actor, ...(playerSim ? [playerSim] : [])];
  const pool = others.filter((sim) => sim !== playerSim);
  while (kept.length < MAX_SCENE_PERFORMERS && pool.length > 0) {
    kept.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  const keptIds = new Set(kept.map((sim) => sim.sim_id));
  return {
    ...event,
    sentient_sims: kept,
    relationships: {
      ...event.relationships,
      relationship_bits: (event.relationships?.relationship_bits ?? []).filter(
        (bit) => keptIds.has(bit.sim_one_id) && keptIds.has(bit.sim_two_id),
      ),
    },
  };
}

export function formatPreviouslyInScene(memories: Array<{ role: string; content: string }>): string {
  return memories
    .map((memory, index) => {
      const previous = memories[index - 1];
      const separator = index > 0 && previous.role === 'assistant' && memory.role === 'user' ? '\n' : '';
      return `${separator}${memory.content}`;
    })
    .join('\n');
}

function getInputFormatters(apiType: ApiType): InputFormatter[] {
  if (apiType === ApiType.CustomAI || apiType === ApiType.KoboldAI) {
    return [new MythoMaxFormatter()];
  }

  if (apiType === ApiType.NovelAI) {
    return [new NovelAIFormatter()];
  }

  return [new DefaultFormatter()];
}

// N-1: one clause per valence, appended to the scene action so the director and the
// actors play the beat in the register the game meant
export function valenceFraming(valence: string | undefined): string | undefined {
  switch (valence) {
    case 'negative':
      return 'This is a HOSTILE beat: it lands as genuinely unfriendly, hurtful or angry — never warm, never a joke between friends.';
    case 'romance':
      return 'This is a ROMANTIC beat: play the attraction and the charge between them.';
    case 'positive':
      return undefined;
    default:
      return undefined;
  }
}

export class AIService {
  private readonly ctx: ApiContext;

  private readonly thoughtsAloud = new RecentThoughts();

  // What each Sim has said to themself during a solo Wicked Whims act
  private readonly soloActThoughts = new RecentThoughts();

  constructor(ctx: ApiContext) {
    this.ctx = ctx;
  }

  async generate(promptRequest: OpenAICompatibleRequest) {
    const providerConfig = this.ctx.providerConfigs.getConfigForAction(AIActionType.GENERATE);
    return this.ctx.aiExchangeLog.runLabeled('Chat Tab Generation', AIActionType.GENERATE, () =>
      this.ctx.getGenerationService(providerConfig.apiType).sentientSimsGenerate({
        ...promptRequest,
        model: promptRequest.model ?? providerConfig.model,
        apiType: promptRequest.apiType ?? providerConfig.apiType,
        reasoningEffort: promptRequest.reasoningEffort ?? providerConfig.reasoningEffort,
        purpose: promptRequest.purpose ?? AIActionType.GENERATE,
      }),
    );
  }

  // Logs one LLM stage of a pipeline (prompt + output) to the console/log so the whole
  // directed pipeline can be followed live in the npm dev console.
  private logExchange(exchange: LLMExchange) {
    const prompt = exchange.request.messages.map((message) => `[${message.role}]\n${message.content}`).join('\n\n');
    log.info(
      `[Pipeline] === ${exchange.label} ===\n--- PROMPT ---\n${prompt}\n--- OUTPUT ---\n${exchange.responseText}\n=== end ${exchange.label} ===`,
    );
  }

  // Keeps the pipeline that produced a memory (prompts, director's direction, reviewer
  // before/after) available to the dev-mode Memories UI. Best-effort — a failure here must
  // never break generation.
  private recordTrace(contents: (string | undefined)[], trace: MemoryTrace) {
    try {
      this.ctx.ext.trace?.recordPending(contents, trace);
    } catch (err) {
      log.error('Failed to record memory trace', err);
    }
  }

  // Detects a location change and, if the player travelled, reflects on the scene that just
  // ended before the new scene's first generation runs.
  private async handleSceneBoundary(event: SSEvent) {
    const { boundary, previousScene } = this.ctx.sceneService.checkSceneBoundary(event);
    if (boundary && previousScene) {
      // A new location: no conversation thread with the player survives the move. (Inside
      // the branch — the first cut closed every thread on every event, live 2026-09-21.)
      try {
        this.ctx.playerConversations.closeAll('scene_boundary');
      } catch (error) {
        log.debug(`[Conversation] could not close threads at the scene boundary: ${String(error)}`);
      }
      // The event driving this boundary belongs to the NEW location — as do any other prefetches
      // already queued there — so only pending work from other (old) locations is flushed.
      this.ctx.generationQueue.flushToFallback(event.environment.location_id);
      // A conversation belongs to the lot it was held on. The mod says so too when the
      // zone unloads, but that message can be lost to a websocket reconnect mid-travel,
      // and dialogue from the old lot playing over the new one is exactly what this is for.
      this.ctx.scenePlayback.stopAll('zone_unload');
      // Nor does a beat from the old lot count as a repeat on the new one
      this.ctx.sceneRepeatGuard.reset();
      // The traveller is the player's sim — the reflection is their private recollection
      const traveller = event.sentient_sims.find((sentientSim) => sentientSim.is_player_sim);
      await this.runSceneReflection(
        previousScene,
        traveller ? { simId: traveller.sim_id, simName: traveller.name } : undefined,
        'travel',
      );
    }
  }

  // At a scene boundary the sim writes a short diary entry about the stretch that just ended:
  // what happened, how they feel about it now, and the people they spent it with — framed as
  // end-of-day before sleep, or "before I left" on a travel boundary. First person from the
  // pov sim's perspective and owner-stamped to them, exactly like monologue/thought rows
  // (observed live 2026-08-09: with no identity anchor the model wrote a floating observer's
  // review — Marisol's own reflection said "Interacting with Marisol Vega felt natural").
  // Stored tagged event_type='reflection', so it surfaces in the Memories UI and feeds future
  // prompts via the <PAST_REFLECTIONS> block. Best-effort: any failure is logged and swallowed.
  // With the autonomy tier the sleep diary also plans tomorrow (ext.sleepPlanner).
  async runSceneReflection(
    previousScene: SceneState,
    pov?: { simId: string; simName: string },
    boundary?: 'sleep' | 'travel',
    sleepClock?: { hour?: number; absolute_day?: number },
  ) {
    try {
      // J8: no diary below CHILD. An infant travelling with the household (or napping,
      // via the sleep boundary) was handed a first-person entry about an evening it
      // cannot narrate, and that entry came back as <PAST_REFLECTIONS> (the 2026-09-04
      // playtest handoff, cause 8). Checked before the memory query, which is the expensive part.
      const stage = pov ? lifeStageOf(this.ctx, pov.simId) : undefined;
      if (pov && isBelowChild(stage)) {
        log.info(`[Reflection] ${pov.simName} is ${stage}; no diary below child`);
        return;
      }
      const sceneMemories = this.ctx.memoryRepository.getSceneMemories(
        previousScene.locationId,
        previousScene.startedAt,
      );
      // A quick hop through a lot (or a nap right after arriving) isn't a scene worth
      // reflecting on — travel-heavy play was firing reflections back to back. Travel
      // boundaries need a scene with some substance to it; the sleep boundary keeps the
      // low bar because the same call sets tomorrow's goals, and a skipped plan costs
      // more than a thin diary entry does.
      const minSceneMemories = boundary === 'sleep' && pov ? 2 : 4;
      if (sceneMemories.length < minSceneMemories) {
        log.info(
          `[Reflection] Scene ${previousScene.sceneId} had ${sceneMemories.length} memories ` +
            `(needs ${minSceneMemories}), skipping reflection` +
            (boundary === 'sleep' ? ' (sleep-path daily plan skipped too; the lazy planner covers it)' : ''),
        );
        return;
      }

      const location = this.ctx.locationRepository.getLocation({ id: previousScene.locationId });
      const participantIds = this.ctx.memoryRepository.getSceneParticipantIds(
        previousScene.locationId,
        previousScene.startedAt,
      );
      // The diary is first-person: writing one in the name of a sim who was not in the
      // scene puts a durable memory of an evening they never attended in their head, and
      // it WILL be retrieved as context on their next tick. Live 2026-08-16: Ariel, at
      // home and not even instanced, was handed a diary of Mackenzie's night at the bar
      // ("Talking with Jalen was easy...") because her sleep boundary fired while the
      // app's active scene was still the bar's. A pov who owns no memory in the scene is
      // not the reflecting mind — drop the reflection rather than misattribute it (the
      // sim's next boundary writes a real one; the lazy planner covers the plan side).
      if (pov && !participantIds.includes(pov.simId)) {
        log.warn(
          `[Reflection] ${pov.simName} was not in scene ${previousScene.sceneId} at ` +
            `location ${previousScene.locationId}; skipping the diary rather than attributing it to them`,
        );
        return;
      }
      const names = this.ctx.participantRepository.getParticipantNames(participantIds);
      // The reflecting sim doesn't get a sentence about "interacting with" themself
      const others = pov ? names.filter((name) => name !== pov.simName) : names;
      const namesList = others.length > 0 ? others.join(', ') : 'the people present';

      const transcript = this.ctx.promptBuilder
        .groupMemories(this.diaryTranscriptRows(sceneMemories, pov?.simId, stage))
        .map((message) => message.content)
        .join('\n');

      // What the sim actually knows, so a diary cannot invent a sibling. Only the pov
      // sim has a point of view to recall from; a povless reflection stays as it was.
      // The try/catch is the guard: a context without a fact store (tests, the bench
      // harness) throws here, and a diary written without facts beats no diary at all.
      let factsBlock = '';
      try {
        factsBlock = pov ? this.ctx.semanticMemory.recall(pov.simId, { mentionedSimIds: participantIds }) : '';
      } catch {
        factsBlock = '';
      }
      const reflectionContext = {
        identity: pov
          ? `You are ${pov.simName}. ${
              factsBlock
                ? `
${factsBlock}
`
                : ''
            }`
          : '',
        boundary,
        locationName: location.name,
        namesList,
        hasOthers: others.length > 0,
      };

      // The nightly planner (autonomy) rides the sleep diary when there is a plan to make
      const plan = boundary === 'sleep' && pov ? this.ctx.ext.sleepPlanner?.prepare(pov, sleepClock) : undefined;
      const systemPrompt = plan ? plan.systemPrompt(reflectionContext) : buildDiaryOnlySystemPrompt(reflectionContext);

      const reflection = await this.runOneShot(
        plan ? 'Scene Reflection + Daily Plan' : 'Scene Reflection',
        systemPrompt,
        transcript,
        plan ? 900 : 160,
        undefined,
        plan ? AIActionType.DAILY_PLAN : AIActionType.REFLECTION,
        undefined,
        { stageId: plan ? StageId.CONSOLIDATION_PLAN : StageId.CONSOLIDATION_REFLECT },
      );
      this.logExchange(reflection.exchange);

      let text = cleanupAIOutput(reflection.text);
      if (plan) {
        // The diary out of the combined reply; the plan itself is the planner's to keep
        text = cleanupAIOutput(plan.accept(reflection.text));
      }
      this.recordTrace([text], {
        pipeline: 'scene_reflection',
        exchanges: [reflection.exchange],
      });

      // Tier-0 (F5): a diary must be prose. Every known path already strips the planner
      // JSON, so a violation here means a new one appeared — repair it, and if the repair
      // cannot produce prose either, store nothing rather than poisoning <PAST_REFLECTIONS>
      // at this lot forever.
      const proseViolation = assertDiaryIsProse(text);
      if (proseViolation) {
        log.error(`[Tier0] diary_is_prose failed for scene ${previousScene.sceneId}: ${proseViolation.detail}`);
        text = cleanupAIOutput(repairDiary(text));
        const stillBroken = assertDiaryIsProse(text);
        if (stillBroken) {
          log.error(`[Tier0] diary could not be repaired (${stillBroken.detail}); dropping the reflection`);
          return;
        }
      }

      if (text.length <= 1) {
        log.error(`[Reflection] Empty reflection produced for scene ${previousScene.sceneId}`);
        return;
      }

      const reflectionMemory: MemoryEntity = {
        // Name-prefixed like monologue rows ("<Name> (thinking): ...") so the first-person
        // prose stays attributed when it lands in shared blocks like <PAST_REFLECTIONS>
        content: pov ? `${pov.simName} (diary): ${text}` : text,
        location_id: previousScene.locationId,
        event_type: 'reflection',
      };
      const participants: ParticipantDTO[] = participantIds.map((id) => ({ id }));
      // Reflections are internal monologue for retrieval/prompting; notifyMod false keeps
      // the whole reflection prose from being pushed to the mod as one giant subtitle block
      // Owner-stamped: first-person "I" prose must never surface as another sim's own memory.
      this.ctx.memoryRepository.createMemory(
        { memory: reflectionMemory, participants, index: pov ? { owner: pov.simId } : undefined },
        { notifyMod: false },
      );
      log.info(`[Reflection] Saved reflection for scene ${previousScene.sceneId}: ${text}`);
    } catch (err) {
      log.error(`[Reflection] Failed to generate reflection for scene ${previousScene.sceneId}`, err);
    }
  }

  async generateImage(request: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    const providerConfig = this.ctx.imageProviderConfigs.getResolvedConfig(request.configId);
    log.debug(
      `Using image provider config: ${providerConfig.name} (${providerConfig.apiType}${providerConfig.model ? `, ${providerConfig.model}` : ''})`,
    );
    const response = await this.ctx.getImageGenerationService(providerConfig.apiType).generateImage({
      ...request,
      model: request.model ?? providerConfig.model,
    });
    if (request.format !== 'dds') {
      return response;
    }
    const png = Buffer.from(response.imageBase64, 'base64');
    const textureInstanceId = this.storePaintingRecord(request, png);
    const dds = await pngToPaintingDds(png);
    return { ...response, imageBase64: dds.toString('base64'), textureInstanceId };
  }

  // The painting row is the master copy of the artwork; the mod's loose DDS
  // file is only a cache rebuilt from it. Failing to store the record (no
  // save database loaded) downgrades to the old session-only texture instead
  // of failing the generation: without an id the mod allocates a random one.
  private storePaintingRecord(request: ImageGenerationRequest, png: Buffer): string | undefined {
    try {
      const painting = this.ctx.paintingRepository.createPainting({
        prompt: request.prompt,
        image: png,
        metadata: request.metadata === undefined ? undefined : JSON.stringify(request.metadata),
      });
      log.debug(`Stored painting ${painting.uuid} with texture instance id ${painting.instance_id}`);
      return painting.instance_id;
    } catch (err) {
      log.error('Unable to store painting record, texture will be session-only', err);
      return undefined;
    }
  }

  async interactionEvent(
    event: InteractionEvents,
    request: InteractionRequestContext = {},
  ): Promise<InteractionEventResult> {
    const deadline: RequestDeadline = {
      deadlineAt: request.arrivedAt === undefined ? undefined : request.arrivedAt + interactionDeadlineMs,
      reaction: request.reaction,
    };
    if (deadline.deadlineAt !== undefined && deadline.deadlineAt - Date.now() < minimumGenerationMs) {
      // The mod has given up on this request, or will before any generation lands
      const waitedSeconds = Math.round((Date.now() - (request.arrivedAt ?? Date.now())) / 1000);
      log.warn(`[Queue] ${event.event_type} waited ${waitedSeconds}s in the queue; too late to answer it, skipping`);
      return { status: InteractionEventStatus.NOOP };
    }
    await this.handleSceneBoundary(event);

    switch (event.event_type) {
      case SSEventType.DO_SOMETHING:
        return this.handleDoSomething(event as DoSomethingInteractionEvent, deadline);
      case SSEventType.CHAT:
        return this.handleChat(event as ChatInteractionEvent, deadline);
      case SSEventType.CHAT_CONTINUE:
        return this.handleChatContinue(event, deadline);
      case SSEventType.INTERACTION:
        return this.handleInteraction(event as InteractionEvent, deadline);
      case SSEventType.WICKED_WHIMS:
        return this.handleWickedWhims(event as WWInteractionEvent, deadline);
      case SSEventType.WANTS:
        return this.handleWants(event);
      case SSEventType.CONTINUE:
        return this.handleContinue(event, deadline);
      case SSEventType.INTERACTION_MAPPING:
        return this.handleInteractionMapping(event as InteractionMappingEvent);
      default:
        return { status: InteractionEventStatus.NOOP };
    }
  }

  // gateEvent is the un-narrowed event: a group social narrowed to an NPC-NPC pair still
  // belongs to the player's conversation, so player-sim eligibility is judged on the group
  async resolveInteractionPreAction(
    event: InteractionEvent,
    gateEvent: SSEvent = event,
  ): Promise<ResolvedInteractionPreAction> {
    let description: InteractionDescription | undefined;
    if (event.testing_action) {
      description = {
        pre_actions: [event.testing_action],
      };
    } else {
      description = await this.ctx.interactions.getInteractionDescription(event.interaction_name);
    }

    if (description?.ignored === true) {
      return { result: { status: InteractionEventStatus.IGNORED } };
    }

    const hasPlayerSim = containsPlayerSim(gateEvent);
    if (!hasPlayerSim && !description?.always_run) {
      return { result: { status: InteractionEventStatus.NOT_PLAYER_SIM } };
    }

    if (!description) {
      // N-3: a weak-but-true line beats a contentless scene (the "popup/code glitch"
      // hallucination class). Junk tunings come back ignored; the name is logged so
      // the mapping browser work stays greppable.
      const synthesized = synthesizeInteractionDescription(
        event.interaction_name,
        event.sentient_sims.length,
        event.interaction_display_name,
        event.interaction_display_name_template,
      );
      if (synthesized?.ignored) {
        log.debug(`[PreAction] unmapped '${event.interaction_name}' looks like scaffolding; ignored`);
        return { result: { status: InteractionEventStatus.IGNORED } };
      }
      if (synthesized?.pre_actions) {
        log.info(`[PreAction] UNMAPPED '${event.interaction_name}' -> synthesized "${synthesized.pre_actions[0]}"`);
        // So it can be found and given real text in the mapping browser
        this.ctx.interactionRepository.recordUnmappedInteraction(
          event.interaction_name,
          event.interaction_display_name,
          synthesized.pre_actions[0],
        );
        this.offerStandInMapping(event, synthesized.pre_actions[0]);
        description = synthesized;
      } else {
        return { result: { status: InteractionEventStatus.UNMAPPED_INTERACTION } };
      }
    }

    if (description.pre_actions) {
      const preAction = getRandomItem(description.pre_actions);
      const location = this.ctx.locationRepository.getLocation({ id: event.environment.location_id });
      const rendered = formatAction(preAction, event.sentient_sims, location);
      if (isDegeneratePreAction(rendered, preAction)) {
        // A truncated fragment as the user turn makes the model improvise ("looks like
        // your message got cut off") and that improvisation becomes a permanent memory —
        // safer to skip generation entirely and surface the broken mapping in the log
        log.warn(
          `[PreAction] Degenerate pre_action for '${event.interaction_name}': "${rendered}" — treating as unmapped`,
        );
        return { result: { status: InteractionEventStatus.UNMAPPED_INTERACTION } };
      }
      return { preAction: rendered };
    }

    return { result: { status: InteractionEventStatus.NOOP } };
  }

  createInteractionPreActionFallback(event: InteractionEvent, preAction: string): InteractionEventResult {
    const memory: MemoryEntity = {
      location_id: event.environment.location_id,
      event_type: event.event_type,
      interaction_name: event.interaction_name,
      pre_action: preAction,
    };
    return {
      status: InteractionEventStatus.GENERATED,
      text: preAction,
      memory,
    };
  }

  async handleInteraction(event: InteractionEvent, deadline: RequestDeadline = {}) {
    const primaryEvent = toPrimaryInteractionEvent(event);
    const resolved = await this.resolveInteractionPreAction(primaryEvent, event);
    if (resolved.result) {
      return resolved.result;
    }
    if (deadline.reaction && primaryEvent.sentient_sims.length > 0 && this.ctx.settings.directedScenesEnabled) {
      // The game's reaction system, not a Sim's choice (the cat watching the guitar): the
      // actor alone thinks one silent thought over the full cast's pre-action. No scene, no
      // voice; SceneRepeatGuard makes it one per cooldown (handoff SCENE-REPEATS 2b).
      const [actor] = primaryEvent.sentient_sims;
      const soloEvent: InteractionEvent = {
        ...primaryEvent,
        sentient_sims: [actor],
        // Bits between sims outside the cast crash formatSims' lookup
        relationships: { ...primaryEvent.relationships, relationship_bits: [] },
      };
      return this.runDirectedGeneration(soloEvent, {
        action: resolved.preAction,
        deadlineAt: deadline.deadlineAt,
        silentThought: true,
      });
    }
    // Directed scenes: pairs play dialogue + monologue, a lone sim gets a monologue-only
    // beat. With the setting off, the single-pass narrator.
    if (this.ctx.settings.directedScenesEnabled) {
      return this.runDirectedGeneration(primaryEvent, { action: resolved.preAction, deadlineAt: deadline.deadlineAt });
    }
    return this.runGeneration(primaryEvent, {
      preAction: resolved.preAction,
      prePreAction: 'At {location} ({location_type}), {postures},',
    });
  }

  async interactionEventDeferred(
    event: InteractionEvent,
    options: { preAction: string },
  ): Promise<DeferredInteractionResult> {
    const primaryEvent = toPrimaryInteractionEvent(event);
    // Boundary detection intentionally still happens at generation start. A prefetch cancelled
    // later may already have reflected on the previous scene, which is harmless and keeps scene
    // state coherent.
    await this.handleSceneBoundary(primaryEvent);
    let play = () => {};
    const playbackOptions: PlaybackOptions = {
      deferPlayback: true,
      onPlaybackReady: (ready) => {
        play = ready;
      },
    };
    const result = this.ctx.settings.directedScenesEnabled
      ? await this.runDirectedGeneration(primaryEvent, { action: options.preAction }, playbackOptions)
      : await this.runGeneration(
          primaryEvent,
          {
            preAction: options.preAction,
            prePreAction: 'At {location} ({location_type}), {postures},',
            purpose: 'interaction_prefetch',
          },
          playbackOptions,
        );
    return {
      result,
      play: once(() => {
        play();
      }),
    };
  }

  // A directed scene needs several AI round trips, so it has more ways to fail than the
  // single-call classic path; callers treat any failure as "fall back to classic"
  private async tryDirectedGeneration(
    event: SSEvent,
    options: DirectedGenerationOptions,
    playbackOptions: PlaybackOptions = {},
  ): Promise<InteractionEventResult | undefined> {
    try {
      return await this.runDirectedGeneration(event, options, playbackOptions);
    } catch (err) {
      log.error('Directed scene generation failed, falling back to classic generation', err);
      return undefined;
    }
  }

  async handleContinue(event: ContinueInteractionEvent, deadline: RequestDeadline = {}) {
    // Group continues keep the full performer set (capped) like fresh interactions do
    const primaryEvent = toPrimaryInteractionEvent(event);
    if (this.ctx.settings.directedScenesEnabled && primaryEvent.sentient_sims.length >= 1) {
      // Directed continue needs prior memories to pick up from; fall through when there are none
      const directed = await this.tryDirectedGeneration(primaryEvent, {
        continueScene: true,
        deadlineAt: deadline.deadlineAt,
      });
      if (directed?.status === InteractionEventStatus.GENERATED) {
        return directed;
      }
    }

    let result = await this.runGeneration(primaryEvent, { continue: true });
    if (!result.text) {
      result = await this.runGeneration(primaryEvent, {
        continue: true,
        preAssistantPreResponse: ' ',
      });
    }
    return result;
  }

  async handleWants(event: WantsInteractionEvent) {
    const randomAction = defaultWantsPrefixes[Math.floor(Math.random() * defaultWantsPrefixes.length)];
    return this.runGeneration(
      event,
      {
        preAction: defaultWantsPrompt,
        preAssistantPreResponse: `{actor.0}:`,
        assistantPreResponse: randomAction,
        promptHistoryMode: PromptHistoryMode.NO_USER_HISTORY,
      },
      {
        // Wants are the actor's own first-person voice — speak them as the actor so the
        // sim's cast/pinned ElevenLabs voice is used instead of the global default
        ttsSpeaker: event.sentient_sims[0]?.name,
        silent: event.sentient_sims.length > 0 && !canSpeak(this.ctx, event.sentient_sims[0]),
      },
    );
  }

  async handleWickedWhims(event: WWInteractionEvent, deadline: RequestDeadline = {}) {
    const animationKey = `${event.animation_author}:${event.animation_identifier}`;
    if (event.ww_event_type === WWEventType.ENDED) {
      // The act is over: no scene, only the patter stopping (AIController tells it first; this
      // is idempotent and covers a caller that comes straight here)
      this.ctx.wwPatter.wwEvent(event);
      return { status: InteractionEventStatus.NOOP };
    }
    if (this.ctx.wwPatter.isLate(event)) {
      // The act ended while this animation waited its turn: nothing is said about it
      log.info(`[WickedWhims] ${animationKey} skipped: its act has ended`);
      return { status: InteractionEventStatus.NOOP };
    }
    if (!this.ctx.animations.isNsfwEnabled()) {
      log.info(`[WickedWhims] ${event.ww_event_type} skipped: NSFW is off for an OpenAI stage`);
      return { status: InteractionEventStatus.NSFW_DISABLED };
    }

    if (!containsPlayerSim(event)) {
      log.info(`[WickedWhims] ${event.ww_event_type} skipped: no player sim in it`);
      return { status: InteractionEventStatus.NOOP };
    }

    let preAction;
    // Set when the animation has no mapping text and the player maps animations: the mod
    // shows its "Help Map Animation" notice next to the scene
    let unmappedAnimation = false;

    const animation = await this.ctx.animations.getAnimation(event.animation_author, event.animation_identifier);

    if (event.ww_event_type === WWEventType.ASKING) {
      preAction = '{actor.0} is asking {actor.1} if they want to go have sex';
    } else if (event.ww_event_type === WWEventType.STARTING) {
      preAction = "{actor.0} is taking {actor.1}'s hand and leading them to start {sex_category} {sex_location}.";
      if (event.sentient_sims.length === 1) {
        // Never the category words: a solo "handjob" read "giving a handjob", to somebody
        preAction = '{actor.0} is walking to start pleasuring themselves {sex_location}.';
      }
    } else if (event.ww_event_type === WWEventType.ACTIVE) {
      if (event.testing_action) {
        preAction = event.testing_action;
        // An online row can arrive with no act at all
      } else if (animation && typeof (animation.act as unknown) === 'string' && animation.act.trim()) {
        preAction = animation.act;
      } else {
        // No mapping text: the act and the place stand in, as a synthesized line does for
        // an unmapped interaction
        preAction = describeUnmappedAct(
          event.sentient_sims.map((sim) => sim.name),
          event.sex_category,
          event.sex_location,
        );
        unmappedAnimation = this.ctx.animations.isAnimationMappingEnabled();
        log.info(`[WickedWhims] unmapped animation ${animationKey} "${event.animation_name}"; playing "${preAction}"`);
      }
    } else {
      if (animation?.act) {
        event.animation_name = animation.name;
        event.testing_action = animation.act;
      }
      notifyMapAnimation(event);
      return { status: InteractionEventStatus.MAPPING_ANIMATION };
    }

    // Director, actors, reviewer and scores like every other scene; the intimate-act rules
    // (performers only, no facts, the output guard, no continuation) apply inside
    const result = await this.runDirectedGeneration(event, {
      action: preAction,
      deadlineAt: deadline.deadlineAt,
    });
    if (result.status !== InteractionEventStatus.GENERATED) {
      log.info(`[WickedWhims] ${event.ww_event_type} ${animationKey}: no scene (${result.status})`);
    }
    return unmappedAnimation ? { ...result, unmapped_animation: true } : result;
  }

  async handleDoSomething(doSomethingEvent: DoSomethingInteractionEvent, deadline: RequestDeadline = {}) {
    if (this.ctx.settings.directedScenesEnabled) {
      // Solo Do Something plays as a monologue-only directed beat: the player sees the
      // sim's thought via the memory display instead of narrator prose
      const directed = await this.tryDirectedGeneration(doSomethingEvent, {
        action: doSomethingEvent.action,
        deadlineAt: deadline.deadlineAt,
      });
      if (directed?.status === InteractionEventStatus.GENERATED) {
        return directed;
      }
    }
    return this.runGeneration(
      doSomethingEvent,
      {
        action: doSomethingEvent.action,
        prePreAction: 'At {location} ({location_type}), {postures},',
      },
      {
        // The player asked for this on their own sim and is watching for the result —
        // stream it as paced subtitles rather than a suppressed memory block
        pacedSubtitles: true,
      },
    );
  }

  async handleChat(chatEvent: ChatInteractionEvent, deadline: RequestDeadline = {}) {
    const primaryEvent = toPrimaryInteractionEvent(chatEvent);
    // sentient_sims[0] is the sim the player typed as — the legacy completion prompt encoded
    // the same assumption as '{actor.0}:' speaking and '{actor.1}:' replying
    const spoken = chatEvent.action.trim();
    if (this.ctx.settings.directedScenesEnabled && primaryEvent.sentient_sims.length >= 2 && spoken.length > 0) {
      // V-2 applies here too: the player just spoke (as their sim) and is waiting on the
      // answer — on a busy lot it otherwise queues behind autonomous scenes (live
      // 2026-08-17: 15s from generated to voiced)
      const directed = await this.tryDirectedGeneration(
        primaryEvent,
        {
          // action only feeds memory retrieval here; playerLine drives the scene itself
          action: chatEvent.action,
          playerLine: { speaker: primaryEvent.sentient_sims[0].name, text: spoken },
          deadlineAt: deadline.deadlineAt,
        },
        { priority: true },
      );
      if (directed?.status === InteractionEventStatus.GENERATED) {
        return directed;
      }
    }
    if (this.ctx.settings.directedScenesEnabled && primaryEvent.sentient_sims.length === 1 && spoken.length > 0) {
      // Solo voice chat: nobody else can hear, so the player speaks directly TO their
      // sim as The Voice. The non-sim speaker keeps the directed pipeline in dialogue
      // mode (a playerLine suppresses monologue-only), the sim answers aloud, and the
      // exchange persists only as the sim's memory — no game social is staged.
      // V-3: the persona decides who is speaking (label must match the mod's speaker —
      // pushed via update_setting), and V-2 replies to the player play next, not fourth
      return this.runDirectedGeneration(
        primaryEvent,
        {
          playerLine: { speaker: this.ctx.settings.playerSpeakerName, text: spoken },
          deadlineAt: deadline.deadlineAt,
        },
        { priority: true },
      );
    }
    return this.runGeneration(chatEvent, {
      action: chatEvent.action,
      prePreAction: '{actor.0}:',
      preAssistantPreResponse: '{actor.1}:',
      stopTokens: ['{actor.0}:', '{actor.1}:'],
    });
  }

  async handleChatContinue(chatContinueEvent: ChatContinueInteractionEvent, deadline: RequestDeadline = {}) {
    const primaryEvent = toPrimaryInteractionEvent(chatContinueEvent);
    // Continue inside an open conversation thread with the player: the sim keeps talking
    // to the player (who said nothing new) or wraps up — never the two sims talking on to
    // each other over the player's head
    const speakerSim = primaryEvent.sentient_sims[0];
    const others = primaryEvent.sentient_sims.slice(1);
    const openThread = this.openConversation(
      others.map((sim) => sim.sim_id),
      speakerSim.name,
    );
    if (openThread && openThread.lines.length > 0) {
      return this.runDirectedGeneration(
        primaryEvent,
        {
          continueScene: true,
          playerLine: { speaker: speakerSim.name, text: '' },
          sceneId: openThread.sceneId,
          deadlineAt: deadline.deadlineAt,
        },
        { priority: true },
      );
    }
    if (this.ctx.settings.directedScenesEnabled && primaryEvent.sentient_sims.length >= 2) {
      // Directed continue needs prior memories to pick up from; fall through when there are none
      const directed = await this.tryDirectedGeneration(primaryEvent, {
        continueScene: true,
        deadlineAt: deadline.deadlineAt,
      });
      if (directed?.status === InteractionEventStatus.GENERATED) {
        return directed;
      }
    }
    return this.runGeneration(chatContinueEvent, {
      preAssistantPreResponse: '{actor.1}:',
      stopTokens: ['{actor.0}:', '{actor.1}:'],
    });
  }

  async runGeneration(
    event: InteractionEvents,
    options: GenerationOptions = {},
    playbackOptions: PlaybackOptions = {},
  ): Promise<InteractionEventResult> {
    // Service NPCs arrive named "Sim <id>"; the alias table gives them their real name
    // so prompts and transcripts never call the Grim Reaper "Sim"
    event.sentient_sims = applySimAliasNames(event.sentient_sims);
    const providerConfig = this.ctx.providerConfigs.getConfigForAction(actionTypeForEvent(event.event_type));
    log.debug(
      `Using provider config for ${event.event_type}: ${providerConfig.name} (${providerConfig.apiType}${providerConfig.model ? `, ${providerConfig.model}` : ''})`,
    );

    const promptOptions: PromptRequestBuilderOptions = {
      action: options.action,
      sexCategoryType: options.sexCategoryType,
      sexLocationType: options.sexLocationType,
      preAssistantPreResponse: options.preAssistantPreResponse,
      assistantPreResponse: options.assistantPreResponse,
      preAction: options.preAction,
      prePreAction: options.prePreAction,
      stopTokens: options.stopTokens,
      apiType: providerConfig.apiType,
      modelSettings: await this.modelSettingsFor(providerConfig),
      continue: options.continue,
      promptHistoryMode: options.promptHistoryMode,
      maxResponseTokens: options.maxResponseTokens,
    };

    let promptRequest = await this.ctx.promptBuilder.buildPromptRequest(event, promptOptions);
    // Speech switched off for pets and infants: the narrator never gives them a line
    const silentNames = event.sentient_sims.filter((sim) => !canSpeak(this.ctx, sim)).map((sim) => sim.name);
    if (silentNames.length > 0) {
      promptRequest.systemPrompt = `${promptRequest.systemPrompt}\n${silentNames.join(' and ')} cannot speak: never write a spoken line for ${
        silentNames.length === 1 ? 'this character' : 'these characters'
      }, only what they do and feel.`;
    }

    // save memory before any model specific formatting
    const newMemory: MemoryEntity = {
      location_id: event.environment.location_id,
      event_type: event.event_type,
    };
    if (promptRequest.preAction) {
      newMemory.pre_action = promptRequest.preAction;
    }
    if (promptRequest.action) {
      newMemory.action = promptRequest.action;
    }

    if ('interaction_name' in event) {
      newMemory.interaction_name = event.interaction_name;
    } else if ('animation_name' in event) {
      newMemory.interaction_name = event.animation_name;
    }

    getInputFormatters(promptOptions.apiType).forEach((formatter) => {
      promptRequest = formatter.formatInput(promptRequest);
    });

    const openAIRequestBuilder = new OpenAIRequestBuilder(this.ctx.getTokenCounter(providerConfig.apiType));
    const openAIRequest = openAIRequestBuilder.buildOpenAIRequest(promptRequest);
    openAIRequest.model = providerConfig.model;
    openAIRequest.apiType = providerConfig.apiType;
    openAIRequest.reasoningEffort = providerConfig.reasoningEffort;

    const generationAction = actionTypeForEvent(event.event_type);
    openAIRequest.purpose = options.purpose ?? generationAction;
    const response = await this.ctx.aiExchangeLog.runLabeled('Scene Generation', generationAction, () =>
      this.ctx.getGenerationService(providerConfig.apiType).sentientSimsGenerate(openAIRequest),
    );

    this.logExchange({ label: 'Scene Generation', request: openAIRequest, responseText: response.text });

    const stopTokens: string[] = [];
    // TODO: model specific OUTPUT formatting cleanup stop tokens
    if (
      promptOptions.apiType === ApiType.SentientSimsAI ||
      promptOptions.apiType === ApiType.CustomAI ||
      promptOptions.apiType === ApiType.KoboldAI
    ) {
      stopTokens.push('### Input:');
      stopTokens.push('### Response:');
      stopTokens.push('### Response: (length = medium)');
    }
    promptRequest.stopTokens?.forEach((stopToken) => {
      stopTokens.push(stopToken);
    });

    log.debug(`stop tokens: ${JSON.stringify(stopTokens, null, 2)}`);

    const directedScenes = this.ctx.settings.directedScenesEnabled;

    // TODO: Add an options for formatted stop tokens that aren't necessarily in the prompt
    const postProcessOutput = (rawText: string): string => {
      let processed = cleanupAIOutput(rawText, stopTokens, { classic: !directedScenes });

      // Remove preAssistantPreResponse from output
      if (promptRequest.preAssistantPreResponse && processed.startsWith(promptRequest.preAssistantPreResponse.trim())) {
        processed = processed.substring(promptRequest.preAssistantPreResponse.trim().length).trim();
      }

      if (promptRequest.assistantPreResponse && !processed.startsWith(promptRequest.assistantPreResponse)) {
        processed = [promptRequest.assistantPreResponse, processed].join(' ').trim();
      }

      const lastMessage = openAIRequest.messages[openAIRequest.messages.length - 1];

      if (lastMessage.role === 'assistant' && processed.startsWith(lastMessage.content)) {
        processed = processed.replace(lastMessage.content, '').trim();
      }

      return processed.trim();
    };

    let output = postProcessOutput(response.text);

    // A sampler blowup produces token soup; without this check it gets stored as a
    // memory and displayed to the player verbatim. Retry once, then discard.
    if (output.length > 1 && isDegenerateOutput(output)) {
      log.error(`[Generation] Degenerate output detected, retrying once: ${output.slice(0, 200)}`);
      const retryResponse = await this.ctx.aiExchangeLog.runLabeled(
        'Scene Generation (degenerate retry)',
        generationAction,
        () => this.ctx.getGenerationService(providerConfig.apiType).sentientSimsGenerate(openAIRequest),
      );
      this.logExchange({
        label: 'Scene Generation (degenerate retry)',
        request: openAIRequest,
        responseText: retryResponse.text,
      });
      output = postProcessOutput(retryResponse.text);
      if (isDegenerateOutput(output)) {
        log.error(`[Generation] Output still degenerate after retry, discarding`);
        output = '';
      }
    }

    // Nothing that fails the guard is stored or voiced (util/intimateScene): a refusal, or a
    // sexual act that names anyone outside it or involves anyone under young adult
    const rawProblem = output.length > 1 ? this.generatedOutputProblem(event, output) : undefined;
    if (rawProblem) {
      log.warn(`[Generation] Discarded ${event.event_type} output (${rawProblem}): ${output.slice(0, 160)}`);
      output = '';
    }

    if (output.length > 1) {
      if (!directedScenes) {
        newMemory.content = output;
        // Classic playback: one narrator utterance, no per-speaker parsing or voice casting
        if (!playbackOptions.silent) {
          this.playTtsLines([splitVoiceTags({ speaker: 'Narrator', text: output })]);
        }
        return {
          status: InteractionEventStatus.GENERATED,
          text: output,
          request: response.request,
          memory: newMemory,
        };
      }

      const rawSceneText = output;
      const exchanges: LLMExchange[] = [
        { label: 'Scene Generation', request: openAIRequest, responseText: rawSceneText },
      ];
      let usedReviewerCut = false;
      if (!options.skipReview) {
        try {
          const directorReview = await this.runDirectorReview(rawSceneText, actionTypeForEvent(event.event_type));
          output = directorReview.text;
          usedReviewerCut = directorReview.usedReview;
          exchanges.push({
            label: 'Director Review',
            request: directorReview.request,
            responseText: directorReview.text,
          });
        } catch (err) {
          log.error('Director review failed, using the scene as generated', err);
        }
      }
      const reviewedProblem = this.generatedOutputProblem(event, output);
      if (reviewedProblem) {
        log.warn(
          `[Generation] Discarded reviewed ${event.event_type} output (${reviewedProblem}): ${output.slice(0, 160)}`,
        );
        return {
          status: InteractionEventStatus.NOOP,
          request: response.request,
        };
      }
      newMemory.content = output;

      const play = once(() => {
        if (playbackOptions.silent) {
          // Text only: the memory row shows it, nobody voices it
        } else if (playbackOptions.pacedSubtitles) {
          // Same paced pipeline as directed scenes: the memory block's subtitle is
          // suppressed (paced flag on memory_created) and each line reaches the mod
          // as it starts playing
          markScenePaced(output);
          const lines = splitLinesForPacing(
            parseDialogueLines(
              output,
              event.sentient_sims.map((sim) => sim.name),
            ).map(splitVoiceTags),
          ).filter((line) => !silentNames.includes(line.speaker));
          this.playTtsLines(lines, event.sentient_sims, { paced: true, pacedText: output });
        } else if (playbackOptions.ttsSpeaker) {
          this.playTtsLines(
            [splitVoiceTags({ speaker: playbackOptions.ttsSpeaker, text: output })],
            event.sentient_sims,
          );
        } else {
          this.playTts(output, event.sentient_sims);
        }
      });
      if (playbackOptions.deferPlayback) {
        playbackOptions.onPlaybackReady?.(play);
      } else {
        play();
      }

      this.recordTrace([newMemory.content], {
        pipeline: 'scene_generation',
        exchanges,
        review: {
          before: rawSceneText,
          after: output,
          usedReviewerCut,
        },
      });

      return {
        status: InteractionEventStatus.GENERATED,
        text: formatSceneForChatWindow(output),
        request: response.request,
        exchanges,
        memory: newMemory,
      };
    }

    log.error(`There wasn't any output from the AI`);
    return {
      status: InteractionEventStatus.NOOP,
      request: response.request,
    };
  }

  // Why a generated scene must be thrown away rather than stored and voiced, or undefined.
  // A sexual act gets the full check (anyone outside the act, anyone under young adult,
  // a refusal); every other event only the refusal check.
  private generatedOutputProblem(event: InteractionEvents, text: string): string | undefined {
    if (event.event_type === SSEventType.WICKED_WHIMS) {
      let report;
      try {
        report = this.ctx.simStateCache.getReport();
      } catch {
        report = undefined;
      }
      return intimateOutputProblem(text, event.sentient_sims, namesOutsideAct(report, event.sentient_sims));
    }
    return isRefusal(text) ? 'model refusal' : undefined;
  }

  // The first problem among a directed sexual act's lines and thoughts, each judged alone
  // (the refusal check is anchored to the start of a text)
  private intimateSceneProblem(event: InteractionEvents, texts: string[]): string | undefined {
    for (const text of texts) {
      const problem = this.generatedOutputProblem(event, text);
      if (problem) {
        return problem;
      }
    }
    return undefined;
  }

  // A diary remembers a sexual act only its own adult author took part in
  // (util/intimateScene). Diaries below child were already off (J8, which ended Elliot
  // Jr's infant diaries narrating Lillie's nights); this covers a child or teen in the
  // house, an adult in the next room, and a povless reflection, which keeps none.
  private diaryTranscriptRows(rows: MemoryEntity[], povId: string | undefined, povStage: string | undefined) {
    const intimate = rows.filter((row) => row.event_type === SSEventType.WICKED_WHIMS);
    if (intimate.length === 0) {
      return rows;
    }
    let participants = new Map<string, string[]>();
    try {
      participants = this.ctx.memoryRepository.getParticipantIdsForMemories(
        intimate.map((row) => row.id).filter((id): id is string => id !== undefined),
      );
    } catch {
      participants = new Map();
    }
    const povAdult = isAdultAge(povStage);
    return rows.filter(
      (row) =>
        row.event_type !== SSEventType.WICKED_WHIMS ||
        keepIntimateRowForDiary(participants.get(row.id ?? '') ?? [], povId, povAdult),
    );
  }

  async runDirectorReview(
    text: string,
    interactionActionType?: AIActionType,
  ): Promise<{ text: string; request: OpenAICompatibleRequest; usedReview: boolean }> {
    const systemPrompt = DIRECTOR_REVIEW_SYSTEM_PROMPT;

    const oneShot = await this.runOneShot(
      'Director Review',
      systemPrompt,
      text,
      300,
      undefined,
      AIActionType.DIRECTED_SCENE_REVIEWER,
      interactionActionType,
      { stageId: StageId.PREFRONTAL_REVIEW_TEXT },
    );
    this.logExchange(oneShot.exchange);
    const reviewed = cleanupAIOutput(oneShot.text);
    // A reviewer that declines ("You can't create explicit content. What's the scene you'd
    // like me to review?", stored as a WickedWhims memory on 09-19) has not reviewed
    // anything; the scene as generated stands
    const refused = isRefusal(reviewed);
    if (refused) {
      log.warn(`[Pipeline] Director review refused; keeping the scene as generated: ${reviewed.slice(0, 120)}`);
    }
    const usedReview = reviewed.length > 1 && !refused;
    return { text: usedReview ? reviewed : text, request: oneShot.exchange.request, usedReview };
  }

  async runOneShot(
    label: string,
    systemPrompt: string,
    userText: string,
    maxResponseTokens: number,
    model?: string,
    actionType: AIActionType = AIActionType.GENERATE,
    // The interaction that started this call, so a stage with no override of its own still
    // honours an override set on the interaction (see getConfigForDirectedStage)
    interactionActionType?: AIActionType,
    // Which pipeline stage this call IS. An options bag rather than a ninth positional:
    // 3.2 adds simId here so a stage can resolve against one Sim's Sentience. Images ride on
    // the user message; only providers that can see them are given any.
    options?: OneShotOptions,
  ): Promise<{ exchange: LLMExchange; text: string }> {
    if (options?.signal?.aborted) {
      throw new SceneAbortedError(label);
    }
    const providerConfig = this.ctx.providerConfigs.getConfigForDirectedStage(
      actionType,
      interactionActionType,
      options?.simId,
    );
    if (options?.simId && this.ctx.providerConfigs.getConfigForSim(options.simId)) {
      log.info(`[Provider] ${label}: sim ${options.simId} is pinned to ${providerConfig.name}`);
    }
    // The context budget belongs to the model, not to this call site: a hardcoded 3900 threw
    // away most of a 16k window on the big models and silently cut the payload on every one.
    // The reply has to fit in the same window, so its budget is reserved off the top.
    const resolvedModel = model ?? providerConfig.model;
    const modelSettings = await this.modelSettingsFor(providerConfig, resolvedModel);
    // A stage the player has overridden sends their prompt instead of the built one
    const resolvedSystemPrompt = options?.stageId
      ? promptFor(options.stageId, systemPrompt, this.ctx.settings.stagePromptOverrides)
      : systemPrompt;
    let oneShotRequest: OneShotRequest = {
      systemPrompt: resolvedSystemPrompt,
      messages: [userText],
      maxResponseTokens,
      maxTokens: Math.max(modelSettings.max_tokens - maxResponseTokens, 0),
    };

    getInputFormatters(providerConfig.apiType).forEach((formatter) => {
      oneShotRequest = formatter.formatOneShotRequest(oneShotRequest);
    });

    const openAIRequestBuilder = new OpenAIRequestBuilder(this.ctx.getTokenCounter(providerConfig.apiType));
    const openAIRequest = openAIRequestBuilder.buildOneShotOpenAIRequest(oneShotRequest);
    // An explicit model (scenario tester's per-stage picks) wins over the action's provider config
    openAIRequest.model = resolvedModel;
    openAIRequest.apiType = providerConfig.apiType;
    openAIRequest.reasoningEffort = providerConfig.reasoningEffort;
    openAIRequest.purpose = options?.purpose ?? actionType;
    const userMessage = openAIRequest.messages.findLast((message) => message.role === 'user');
    if (userMessage && options?.images?.length) {
      userMessage.images = options.images;
    }
    const control: GenerationCallControl = {
      signal: options?.signal,
      timeoutMs: this.callTimeoutMs(options?.deadlineAt),
    };
    let response: SimsGenerateResponse;
    try {
      response = await this.ctx.aiExchangeLog.runLabeled(
        label,
        actionType,
        () => this.ctx.getGenerationService(providerConfig.apiType).sentientSimsGenerate(openAIRequest, control),
        options?.stageId,
        { health: !options?.interactive },
      );
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new SceneAbortedError(label);
      }
      throw err;
    }
    return { exchange: { label, request: openAIRequest, responseText: response.text }, text: response.text };
  }

  // The model's settings with its window capped at the config's own context size, when
  // the server behind the config takes less than the model's table says
  private async modelSettingsFor(config: ResolvedProviderConfig, model?: string): Promise<ModelSettings> {
    const settings = await this.ctx.modelSettings.getModelSettings(model ?? config.model, config.apiType);
    if (config.contextTokens === undefined || config.contextTokens >= settings.max_tokens) {
      return settings;
    }
    return { ...settings, max_tokens: config.contextTokens };
  }

  // A call the game is waiting on may not outlive the game's patience; one nobody is
  // waiting on gets the provider's own timeout
  private callTimeoutMs(deadlineAt?: number): number | undefined {
    if (deadlineAt === undefined) {
      return undefined;
    }
    const limit = this.ctx.settings.generationTimeoutSeconds * 1000;
    return Math.max(1000, Math.min(limit, deadlineAt - Date.now()));
  }

  async runDirectedScene(request: DirectedSceneRequest): Promise<InteractionEventResult> {
    const { event } = request;
    await this.handleSceneBoundary(event);
    if ((!event.testing_action && !request.continueScene) || event.sentient_sims.length < 1) {
      log.error('Directed scene requires a testing_action and at least one sim');
      return { status: InteractionEventStatus.NOOP };
    }
    return this.runDirectedGeneration(event, {
      action: event.testing_action,
      continueScene: request.continueScene,
      directorModel: request.directorModel,
      actorModels: request.actorModels,
      // The scenario tester has no game mod to save the memory, so persist it here
      saveMemory: true,
    });
  }

  async runDirectedGeneration(
    event: SSEvent,
    options: DirectedGenerationOptions,
    playbackOptions: PlaybackOptions = {},
  ): Promise<InteractionEventResult> {
    // Service NPCs arrive named "Sim <id>"; the alias table gives them their real name
    // so prompts and transcripts never call the Grim Reaper "Sim"
    event.sentient_sims = applySimAliasNames(event.sentient_sims);
    // A solo player line (The Voice, Twitch Chat) may be a request for the sim to DO
    // something rather than talk. The ask-action sub-type triages it, and only a fully
    // completed run (matched action + in-character yes/no, refusals included) replaces
    // the scene — any miss falls through to the ordinary reply below.
    // The conversation thread this reply belongs to (a player-facing round): it lends the
    // scene id and the lines so far, and hears the verdict once the round airs
    const thread = this.conversationFor(event, options);
    if (!options.continueScene && options.playerLine && event.sentient_sims.length === 1) {
      // AUTONOMY (ext.askAction); a build without it always replies
      const asked = await this.ctx.ext.askAction?.tryAskedAction(event, options, playbackOptions);
      if (asked) {
        // The request and the sim's spoken answer to it are part of the conversation too
        // (live 2026-09-21: "it's time to go on a date" triaged as a request, and the next
        // line found a sim with no memory of having just answered it)
        if (thread) {
          const answer = (asked.memory?.content ?? '').replace(/^[^\n]*?\(to self\):\s*/, '').trim();
          this.ctx.playerConversations.record(
            thread.key,
            [
              options.playerLine,
              ...(answer ? [{ speaker: event.sentient_sims[0].name, text: stripVoiceTags(answer) }] : []),
            ],
            { landed: false },
          );
        }
        return asked;
      }
    }
    const sceneId = options.sceneId ?? thread?.sceneId ?? randomUUID();
    // A conversation the game has already ended must not spend another round of
    // generation on itself, let alone air it
    const sceneStopped = () => this.ctx.scenePlayback.isStopped(sceneId);
    // A continuation stops at the next stage boundary once the game has ended its scene or
    // an interaction the game is waiting on has taken its queue slot
    const roundDropped = () => sceneStopped() || options.signal?.aborted === true;
    const dropReason = () => (sceneStopped() ? 'ended in-game' : 'yielded to an interaction the game is waiting on');
    if (options.continueScene && roundDropped()) {
      log.info(`[Pipeline] Scene ${sceneId} ${dropReason()}; dropping the continuation`);
      return { status: InteractionEventStatus.NOOP };
    }
    const interactionActionType = actionTypeForEvent(event.event_type);
    const directorConfig = this.ctx.providerConfigs.getConfigForDirectedStage(
      AIActionType.DIRECTED_SCENE_DIRECTOR,
      interactionActionType,
    );

    // A sexual act (WickedWhims) is told from its performers alone (util/intimateScene)
    const intimateAct = event.event_type === SSEventType.WICKED_WHIMS;
    const intimateEvent = intimateAct ? (event as WWInteractionEvent) : undefined;
    // and answers in sounds first on a voice that performs tags: the sounds-first rules on the
    // lean pipeline, and a line of sounds alone voiced. A voice that cannot (Kokoro, text only)
    // keeps the everyday rules: with the sounds stripped its lines were two or three words.
    const soundsFirst = intimateAct && this.ctx.settings.wwVoiceTags && voiceReadsTags(this.ctx.settings);
    // The lean pipeline (2026-10-27, default): one actor call per Sim per round with the beat
    // carried into every round, fixed rounds, scores only for a reply to the player. 'full'
    // is the 4.6 pipeline: director, actors, reviewer, scores, every round.
    const lean = this.ctx.settings.scenePipelineMode === 'lean';
    const round = options.round ?? 1;
    const promptOptions: PromptRequestBuilderOptions = {
      action: options.action,
      sexCategoryType: intimateEvent?.sex_category,
      sexLocationType: intimateEvent?.sex_location,
      apiType: directorConfig.apiType,
      modelSettings: await this.modelSettingsFor(directorConfig),
      lean,
    };
    const promptRequest = await this.ctx.promptBuilder.buildPromptRequest(event, promptOptions);
    if (options.continueScene && roundDropped()) {
      log.info(`[Pipeline] Scene ${sceneId} ${dropReason()} during memory retrieval; dropping the continuation`);
      return { status: InteractionEventStatus.NOOP };
    }

    // promptRequest.location is already wrapped in <LOCATION> tags. The scene prefix
    // (where and when) is kept apart from the participants block because an actor whose
    // briefing failed may only see the prefix and their own character (see the fallback).
    // Lean keeps the halves apart: the place is stable across a scene and sits in the
    // system prompt; the setting (coarse date, season, weather) is fixed per event too and
    // closes the system message (2026-10-31; before, it headed the user message with the
    // clock minute, which bought nothing); only the postures line, which changes every
    // call, heads the user message, so the cacheable text is never interrupted by it.
    const locationBlock =
      promptRequest.location && promptRequest.location.trim().length > 0 ? promptRequest.location : '';
    const nowBlock = [promptRequest.dateTime, promptRequest.season, promptRequest.weather, promptRequest.postures]
      .filter((part) => part && part.trim().length > 0)
      .join('\n');
    const leanSettingBlock = [formatCoarseDateTime(event.environment), promptRequest.season, promptRequest.weather]
      .filter((part) => part && part.trim().length > 0)
      .join('\n');
    const leanNowBlock = promptRequest.postures ?? '';
    const scenePrefix = [locationBlock, nowBlock].filter((part) => part.length > 0).join('\n');
    const sceneContext = [scenePrefix, promptRequest.participants]
      .filter((part) => part && part.trim().length > 0)
      .join('\n');

    const carriedLines = options.carriedLines ?? (thread ? this.ctx.playerConversations.contextLines(thread) : []);
    // A thread's earlier replies are memory rows by now too; the same line twice under
    // "Previously" reads as the sim repeating themselves
    const threadTexts = carriedLines.map((line) => line.text.trim()).filter((text) => text.length > 20);
    const recentMemories = promptRequest.memories
      .slice(-6)
      .filter((memory) => !threadTexts.some((text) => memory.content.includes(text)));
    const carried = carriedLines.length > 0 ? toTranscript(carriedLines) : '';
    // A lean continuation round sees THIS scene's aired lines only. The 4.6 window prepended
    // the location's recent rows too, so 82-98% of continuation rounds carried ~8 lines of an
    // earlier, unrelated conversation, which is what the actors latched onto once the beat
    // was gone (three streams, 2026-10-27).
    // A lean OPENING round sees this cast's own last beats and only the headers of the rest
    // (splitLeanOpening); the 4.6 window handed it the lot's last rows whole.
    const leanOpening =
      lean && !options.continueScene
        ? splitLeanOpening(
            formatPreviouslyInScene(recentMemories),
            event.sentient_sims
              .map((sim) => sim.name)
              .filter((name) => !options.playerLine || name !== options.playerLine.speaker),
          )
        : undefined;
    const previously = lean
      ? [options.continueScene ? '' : (leanOpening?.sameCast ?? ''), carried].filter(Boolean).join('\n')
      : [formatPreviouslyInScene(recentMemories), carried].filter(Boolean).join('\n');
    const previouslyBlock =
      (previously ? `Previously in this scene:\n${previously}\n\n` : '') +
      (leanOpening?.elsewhere ? `${LEAN_ELSEWHERE_HEADING}\n${leanOpening.elsewhere}\n\n` : '');

    // Continuing a scene re-uses the same event; driving it with the original action again
    // would just replay the same beat, so swap in a continuation instruction instead
    // A patter round continues even when every line so far was sounds (no transcript text)
    const continuingScene = Boolean(options.continueScene) && (previously.length > 0 || Boolean(options.patter));
    const { playerLine } = options;
    const simNames = event.sentient_sims.map((sim) => sim.name);
    // The player's line is already spoken, so that sim takes no turn — everyone else replies to it
    const performers = event.sentient_sims.filter((sim) => !playerLine || sim.name !== playerLine.speaker);
    const performerNames = performers.map((sim) => sim.name);
    // A pet or an infant with speech switched off (util/speechCapability) takes its turn
    // in thought only: briefed, scored and remembered like anyone else, no line aired
    const speakers = performers.filter((sim) => canSpeak(this.ctx, sim));
    const speakerNames = speakers.map((sim) => sim.name);
    const silentNames = performerNames.filter((name) => !speakerNames.includes(name));
    // Player-facing: a reply to a line the player typed or said (chat window, voice,
    // conscience, Twitch). Full-length straight answers, the sim's live status in the
    // prompt, the thread as context, and a reply that may act on what was said.
    const playerFacing = Boolean(playerLine);
    // A Wicked Whims moment with one Sim in it (walk-up or animation, any voice): framed as
    // self-talk, never as a conversation, which invited a partner who is not there
    const soloIntimate = intimateAct && performers.length === 1 && !playerLine;
    // A solo animation on the sounds-first rules: the Sim plays it aloud (own rules and patter
    // line), so its scene exists for the patter to hold and poke.
    const soloAct =
      soloIntimate &&
      lean &&
      soundsFirst &&
      intimateEvent?.ww_event_type === WWEventType.ACTIVE &&
      speakers.length === 1;

    let sceneAction: string | undefined;
    // The beat as it HAPPENED, with none of the prompt scaffolding the actors are given
    // (the "Open the scene:" opener, the valence clause). Live 2026-08-16: memory rows
    // stored `<interaction> + <director instruction> + <dialogue>`, so sims recalled
    // stage directions as events — one row even remembered being told "never a joke
    // between friends". Anything a sim can read back uses this; only the model sees
    // sceneAction.
    let displayAction: string | undefined;
    // A spoken lie gives each side its own action (deceptionFraming): the listener must never
    // read "a false story". Unset, every performer and the director get sceneAction.
    let actionFor: ((name: string) => string) | undefined;
    let directorAction: string | undefined;
    // The game's beat framed for the actors: the pre-action, the J6 hint, the opener sentence
    // (when `opens`), the valence clause, the intimate framing, and a deception's two views.
    // Round 1 of every scene; the lean pipeline calls it again on rounds 2+ (opener off) to
    // carry each Sim's own beat forward.
    const frameBeat = (opens: boolean) => {
      const beatDisplay = promptRequest.action ?? options.action;
      const interactionName = (event as { interaction_name?: string }).interaction_name;
      // N-1: the interaction's own valence frames the beat. Without it the model read
      // 'YellAT' as a friendly chat (playtest 08-04..08-14) — the pre_action text alone
      // was not enough once the director chose a warm genre.
      const valenceClause = valenceFraming((event as { valence?: string }).valence);
      const frame = (base: string | undefined, withValence: boolean): string | undefined => {
        // J6: a content-free social (inside joke, story, gossip) says where its material may
        // come from. Model-only, after displayAction is taken: the memory row keeps the
        // beat as it happened, never a stage direction (the 08-16 lesson above).
        let action = withContentFreeHint(base, interactionName);
        if (action && opens && !soloIntimate) {
          action += previously
            ? ' Open the scene: the characters are just starting this conversation — the first line begins it. The lines above were an earlier conversation, not part of this one.'
            : ' Open the scene: the characters are just starting this conversation — the first line begins it, nothing was said before.';
        }
        if (action && withValence && valenceClause) {
          action += ` ${valenceClause}`;
        }
        if (action && intimateAct) {
          action += ` ${soloIntimate ? INTIMATE_SOLO_FRAMING : INTIMATE_SCENE_FRAMING}`;
        }
        return action;
      };
      const action = frame(beatDisplay, true);
      let perSim: ((name: string) => string) | undefined;
      let forDirector: string | undefined;

      const liar = event.sentient_sims[0]?.name;
      const target = event.sentient_sims[1]?.name;
      const deception =
        action && performers.length === 2 && liar && target
          ? deceptionFraming(interactionName, liar, target)
          : undefined;
      if (action && deception) {
        const liarAction = `${action} ${deception.liarHint}`;
        // No valence for the target: "a HOSTILE beat" tells them as much as "false story"
        const targetAction = frame(deception.targetView, false) ?? deception.targetView;
        perSim = (name) => (name === target ? targetAction : liarAction);
        forDirector =
          `${liarAction}\n\n${target} does not know it is a lie. Only ${liar}'s private briefing may say so; ` +
          `the shared briefing and ${target}'s briefing describe the beat as ${target} experiences it: "${deception.targetView}"`;
      }
      return { action, perSim, forDirector, beatDisplay };
    };
    if (continuingScene && playerLine) {
      // The chat window's Continue inside an open thread: the sim keeps talking to the
      // player, who said nothing new — or wraps up
      sceneAction = `You are still talking to ${playerLine.speaker}, who is waiting. Say what else you have to say about what was said, or wrap the conversation up.`;
    } else if (continuingScene) {
      // A Wicked Whims patter round names the words the speaker may not use: per Sim, since
      // their own name is banned and the others' are not
      const continuationFor = (name: string) =>
        options.patter
          ? patterLine(
              patterUsedWords(
                carriedLines,
                simNames.filter((other) => other !== name),
              ),
              soloAct,
            )
          : LEAN_CONTINUATION_LINE;
      sceneAction = options.patter ? patterLine([], soloAct) : LEAN_CONTINUATION_LINE;
      actionFor = options.patter ? continuationFor : undefined;
      if (lean) {
        // THE lean tweak: the beat rides into every round, per Sim (the liar keeps the lie,
        // the dupe keeps the cover beat), opener off. In 4.6 only the director re-stated it,
        // and without one the actors drifted to the transcript's tail (series 2, insight 1).
        const opening = frameBeat(false);
        if (opening.action) {
          const openingAction = opening.action;
          sceneAction = carriedBeat(openingAction, options.patter ? patterLine([], soloAct) : LEAN_CONTINUATION_LINE);
          actionFor = (name) => carriedBeat(opening.perSim?.(name) ?? openingAction, continuationFor(name));
        }
      }
    } else if (playerLine) {
      const audience = performerNames.length > 0 ? ` to ${formatListToString(performerNames)}` : '';
      // A resumed thread: the exchange so far is above, and this line answers into it
      const resumed = Boolean(thread && thread.lines.length > 0);
      sceneAction = resumed
        ? `${playerLine.speaker} replies${audience}: "${playerLine.text}" — play the reply, in the flow of the conversation above.`
        : `${playerLine.speaker} just said${audience}: "${playerLine.text}" — play the reply. Answer what was actually said, in the flow of the conversation already underway.`;
      // V-3: the one semantic spot where the sim learns WHAT is speaking to them
      const persona = this.ctx.settings.playerVoicePersona;
      if (options.playerLineFlavor) {
        sceneAction += ` ${playerLine.speaker} is ${options.playerLineFlavor}. Their words are heard only by ${formatListToString(performerNames)}; nobody else in the room hears them.`;
      } else if (playerLine.speaker === this.ctx.settings.playerSpeakerName) {
        const flavor = playerPersonaFlavor(persona, this.ctx.settings.playerVoicePersonaBio);
        sceneAction += ` ${playerLine.speaker} is ${flavor}. Their words are heard only by ${formatListToString(performerNames)}; nobody else in the room hears them.`;
      }
    } else {
      // V-5b: a fresh scene OPENS — the actors are just starting this conversation.
      // Without it they launched mid-thought ("That reminds me of a joke:" before the
      // joke) because nothing told them this was the first exchange. Fresh means these
      // performers have not been talking, not that nothing at all was said here before.
      const opening = frameBeat(!performersAlreadyTalking(previously, performerNames));
      displayAction = opening.beatDisplay;
      sceneAction = opening.action;
      actionFor = opening.perSim;
      directorAction = opening.forDirector;
    }

    if (!sceneAction || performers.length === 0) {
      log.error('Directed generation has no action to drive the scene');
      return { status: InteractionEventStatus.NOOP };
    }

    // A lone sim runs the same pipeline with the dialogue stage NULLed: director, then
    // inner monologue only, then scores. There is no narrator — a solo beat is a thought.
    // So is a beat whose performers can none of them speak.
    // A solo act (soloAct, above) is the exception: said aloud, never a thought.
    const monologueOnly = speakers.length === 0 || (performers.length === 1 && !playerLine && !soloAct);

    const exchanges: LLMExchange[] = [];
    // The mod abandons an interaction request after 80 seconds, so each stage checks the
    // clock before starting another round trip and airs what it has instead of timing out
    // A request the game is blocked on also measures from when it reached the queue: the
    // mod's clock started then, however long the request waited behind other work
    const startedAt = Date.now();
    const deadlineAt = Math.min(startedAt + directedSceneBudgetMs, options.deadlineAt ?? Infinity);
    const overBudget = () => Date.now() > deadlineAt;
    const callControl: OneShotOptions = { signal: options.signal, deadlineAt: options.deadlineAt };

    // 1. Director splits the full context into one complete, self-contained prompt per actor
    // Player-facing: every performer's live status goes to the director too, so the Want
    // it writes is the sim's real one
    const directorStatus = playerFacing
      ? performers
          .map((sim) => {
            const status = this.selfStatusBlock(sim.sim_id);
            return status ? `${sim.name} right now:\n${status}` : '';
          })
          .filter(Boolean)
          .join('\n\n')
      : '';
    const briefingSystemPrompt = buildBriefingSystemPrompt({
      simNames,
      performerNames,
      sceneContext,
      monologueOnly,
      playerFacing,
      statusBlock: directorStatus || undefined,
      silentNames,
    });

    // A failed briefing is recoverable � actors fall back to the raw scene context below
    let briefingText = '';
    if (lean) {
      // No director: each actor gets their own identity, the place, their facts and the beat
      // (buildLeanActorSystemPrompt / buildLeanActorUserMessage below)
    } else {
      try {
        const briefing = await this.runOneShot(
          'Director Briefing',
          briefingSystemPrompt,
          `${previouslyBlock}${directorAction ?? sceneAction}`,
          500,
          options.directorModel,
          AIActionType.DIRECTED_SCENE_DIRECTOR,
          interactionActionType,
          { ...callControl, stageId: StageId.PLANNING_BRIEF },
        );
        exchanges.push(briefing.exchange);
        this.logExchange(briefing.exchange);
        briefingText = briefing.text;
      } catch (err) {
        if (err instanceof SceneAbortedError) {
          throw err;
        }
        log.error('Director briefing failed, actors will use the raw scene context', err);
      }
    }

    if (overBudget()) {
      log.error('Directed scene ran out of time during the director briefing');
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    // Each actor receives the shared scene briefing followed by their private briefing
    const sceneMatch = /===\s*SCENE\s*===\s*([\s\S]*?)(?=\n\s*===\s*PROMPT FOR|$)/i.exec(briefingText);
    const sharedScene = sceneMatch ? sceneMatch[1].trim() : '';
    const actorPrompts = new Map<string, string>();
    performerNames.forEach((name) => {
      const promptMatch = new RegExp(
        `===\\s*PROMPT FOR\\s+${escapeRegExp(name)}\\s*===\\s*([\\s\\S]*?)(?=\\n\\s*===\\s*PROMPT FOR|$)`,
        'i',
      ).exec(briefingText);
      const actorPrompt = promptMatch ? promptMatch[1].trim() : '';
      if (actorPrompt.length > 1) {
        actorPrompts.set(name, sharedScene ? `${sharedScene}\n\n${actorPrompt}` : actorPrompt);
      } else {
        // The director's output had no briefing for this actor (or the briefing call
        // failed): they get the scene and THEIR OWN character only. Until 2026-09-23 this
        // handed them the whole scene context: every performer's character block, the
        // other sims' private diaries and facts, and memories the others own.
        actorPrompts.set(name, buildFallbackActorPrompt(name, scenePrefix, promptRequest.participants));
      }
    });

    if (!lean) {
      log.info(
        `[Pipeline] Director briefing parsed — shared scene: ${sharedScene ? 'yes' : 'MISSING'}, ` +
          `actor briefings: ${performerNames.map((name) => `${name}:${actorPrompts.get(name) ? 'ok' : 'fallback'}`).join(', ')}`,
      );
    }

    // 2. Actors perform one turn each: a spoken line (bare subtitle, speaker label added
    //    programmatically after) plus one line of private inner monologue that no other
    //    actor ever sees — it feeds only the scores stage and the sim's own private memory.
    //    A chat beat seeds the transcript with the player's line so the reply answers it.
    const sceneLines: DialogueLine[] = playerLine && playerLine.text ? [playerLine] : [];
    const performedLines: DialogueLine[] = [];
    const monologueBySim = new Map<string, string>();
    // Fix D: the reviewer reads the same facts the actors did, keyed by speaker name
    const factsBySim = new Map<string, string>();
    // A patter round gives the turn to one Sim; the rest of the cast stays in the scene
    const { speakerIds } = options;
    const actorTurns = speakerIds ? performers.filter((sim) => speakerIds.includes(sim.sim_id)) : performers;
    for (let i = 0; i < actorTurns.length; i += 1) {
      // Checked between turns: a walk-away lands mid-generation more often than not,
      // and every further turn is a request paid for and thrown away
      if (options.continueScene && roundDropped()) {
        log.info(`[Pipeline] Scene ${sceneId} ${dropReason()} mid-performance; dropping it`);
        return { status: InteractionEventStatus.NOOP, exchanges };
      }
      const sim = actorTurns[i];
      const simBeat = actionFor?.(sim.name) ?? sceneAction;
      // Lean: the Sim's own character block is the identity; what it names (and the beat)
      // decides whose fact lines join theirs
      const fullBlock = lean ? ownCharacterBlock(sim.name, promptRequest.participants) : '';
      let actorFacts: string;
      const carriedFacts = lean ? options.factsBySim?.get(sim.name) : undefined;
      if (carriedFacts !== undefined) {
        // Round 2+ of a lean scene: the facts round 1 computed, so the system prompt is the
        // same text every round (the 4.6 path recomputed them from a mentionedText that
        // included the transcript, and they drifted round to round)
        actorFacts = carriedFacts;
      } else {
        try {
          // No facts in a sexual act: on 09-23 they were the household's toddler
          actorFacts = intimateAct
            ? ''
            : this.ctx.semanticMemory.recall(sim.sim_id, {
                mentionedSimIds: performers.filter((other) => other !== sim).map((other) => other.sim_id),
                // Anyone the briefing or the scene so far names gets their real fact line, so a
                // solo introspection about Adrian cannot read Adrian's absence as nonexistence
                mentionedText: [
                  lean ? fullBlock : (actorPrompts.get(sim.name) ?? ''),
                  previouslyBlock,
                  simBeat,
                  toTranscript(sceneLines),
                ].join('\n'),
              });
        } catch {
          // Speaking without facts is the pre-3.1 behaviour; a silent Sim is not
          actorFacts = '';
        }
      }
      // Recorded empty too in lean, so a later round reuses "no facts" instead of recomputing
      if (actorFacts || lean) {
        factsBySim.set(sim.name, actorFacts);
      }
      // Lean, with facts: the slim block (bio, mood, clothing), since the facts carry the
      // traits, likes and job; the full block repeated them at ~62% of its length (10-30
      // stream). Without facts (a visitor the store never met) the full block stays: its
      // trait sentences are all the model gets. Round 2+ reuses round 1's facts, so the
      // choice and the text are the same every round. formatSims put the stored bio on this
      // very object (performers are the event's Sims), so the slim render reads it.
      const characterBlock =
        lean && actorFacts
          ? `<CHARACTER_IN_INTERACTION>\n${formatSlimSentientSim(sim)}\n</CHARACTER_IN_INTERACTION>`
          : fullBlock;
      const thinkOnly = monologueOnly || silentNames.includes(sim.name);
      const statusBlock = playerFacing ? this.selfStatusBlock(sim.sim_id) || undefined : undefined;
      const actorSystemPrompt = lean
        ? buildLeanActorSystemPrompt({
            simName: sim.name,
            characterBlock,
            locationBlock,
            factsBlock: actorFacts || undefined,
            // A solo Wicked Whims thought leaves the day and the weather out: they were the only
            // concrete thing in its prompt, so every thought was about them
            settingBlock: soloIntimate && thinkOnly ? undefined : leanSettingBlock,
            statusBlock,
            playerFacing,
            monologueOnly: thinkOnly,
            nameFreeRules: this.ctx.settings.leanNameFreeRules,
            // A Wicked Whims act answers in sounds first (speechRules 'intimate')
            intimate: soundsFirst,
            intimateSolo: soloAct,
            // Everyday lines may carry one invented sound when the voice performs tags. Never a
            // Wicked Whims act: with its sounds-first rules off it keeps the plain pair rules
            voiceTags: !intimateAct && this.ctx.settings.voiceTags && voiceReadsTags(this.ctx.settings),
          })
        : buildSpeechSystemPrompt({
            simName: sim.name,
            actorPrompt: actorPrompts.get(sim.name) ?? '',
            monologueOnly: thinkOnly,
            factsBlock: actorFacts,
            playerFacing,
            statusBlock,
          });

      const conversationSoFar = toTranscript(sceneLines);
      // A solo Wicked Whims thought is told what this Sim has already said to themself, so the
      // next animation's is a new one
      const alreadySaid = soloIntimate && thinkOnly ? this.soloActThoughts.recent(sim.sim_id, ALREADY_SAID_LINES) : [];
      const beatForSim = alreadySaid.length > 0 ? `${simBeat}\n\n${alreadySaidLine(alreadySaid)}` : simBeat;
      const actorUserText = lean
        ? buildLeanActorUserMessage({
            nowBlock: leanNowBlock,
            previouslyBlock,
            beat: beatForSim,
            conversationSoFar,
            simName: sim.name,
          })
        : `${previouslyBlock}${beatForSim}${conversationSoFar ? `\n\nThe conversation so far:\n${conversationSoFar}` : ''}`;
      if (performedLines.length > 0 && overBudget()) {
        log.error('Directed scene ran out of time mid-performance, airing the lines delivered so far');
        break;
      }

      try {
        const performance = await this.runOneShot(
          `Actor: ${sim.name}`,
          actorSystemPrompt,
          actorUserText,
          // A reply to the player is a full answer (playerReplyMaxTokens); sim-to-sim
          // banter stays a line
          playerFacing ? this.ctx.settings.playerReplyMaxTokens : 120,
          // actorModels is parallel to the full sim list, not the performers subset
          options.actorModels?.[event.sentient_sims.indexOf(sim)],
          AIActionType.DIRECTED_SCENE_ACTOR,
          interactionActionType,
          { ...callControl, stageId: StageId.BROCA_SPEECH, simId: sim.sim_id },
        );
        exchanges.push(performance.exchange);
        this.logExchange(performance.exchange);

        const parsed = parseActorPerformance(performance.text, simNames, { multiLineSay: playerFacing });
        // In a solo beat everything the actor produced is thought — an untagged reply
        // (parsed as say) is still the monologue
        let say = thinkOnly ? '' : parsed.say;
        let think = parsed.think || (thinkOnly ? parsed.say : '');
        // The actor wrote somebody else's line (typically the player's next line in a
        // continued voice scene) — drop it rather than air it as this sim's own words
        // The player's own label is in the set too: with a custom name set, "Robin: ..."
        // is exactly the impersonation the default labels already guard against
        const foreignSpeakers = [...simNames, this.ctx.settings.playerSpeakerName];
        if (say && isForeignSpeakerLine(say, sim.name, foreignSpeakers)) {
          log.warn(`[Pipeline] Actor ${sim.name} spoke for another speaker — dropping say: ${say}`);
          say = '';
        }
        if (think && isForeignSpeakerLine(think, sim.name, foreignSpeakers)) {
          log.warn(`[Pipeline] Actor ${sim.name} thought another speaker's line — dropping think: ${think}`);
          think = '';
        }
        log.info(`[Pipeline] Actor ${sim.name} — say: ${say || '(none)'} | think: ${think || '(none)'}`);
        // A voice tag ([laughs]) is for the voice only: text is the plain words, ttsText
        // keeps the tag. A bare tag with no words is not a line, except in a Wicked Whims act
        // on a voice that performs tags: `[moans] [gasps]` is voiced with no subtitle and no
        // memory text (voiceOnly).
        const line = splitVoiceTags({ speaker: sim.name, text: say });
        if (line.text.length > 1) {
          sceneLines.push(line);
          performedLines.push(line);
        } else if (soundsFirst && hasVoiceTags(line.ttsText ?? '')) {
          const soundsOnly: DialogueLine = { ...line, text: '', voiceOnly: true };
          sceneLines.push(soundsOnly);
          performedLines.push(soundsOnly);
        }
        if (think.length > 1) {
          // Keyed by sim_id, never name: two sims sharing a name string collided in
          // this map and the wrong sim's thought landed in the other's owned memory
          // row (live 2026-08-26, finding #4)
          monologueBySim.set(sim.sim_id, think);
        }
      } catch (err) {
        if (err instanceof SceneAbortedError) {
          throw err;
        }
        // A failed actor loses their line, not the scene
        log.error(`Actor generation failed for ${sim.name}`, err);
      }
    }

    // A solo act's opening round with no line to air (the actor answered with a thought alone)
    // plays as the thought aloud, so the animation is never left silent
    const soloActThought = soloAct && !options.continueScene && performedLines.length === 0;
    if (monologueOnly || soloActThought) {
      return this.finishMonologueScene(event, options, playbackOptions, {
        performances: performers.map((sim) => ({ performer: sim, think: monologueBySim.get(sim.sim_id) })),
        // A silent cast keeps its thoughts to itself; a lone speaker voices theirs, unless
        // the beat is a game reaction answered with a silent thought
        aloud: speakers.length > 0 && !options.silentThought,
        sharedScene,
        sceneAction,
        displayAction,
        directorDirection: briefingText,
        exchanges,
        lean,
      });
    }

    if (performedLines.length === 0) {
      log.error('No actor produced a usable line for the directed scene');
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    if (options.continueScene && roundDropped()) {
      log.info(`[Pipeline] Scene ${sceneId} ${dropReason()} before the review; dropping it`);
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    // 3. Reviewer: the director reviews the whole conversation and locks the final cut
    const compileSystemPrompt = buildSceneReviewSystemPrompt({
      simNames,
      performerNames,
      hasPlayerLine: Boolean(playerLine),
      playerLineSpeaker: playerLine?.speaker,
      performerNamesList: formatListToString(speakerNames),
      factsBySim,
      speakerNames,
    });

    // The review pass is a polish step: without time or on failure, the actors' lines air as delivered
    let reviewedLines: DialogueLine[] = [];
    if (lean) {
      // No reviewer: the actors' lines air as delivered (2.4-5.2% of rounds changed on three
      // streams, and a parser bug threw most of those away)
    } else if (overBudget()) {
      log.error('Directed scene ran out of time before the director review, airing the lines as performed');
    } else {
      try {
        // V-5b: the reviewer's contract is STRUCTURAL now — the delivered lines are numbered
        // and it returns those numbers' lines; the continuation instruction is summarised,
        // never passed verbatim (passing "The scene continues... move it forward" verbatim
        // is what made it write new lines — a2ef601 truncated the symptom, this fixes it)
        const numbered = performedLines.map((line, index) => `${index + 1}. ${line.speaker}: ${line.text}`).join('\n');
        const directionSummary = continuingScene
          ? 'a continuation beat of a conversation already underway'
          : (displayAction ?? sceneAction);
        const compiled = await this.runOneShot(
          'Director Review',
          compileSystemPrompt,
          `${previouslyBlock}What the actors were directed to play: ${directionSummary}\n\n${
            playerLine && playerLine.text ? `The line being replied to:\n${toTranscript([playerLine])}\n\n` : ''
          }The ${performedLines.length} delivered line(s) to review, numbered — return exactly these ${performedLines.length} lines (same numbers, same order), kept or repaired, and nothing after them:\n${numbered}`,
          // The reviewer returns the lines whole; a full answer to the player needs room
          playerFacing ? 700 : 400,
          options.directorModel,
          AIActionType.DIRECTED_SCENE_REVIEWER,
          interactionActionType,
          { ...callControl, stageId: StageId.PREFRONTAL_REVIEW },
        );
        exchanges.push(compiled.exchange);
        this.logExchange(compiled.exchange);

        // A chat reply is the answer to a line the player already spoke; if the reviewer echoes
        // that line back it would air (and be remembered) twice
        // ...and only a speaker's: a line the reviewer invents for a silenced sim would
        // otherwise survive the truncation below in place of a real one
        reviewedLines = parseReviewedLines(compiled.text, simNames).filter(
          (line) => speakerNames.includes(line.speaker) && (!playerLine || line.speaker !== playerLine.speaker),
        );
        // The reviewer is an editor, not a writer: it may keep or repair the delivered lines,
        // never extend the scene. If it continued the conversation anyway, everything past the
        // delivered line count is its invention — cut it off there.
        if (reviewedLines.length > performedLines.length) {
          log.warn(
            `[Pipeline] Reviewer returned ${reviewedLines.length} lines for ${performedLines.length} delivered — truncating its continuation`,
          );
          reviewedLines = reviewedLines.slice(0, performedLines.length);
        }
      } catch (err) {
        if (err instanceof SceneAbortedError) {
          throw err;
        }
        log.error('Director review failed, airing the lines as performed', err);
      }
    }
    // The reviewer must preserve every performer's turn; if its output lost a speaker or
    // could not be parsed, air the actors' original performances instead
    const reviewedSpeakers = new Set(reviewedLines.map((line) => line.speaker));
    const performedSpeakers = new Set(performedLines.map((line) => line.speaker));
    const useReviewerCut =
      !lean && reviewedLines.length >= performedLines.length && reviewedSpeakers.size >= performedSpeakers.size;
    const finalLines = useReviewerCut ? reviewedLines : performedLines;
    if (lean) {
      log.info(
        `[Pipeline] lean round ${round}${options.patter ? ' (patter)' : ''}: ${actorTurns
          .map((sim) => sim.name)
          .join(' & ')}, ${Date.now() - startedAt} ms, ${performedLines.length} line(s)`,
      );
    } else {
      log.info(`[Pipeline] Final cut: ${useReviewerCut ? "reviewer's cut" : "actors' original lines"}`);
    }
    const dialogueText = toTranscript(finalLines);

    // Nothing that fails the guard is stored or voiced, its thoughts included
    const intimateProblem = intimateAct
      ? this.intimateSceneProblem(event, [
          // A sounds-only line is checked on its tags: an outside name inside one is still caught
          ...finalLines.map((line) => (line.voiceOnly ? (line.ttsText ?? '') : line.text)),
          ...monologueBySim.values(),
        ])
      : undefined;
    if (intimateProblem) {
      log.warn(`[Pipeline] Discarded ${event.event_type} scene (${intimateProblem}): ${dialogueText.slice(0, 160)}`);
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    // 4. Scores: per-character memory and action ratings for the scene that just played.
    //    Memory scores become each sim's importance on their private monologue row; action
    //    scores are the Full Autonomy trigger — over threshold, the sim graduates to an
    //    Action Scene (wired in the next phase).
    if (options.continueScene && roundDropped()) {
      log.info(`[Pipeline] Scene ${sceneId} ${dropReason()} before scoring; dropping it`);
      return { status: InteractionEventStatus.NOOP, exchanges };
    }
    // Lean scores only a reply to the player: the verdict closes the thread ("said their
    // piece") and feeds the conversation action. A pair scene's scores only ever drove the
    // continue gate (92% "continue") and the autonomy tier's desire arming.
    //
    // A reply to the player does not WAIT for its scores (2026-11-01): the scorer sat in
    // series between the actor and the audio (1.0 s median, 2.6-4.7 s worst on Jaz's
    // 10-29/30 streams) and its verdict only closes the thread, prices the stored rows and
    // feeds the conversation action, none of which the audio needs. So whenever the scores
    // cannot change what plays next (lean never gates continuation on them; a lone Sim
    // answering the player never continues) the reply airs first and `applyScores` below
    // runs once BOTH the audio is with the renderer and the scorer has answered. A full
    // pipeline group chat keeps waiting: its scores drive wantsMore.
    type SceneScores = { scores: Map<string, SceneScore>; exchange?: LLMExchange };
    const noScores: SceneScores = { scores: new Map() };
    // A lone sim answering the player has nobody to continue WITH (see continueNext)
    const partnerless = Boolean(playerLine) && speakers.length === 1;
    const deferScores = playerFacing && Boolean(playerLine) && (lean || partnerless);
    const scoresPromise: Promise<SceneScores> =
      lean && !playerFacing
        ? Promise.resolve(noScores)
        : this.runSceneScores(
            sharedScene || sceneAction,
            dialogueText,
            performers.map((sim) => ({ name: sim.name, think: monologueBySim.get(sim.sim_id) })),
            options.directorModel,
            interactionActionType,
            playerFacing && playerLine ? { speaker: playerLine.speaker } : undefined,
            callControl,
          ).catch((error: unknown) => {
            // A deferred scorer outlives the round's stage boundaries: a stop that lands
            // while it runs makes its verdict unwanted, not the round a failure
            if (deferScores && error instanceof SceneAbortedError) {
              return noScores;
            }
            throw error;
          });
    const settleScores = (result: SceneScores) => {
      if (result.exchange) {
        exchanges.push(result.exchange);
      }
      if (result.scores.size > 0) {
        const summary = [...result.scores.entries()]
          .map(
            ([name, score]) =>
              `${name}: memory ${score.memory}, action ${score.action}${score.action_reason ? ` (${score.action_reason})` : ''}`,
          )
          .join('; ');
        log.info(`[Pipeline] Scene scores — ${summary}`);
      }
    };
    const sceneScores: SceneScores = deferScores ? noScores : await scoresPromise;
    if (!deferScores) {
      settleScores(sceneScores);
    }
    if (playerFacing && playerLine) {
      // The scorer's action verdict on a player-facing beat acts NOW (CognitionService
      // .actOnConversation) instead of arming the next tick: the player said something
      // and the sim follows through while it is still the subject. Deferred: applyScores.
      if (!deferScores) {
        this.actOnConversation(
          performers,
          sceneScores.scores,
          monologueBySim,
          playerLine.speaker,
          [...carriedLines, ...(playerLine.text ? [playerLine] : []), ...finalLines],
          options,
          sceneId,
        );
      }
    } else {
      this.armCognitionDesires(event, sceneScores.scores, monologueBySim);
    }
    // The thread hears the verdict: every performer has said their piece (the scorer's
    // "done"; without one, a beat that landed — nothing hanging, no pull for another round)
    const landedFrom = (scores: Map<string, SceneScore>) =>
      performers.length > 0 &&
      performers.every((sim) => {
        const score = this.findScore(scores, sim);
        if (!score) {
          return false;
        }
        if (score.done !== undefined) {
          return score.done;
        }
        return score.unfinished !== true && (score.continue ?? 10) <= 3;
      });
    // Deferred: the lines are recorded as the reply airs and the verdict follows on its own
    const landed = deferScores ? false : landedFrom(sceneScores.scores);

    // V-5a: multi-round conversations. The scorer says whether the exchange is still open
    // and how strongly the scene wants another round; capped by sceneMaxRounds and the
    // remaining scene budget. Applies to dialogue AND voice replies (a sim's answer to the
    // player can take 2-3 beats to finish). The next round is kicked off from play() so
    // it appends to the same paced scene stream, after this round has started airing.
    // Lean: fixed rounds. The scorer's verdict was "continue" on 92% of rounds; the cap and
    // the game decided the real stops.
    const wantsMore =
      lean || [...sceneScores.scores.values()].some((score) => score.unfinished === true || (score.continue ?? 0) >= 7);
    const roundsAllowed = round < this.ctx.settings.sceneMaxRounds;
    // A lone sim answering the player has nobody to continue WITH: the next round would
    // carry no player line, so it would run as a solo monologue told to "move the
    // conversation forward" — and the actor obliged by writing the player's next line
    // as their own thought (live 2026-08-17: "The Voice: Let's just say I've been
    // watching…" aired as Ehren's inner monologue). The player speaks next, not the sim.
    // (`partnerless`, defined with the scorer above; a monologue-only beat returned
    // above, so it never reaches this gate)
    // An interaction the game is blocked on is already queued: the next round would hold
    // the queue for most of the mod's 80 s and the interaction would time out behind it.
    // The scene closes as idle instead; the interaction runs next with the time to itself.
    const gameWaiting = this.ctx.generationQueue.hasBlockedRequestWaiting();
    // A sexual act never continues on its own: WickedWhims sends a fresh event for every
    // animation, and a continuation round would air over the next one's scene
    const continueNext =
      wantsMore &&
      roundsAllowed &&
      !overBudget() &&
      !partnerless &&
      !options.saveMemory &&
      !gameWaiting &&
      !intimateAct;
    if (wantsMore && !continueNext) {
      log.info(
        `[Pipeline] Scene ${lean ? 'has rounds left (lean: fixed rounds)' : 'wants another round'} but ${
          !roundsAllowed
            ? `round cap ${this.ctx.settings.sceneMaxRounds} reached`
            : overBudget()
              ? 'the scene budget is spent'
              : partnerless
                ? 'the only other speaker is the player — waiting for them'
                : gameWaiting
                  ? 'the game is waiting on an interaction — yielding to it'
                  : intimateAct
                    ? 'WickedWhims paces a sexual act by its animations'
                    : 'this path does not continue'
        }`,
      );
    }

    // The scene's driving action is shown above the dialogue in the in-game memories window,
    // but it is never spoken: TTS streams finalLines, which stay pure dialogue, and the paced
    // subtitle block is suppressed. Continuations reuse the synthetic "scene continues"
    // instruction rather than a real action, so they show only the dialogue. A chat beat's
    // action is a direction written for the actors, and the player's line already showed in
    // the game's chat box — neither belongs above the reply.
    const preActionLine = continuingScene || playerLine ? undefined : displayAction;
    // A round of sounds alone has no dialogue text: the row is the action line by itself
    const finalText = preActionLine ? [preActionLine, dialogueText].filter(Boolean).join('\n') : dialogueText;

    // The memory may be persisted here, or later by the mod posting back either the raw
    // scene text or the chat-window-formatted one — key the trace on every shape it can take
    this.recordTrace([finalText, dialogueText, formatSceneForChatWindow(finalText)], {
      pipeline: 'directed_scene',
      exchanges,
      directorDirection: briefingText,
      review: {
        before: toTranscript(performedLines),
        after: toTranscript(reviewedLines),
        usedReviewerCut: useReviewerCut,
      },
    });

    // The reply row's id when a lone sim answers the player (re-priced by applyScores)
    let replyRow: { id: string; simId: string } | undefined;
    const newMemory: MemoryEntity = {
      content: finalText,
      location_id: event.environment.location_id,
      event_type: event.event_type,
    };
    if (playerLine && playerLine.text) {
      // Stored attributed so the next scene's history reads as dialogue rather than
      // an anonymous line of narration
      newMemory.action = toTranscript([playerLine]);
    }
    const interactionName = (event as Partial<InteractionEvent>).interaction_name ?? intimateEvent?.animation_name;
    if (interactionName) {
      newMemory.interaction_name = interactionName;
    }
    if (options.saveMemory) {
      const participants = this.ctx.participantRepository.getParticipants(
        event.sentient_sims.map((sim) => ({ id: sim.sim_id, fullName: sim.name })),
      );
      const modDisplayAction =
        playerLine && options.playerLineDisplaySpeaker
          ? toTranscript([{ ...playerLine, speaker: options.playerLineDisplaySpeaker }])
          : undefined;
      // This save pushes memory_created BEFORE play() marks the scene paced — mark first so
      // the game suppresses the block subtitle and waits for the streamed lines
      if (newMemory.content) {
        markScenePaced(newMemory.content);
      }
      // A lone sim's reply to the player (Twitch chat, the app-saved paths) is that sim's
      // own memory the way a tick thought is: owned, so no other sim's retrieval surfaces a
      // conversation only they could hear, and priced by the scorer's memory score instead
      // of the flat prior. Until 2026-09-21 these rows carried no index at all, so a viewer's
      // question sat in the DB as an unowned, unscored reply. A scene with several
      // performers stays shared — everyone in it heard it.
      const index =
        playerFacing && performers.length === 1
          ? {
              owner: performers[0].sim_id,
              importance:
                this.findScore(sceneScores.scores, performers[0])?.memory ?? heuristicImportance(newMemory.event_type),
            }
          : undefined;
      const saved = this.ctx.memoryRepository.createMemory(
        { memory: newMemory, participants, index },
        { modDisplayAction },
      );
      if (index && saved?.id !== undefined) {
        // Priced by the heuristic while the scorer is still out: re-priced in applyScores
        replyRow = { id: saved.id, simId: performers[0].sim_id };
      }
    }

    // The scene reaches the game one line at a time: the memory block's subtitle is
    // suppressed (paced flag on memory_created) and the renderer streams each line to
    // the mod as it starts playing, with the preaction heading each line's section.
    // The mod watches sims by id: two sims in one household can share a first name,
    // and a speaker label is all a scene line otherwise carries.
    const simIdByName = new Map(event.sentient_sims.map((sim) => [sim.name, sim.sim_id]));
    const participantSimIds = performers.map((sim) => sim.sim_id);

    // The deferred verdict (see the scorer above) lands once the reply is airing AND the
    // scorer has answered, whichever comes second: the thread closes if the beat landed,
    // the conversation action is held, and the rows stored at the heuristic price get the
    // scorer's memory score. The conversation-action hold has to register before the scene
    // can close, so play() holds the scene open (generationStarted) from the moment the
    // audio is handed over until the verdict is in (generationFinished, always).
    let scored: SceneScores | undefined;
    let played = false;
    let monologueRows: Map<string, string> | undefined;
    const applyScores = once(() => {
      try {
        if (sceneStopped()) {
          // The game ended the scene while the scorer ran: the thread closed with it
          // ('stopped'), there is nothing to act on and nothing worth pricing
          log.info(`[Pipeline] Scene ${sceneId} ended in-game before its scores arrived; verdict dropped`);
          return;
        }
        const { scores } = scored ?? noScores;
        if (thread) {
          // The lines went on the thread as the reply aired; this is the verdict alone
          this.ctx.playerConversations.record(thread.key, [], { landed: landedFrom(scores) });
        }
        if (playerLine) {
          this.actOnConversation(
            performers,
            scores,
            monologueBySim,
            playerLine.speaker,
            [...carriedLines, ...(playerLine.text ? [playerLine] : []), ...finalLines],
            options,
            sceneId,
          );
        }
        this.priceStoredRows(performers, scores, monologueRows, replyRow);
      } finally {
        this.ctx.scenePlayback.generationFinished(sceneId);
      }
    });
    const applyWhenReady = () => {
      if (played && scored) {
        applyScores();
      }
    };
    if (deferScores) {
      // Attached before the return path's await, so settle + apply run before the caller
      // (and the continuation) sees the result
      void (async () => {
        try {
          const result = await scoresPromise;
          scored = result;
          settleScores(result);
          applyWhenReady();
        } catch (error) {
          log.warn(`[Pipeline] Scene ${sceneId} deferred scores failed`, error);
        }
      })();
    }

    const play = once(() => {
      if (sceneStopped()) {
        // Ended in-game while this round was still generating (or waiting on a
        // deferred prefetch): none of it describes the world any more
        log.info(`[Pipeline] Scene ${sceneId} ended in-game before playback; not airing it`);
        return;
      }
      if (options.patter && options.signal?.aborted) {
        // The act moved to its next animation (or ended) while this poke was being written
        log.info(`[Patter] scene ${sceneId}: the act moved on before the poke aired; not airing it`);
        return;
      }
      // Inner monologue becomes each sim's own PRIVATE memory the moment the scene
      // actually airs — a canceled prefetch leaves no trace. The shared transcript row
      // still arrives via the mod's POST /memories when the interaction completes.
      // Lean runs every round as its own generation: the thought is stored on the opening
      // round only, or a three-round chat left three near-identical thoughts per Sim
      // (live, 2026-10-29).
      // A patter round's thoughts are never kept: one per poke would bury the act's own
      if ((!lean || !options.continueScene) && !options.patter) {
        monologueRows = this.storeMonologues(event, performers, monologueBySim, sceneScores.scores);
      }
      markScenePaced(finalText);
      if (thread) {
        this.ctx.playerConversations.record(
          thread.key,
          [...(playerLine && playerLine.text ? [playerLine] : []), ...finalLines],
          { landed },
        );
      }
      // The paced memory block is suppressed in-game, so the player's line — which lives on
      // the memory as `action`, not in the streamed reply — would never reach the in-game
      // memories window live (it only shows up on re-hydrate). Send it as the opening scene
      // line: the Flash side appends it to the window, and suppresses the subtitle while the
      // chat window is open. It is not TTS-voiced — the player already said it.
      // DELIBERATELY skips the playback queue: it is receipt feedback for the player's own
      // words, and waiting behind queued scenes would make chat feel unacknowledged.
      if (playerLine && playerLine.text) {
        sendSceneLineToMod({
          speaker: options.playerLineDisplaySpeaker ?? playerLine.speaker,
          text: playerLine.text,
        });
      }
      // Twitch chat's own voice: the question airs as the scene's first TTS line, pre-cast
      // to the configured chat voice. Its subtitle already went out just above, so the
      // renderer skips re-reporting it.
      const spokenQuestion: DialogueLine[] =
        playerLine && options.speakPlayerLine
          ? [
              {
                speaker: options.playerLineDisplaySpeaker ?? playerLine.speaker,
                text: options.speakPlayerLine.spokenText,
                voiceId: options.speakPlayerLine.voiceId,
                skipSceneLine: true,
              },
            ]
          : [];
      // Tagged with who is speaking so the mod can follow the conversation's sims;
      // player personas ('The Voice', 'Chat') match no sim and stay untagged.
      // A long reply airs in sentence-sized chunks (util/airingChunks); the memory row and
      // the chat window keep the whole line
      const castLines = [...spokenQuestion, ...splitLinesForAiring(finalLines)].map((line) => {
        const simId = simIdByName.get(line.speaker);
        return simId ? { ...line, simId } : line;
      });
      // The cast rides along for the appraisal at the scene's close: who was in it, and
      // what they were like going in (the moodlet a talk leaves depends on the sim)
      const sceneCast = event.sentient_sims.map((sim) => ({
        simId: sim.sim_id,
        name: sim.name,
        traits: sim.traits,
        moods: sim.moods,
      }));
      this.ctx.scenePlayback.roundQueued(
        sceneId,
        participantSimIds,
        round,
        castLines,
        finalText,
        sceneCast,
        preActionLine,
      );
      this.playTtsLines(castLines, event.sentient_sims, {
        paced: true,
        priority: playbackOptions.priority,
        preamble: preActionLine ? `(${preActionLine})` : undefined,
        pacedText: finalText,
        sceneId,
        participantSimIds,
      });
      if (deferScores) {
        // The audio is with the renderer: hold the scene open for the verdict
        this.ctx.scenePlayback.generationStarted(sceneId);
        played = true;
        applyWhenReady();
      }
      if (continueNext) {
        log.info(
          `[Pipeline] Scene round ${round + 1}/${this.ctx.settings.sceneMaxRounds}: continuing the conversation`,
        );
        const nextRoundLines = [...carriedLines, ...(playerLine ? [playerLine] : []), ...finalLines];
        // Fire-and-forget: the continuation is its own generation (queueSceneRound)
        void this.queueSceneRound(event, options, playbackOptions, {
          round: round + 1,
          carriedLines: nextRoundLines,
          // Lean: the facts round 1 computed ride along (see DirectedGenerationOptions)
          factsBySim: lean ? factsBySim : undefined,
          sceneId,
        });
      }
      if (intimateEvent?.ww_event_type === WWEventType.ACTIVE) {
        // A Wicked Whims act gets no continuation (above); the patter holds this animation's
        // scene open and pokes one more round, one Sim at a time, every stretch of quiet until
        // the next animation or the act's end (WickedWhimsPatter). An animation only: the ask
        // and the walk-up are not the act
        const actLines = [...carriedLines, ...finalLines];
        this.ctx.wwPatter.roundAired({
          event: intimateEvent,
          sceneId,
          round,
          // The cast lines carry each speaker's id, so the first poke goes to whoever did not
          // speak last
          lines: [...carriedLines, ...castLines],
          speakerIds: speakers.map((sim) => sim.sim_id),
          poke: (speakerId, pokeSignal) =>
            this.queueSceneRound(event, options, playbackOptions, {
              round: round + 1,
              carriedLines: actLines,
              factsBySim: lean ? factsBySim : undefined,
              sceneId,
              patter: { speakerId, signal: pokeSignal },
            }),
        });
      }
    });
    if (playbackOptions.deferPlayback) {
      playbackOptions.onPlaybackReady?.(play);
    } else {
      play();
    }
    if (deferScores) {
      // The audio is already playing; this wait only keeps the result (its exchanges, the
      // trace that holds them by reference, the bench) and the queue slot as they were
      await scoresPromise;
    }

    return {
      status: InteractionEventStatus.GENERATED,
      text: formatSceneForChatWindow(finalText),
      request: exchanges.at(-1)?.request,
      exchanges,
      memory: newMemory,
    };
  }

  // The next round of a scene already airing: a lean continuation, or a Wicked Whims patter
  // round (one Sim, the patter line). Its lines join the scene's shared memory row when the
  // scene closes (ScenePlaybackRegistry). Registered as in-flight so the scene is not declared
  // finished while a round is still being written, and so a stop from the game reaches it.
  // Queued (priority FIFO lane) rather than run bare so a later-requested generation can never
  // finish and air before this round; the caller does not await it, so the enclosing queue job
  // completes and drain() picks this round up next (no deadlock at concurrency 1).
  private queueSceneRound(
    event: SSEvent,
    options: DirectedGenerationOptions,
    playbackOptions: PlaybackOptions,
    next: {
      round: number;
      carriedLines: DialogueLine[];
      factsBySim?: Map<string, string>;
      sceneId: string;
      // A patter round: who speaks, and the patter's own stop (a new animation, the act's end)
      patter?: { speakerId: string; signal: AbortSignal };
    },
  ): Promise<void> {
    const { round, sceneId, patter } = next;
    const what = patter ? 'patter round' : 'round';
    const sceneSignal = this.ctx.scenePlayback.generationStarted(sceneId);
    let yieldedToGame: AbortSignal | undefined;
    return this.ctx.generationQueue
      .runExclusive(
        ({ yielded }) => {
          yieldedToGame = yielded;
          const signals = [sceneSignal, yielded, patter?.signal].filter((signal): signal is AbortSignal =>
            Boolean(signal),
          );
          return this.runDirectedGeneration(
            event,
            {
              ...options,
              continueScene: true,
              playerLine: undefined,
              speakPlayerLine: undefined,
              round,
              carriedLines: next.carriedLines,
              factsBySim: next.factsBySim,
              sceneId,
              // Nobody is blocked on a continuation, so it has no deadline. Only the
              // game's stop, or an interaction the game is waiting on, can cut it.
              deadlineAt: undefined,
              signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
              patter: Boolean(patter),
              speakerIds: patter ? [patter.speakerId] : undefined,
            },
            { ...playbackOptions, deferPlayback: false, onPlaybackReady: undefined },
          );
        },
        { priority: true, yieldsToBlocking: true },
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        if (error instanceof SceneAbortedError) {
          log.info(
            yieldedToGame?.aborted
              ? `[Pipeline] Scene ${sceneId} yielded to an interaction the game is waiting on; ${what} ${round} dropped`
              : patter?.signal.aborted
                ? `[Patter] scene ${sceneId}: the act moved on mid-request; ${what} ${round} dropped`
                : `[Pipeline] Scene ${sceneId} ended in-game mid-request; ${what} ${round} dropped`,
          );
          return;
        }
        log.warn(`[Pipeline] Scene ${what} ${round} failed`, error);
      })
      .finally(() => {
        this.ctx.scenePlayback.generationFinished(sceneId);
      });
  }

  // Completion path for a directed scene with no dialogue: no reviewer. The thought IS the
  // scene — scored by the reflection stage and recorded as a thought ("<Name> (thinking):"),
  // typed 'monologue' so it stays out of shared scene history, with the memories POST
  // stamping single-participant monologue rows with their owner. A lone sim who can speak
  // (`aloud`) also says it in their own voice, subtitled as "<Name> (to self):" via the
  // paced scene-line stream; a cast with speech switched off keeps it to text.
  private async finishMonologueScene(
    event: SSEvent,
    options: DirectedGenerationOptions,
    playbackOptions: PlaybackOptions,
    scene: {
      performances: { performer: SentientSim; think?: string }[];
      aloud: boolean;
      sharedScene: string;
      sceneAction: string;
      // The beat without the actors' scaffolding — what the memory row may show
      displayAction?: string;
      directorDirection: string;
      exchanges: LLMExchange[];
      // Lean pipeline: no scores call. The thought is stored (no score = storable) and the
      // idle-lane annotator prices it, as it does every unscored row.
      lean?: boolean;
    },
  ): Promise<InteractionEventResult> {
    const { aloud, sharedScene, sceneAction, displayAction, directorDirection, exchanges } = scene;
    const thoughts = scene.performances.filter((entry): entry is { performer: SentientSim; think: string } =>
      Boolean(entry.think && entry.think.length > 1),
    );
    if (thoughts.length === 0) {
      log.error(
        `No inner monologue produced for ${scene.performances.map((entry) => entry.performer.name).join(', ')}`,
      );
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    const intimateEvent = event.event_type === SSEventType.WICKED_WHIMS ? (event as WWInteractionEvent) : undefined;
    const intimateProblem = intimateEvent
      ? this.intimateSceneProblem(
          event,
          thoughts.map(({ think }) => think),
        )
      : undefined;
    if (intimateProblem) {
      log.warn(
        `[Pipeline] Discarded ${event.event_type} thought (${intimateProblem}): ${thoughts[0].think.slice(0, 160)}`,
      );
      return { status: InteractionEventStatus.NOOP, exchanges };
    }

    // A thought this Sim has just said aloud is not said again
    if (aloud) {
      const [{ performer, think }] = thoughts;
      if (this.thoughtsAloud.repeats(performer.sim_id, think)) {
        log.info(`[Pipeline] ${performer.name}'s thought repeats one just said aloud; not said again: ${think}`);
        return { status: InteractionEventStatus.NOOP, exchanges };
      }
      this.thoughtsAloud.note(performer.sim_id, think);
      if (intimateEvent) {
        this.soloActThoughts.note(performer.sim_id, think);
      }
    }

    const sceneScores: { scores: Map<string, SceneScore>; exchange?: LLMExchange } = scene.lean
      ? { scores: new Map() }
      : await this.runSceneScores(
          sharedScene || sceneAction,
          '',
          thoughts.map(({ performer, think }) => ({ name: performer.name, think })),
          options.directorModel,
          actionTypeForEvent(event.event_type),
        );
    if (sceneScores.exchange) {
      exchanges.push(sceneScores.exchange);
    }
    if (sceneScores.scores.size > 0) {
      const summary = [...sceneScores.scores.entries()]
        .map(
          ([name, score]) =>
            `${name}: memory ${score.memory}, action ${score.action}${score.action_reason ? ` (${score.action_reason})` : ''}`,
        )
        .join('; ');
      log.info(`[Pipeline] Scene scores — ${summary}`);
    }
    if (!options.silentThought) {
      // A reaction's thought is a note in the margin, not a beat that leaves the Sim wanting
      this.armCognitionDesires(
        event,
        sceneScores.scores,
        new Map(thoughts.map(({ performer, think }) => [performer.name, think])),
      );
    }

    const interactionName = (event as Partial<InteractionEvent>).interaction_name ?? intimateEvent?.animation_name;
    const rows = thoughts.map(({ performer, think }) => {
      const text = `${performer.name} (thinking): ${think}`;
      const memory: MemoryEntity = {
        content: text,
        location_id: event.environment.location_id,
        event_type: 'monologue',
        // The beat that drove the thought heads the row in the memories window — the bare
        // beat, never the director's instructions to the actor
        action: displayAction ?? sceneAction,
      };
      if (interactionName) {
        memory.interaction_name = interactionName;
      }
      return { performer, think, text, memory };
    });
    const finalText = rows.map((row) => row.text).join('\n');

    this.recordTrace([finalText, formatSceneForChatWindow(finalText)], {
      pipeline: 'directed_scene',
      exchanges,
      directorDirection,
    });

    // A solo beat is the same inner voice the cognition tick produces, so it keeps to the
    // same bar: routine narration ("I put the seed in the ground") is thought, but never
    // written down. Without this a sim alone filed a memory row for every chore she
    // finished, burying the real beats and feeding her own small talk back through recall.
    rows.forEach(({ performer, memory }) => {
      const score = this.findScore(sceneScores.scores, performer);
      const memoryScore = score?.memory;
      const storable = memoryScore === undefined || memoryScore >= thoughtMemoryFloor;
      if (!storable) {
        log.info(`[Pipeline] ${performer.name}'s thought scored ${memoryScore}; not stored`);
      }
      if (options.saveMemory && storable) {
        const participants = this.ctx.participantRepository.getParticipants([
          { id: performer.sim_id, fullName: performer.name },
        ]);
        // The monologue row reaches the mod's memories window live as the sim's thought;
        // the mod keeps monologue rows off the subtitle/pause path.
        this.ctx.memoryRepository.createMemory({
          memory,
          participants,
          // Lean has no scorer: the heuristic stands in (see storeMonologues)
          index: { owner: performer.sim_id, importance: score?.memory ?? heuristicImportance('monologue') },
        });
      }
    });

    // Aloud, the thought plays as a self-directed aside: marking the scene paced suppresses
    // the memory block's "(thinking)" subtitle when the mod POSTs the memory back, and the
    // renderer streams one "(to self)" line to the game timed to the sim's own voice. Only
    // the on-screen delivery changes — the memory row above still remembers it as a thought.
    // Silent, the memory row is the whole delivery.
    const play = once(() => {
      if (aloud) {
        const [{ performer, think }] = rows;
        markScenePaced(finalText);
        this.playTtsLines(
          [splitVoiceTags({ speaker: `${performer.name} (to self)`, text: think })],
          event.sentient_sims,
          {
            paced: true,
            pacedText: finalText,
          },
        );
      }
      return true;
    });
    if (playbackOptions.deferPlayback) {
      playbackOptions.onPlaybackReady?.(play);
    } else {
      play();
    }

    return {
      status: InteractionEventStatus.GENERATED,
      text: formatSceneForChatWindow(finalText),
      exchanges,
      memory: rows[0].memory,
    };
  }

  // The D/M/R "Reflection" stage: one cheap call that scores the scene per character —
  // memory (1-10 importance, the same scale the annotator uses) and action (1-10 desire
  // to change course, judged mostly from the private thoughts). Best-effort: a failed or
  // unparseable call returns empty scores and the pipeline continues without them.
  private async runSceneScores(
    sceneBriefing: string,
    dialogueText: string,
    performances: { name: string; think?: string }[],
    model?: string,
    interactionActionType?: AIActionType,
    playerFacing?: { speaker: string },
    control: OneShotOptions = {},
  ): Promise<{ scores: Map<string, SceneScore>; exchange?: LLMExchange }> {
    const names = performances.map((performance) => performance.name);
    if (names.length === 0) {
      return { scores: new Map() };
    }
    const systemPrompt = buildSceneSalienceSystemPrompt({ names, playerFacing });

    const thoughts = performances
      .filter((performance) => performance.think)
      .map((performance) => `${performance.name} (thinking, privately): ${performance.think}`)
      .join('\n');
    const userText = `The scene:\n${sceneBriefing}${dialogueText ? `\n\nThe dialogue:\n${dialogueText}` : ''}${
      thoughts ? `\n\nPrivate thoughts:\n${thoughts}` : ''
    }`;
    try {
      const oneShot = await this.runOneShot(
        'Scene Scores',
        systemPrompt,
        userText,
        300,
        model,
        AIActionType.DIRECTED_SCENE_SCORES,
        interactionActionType,
        { ...control, stageId: StageId.LIMBIC_SALIENCE },
      );
      this.logExchange(oneShot.exchange);
      const scores = parseSceneScores(oneShot.text, names);
      if (scores.size === 0) {
        log.warn(`[Pipeline] Scene scores unparseable: ${oneShot.text.slice(0, 200)}`);
      }
      return { scores, exchange: oneShot.exchange };
    } catch (error) {
      if (error instanceof SceneAbortedError) {
        throw error;
      }
      log.warn('[Pipeline] Scene scores stage failed; continuing without scores', error);
      return { scores: new Map() };
    }
  }

  // The open conversation thread between these sims and this speaker, if any
  private openConversation(simIds: string[], speaker: string | undefined): PlayerConversation | undefined {
    if (!speaker || simIds.length === 0) {
      return undefined;
    }
    try {
      const existing = this.ctx.playerConversations.get(PlayerConversationService.keyFor(simIds, speaker));
      return existing && !existing.closed ? existing : undefined;
    } catch {
      return undefined;
    }
  }

  // The conversation thread a player-facing round belongs to: resumed or started on an
  // opening round, looked up (never started) on a Continue. None for a measurement
  // (standalone), a sim-to-sim scene, or a scene's own continuation.
  private conversationFor(event: SSEvent, options: DirectedGenerationOptions): PlayerConversation | undefined {
    const { playerLine } = options;
    if (!playerLine || options.standalone) {
      return undefined;
    }
    // Only a sim who can answer aloud holds a thread; a pet with speech off replies in
    // thought once and there is nothing for the scorer to close
    const performers = event.sentient_sims.filter((sim) => sim.name !== playerLine.speaker && canSpeak(this.ctx, sim));
    if (performers.length === 0) {
      return undefined;
    }
    const simIds = performers.map((sim) => sim.sim_id);
    if (options.continueScene) {
      return this.openConversation(simIds, playerLine.speaker);
    }
    try {
      const { conversation, resumed } = this.ctx.playerConversations.begin({
        simIds,
        simNames: performers.map((sim) => sim.name),
        speaker: playerLine.speaker,
      });
      if (resumed) {
        log.info(
          `[Conversation] ${playerLine.speaker} -> ${performers.map((sim) => sim.name).join(' & ')}: ` +
            `continuing thread ${conversation.sceneId} (${conversation.lines.length} lines so far)`,
        );
      }
      return conversation;
    } catch (error) {
      // A context without the service (tests, an older wiring) replies as before
      log.debug(`[Conversation] no thread for this reply: ${String(error)}`);
      return undefined;
    }
  }

  // The sim's live <STATUS>/<TODAYS_PLAN> as the cognition tick renders it; '' when the mod
  // has reported nothing for them (older mod, an alias-only Twitch target)
  private selfStatusBlock(simId: string): string {
    try {
      const entry = this.ctx.simStateCache.getSim(simId);
      if (!entry) {
        return '';
      }
      const absoluteDay = this.ctx.simStateCache.getReport()?.lot?.clock?.absolute_day;
      // Today's plan comes from the autonomy tier (ext.selfStatusPlan); none without it
      const planBlock: TodaysPlanBlock | undefined =
        entry.is_household !== false && absoluteDay !== undefined
          ? this.ctx.ext.selfStatusPlan?.(simId, absoluteDay)
          : undefined;
      return formatSelfStatus(entry, planBlock);
    } catch {
      return '';
    }
  }

  // The scorer keys its verdicts by the name it was given, which is the performer's; a
  // first-name key is accepted only when it is unambiguous
  private findScore(scores: Map<string, SceneScore>, sim: SentientSim): SceneScore | undefined {
    const exact = scores.get(sim.name);
    if (exact) {
      return exact;
    }
    const matches = [...scores.entries()].filter(([name]) =>
      sim.name.toLowerCase().startsWith(`${name.toLowerCase()} `),
    );
    return matches.length === 1 ? matches[0][1] : undefined;
  }

  // A player-facing beat's action verdicts go to CognitionService.actOnConversation, which
  // holds them until this scene has finished airing and then stages the Action Scene over
  // the sim's vocabulary minus the idle verbs nobody mentioned (D, 2026-09-21; tamed
  // 2026-09-22). Fire and forget; a missing cognition service must never break the reply.
  private actOnConversation(
    performers: SentientSim[],
    scores: Map<string, SceneScore>,
    monologueBySim: Map<string, string>,
    speaker: string,
    lines: DialogueLine[],
    options: DirectedGenerationOptions,
    sceneId: string,
  ) {
    const transcript = toTranscript(lines);
    performers.forEach((sim) => {
      const score = this.findScore(scores, sim);
      if (!score) {
        return;
      }
      const conversationActions = this.ctx.ext.conversationActions;
      if (!conversationActions) {
        return;
      }
      try {
        void conversationActions
          .actOnConversation(sim.sim_id, {
            score: score.action,
            reason: score.action_reason,
            thought: monologueBySim.get(sim.sim_id),
            speaker,
            transcript,
            sceneId,
            suggestOnly: options.suggestActionsOnly,
          })
          .then((result) => {
            options.onConversationAction?.({
              simId: sim.sim_id,
              acted: result.acted,
              action: result.action,
              target: result.target,
            });
            return result;
          })
          .catch((error: unknown) => {
            log.debug(`[Pipeline] conversation action for ${sim.name} failed: ${String(error)}`);
          });
      } catch (error) {
        log.debug(`[Pipeline] could not stage a conversation action for ${sim.name}: ${String(error)}`);
      }
    });
  }

  // A scene's action scores feed Full Autonomy: every participant whose score crossed
  // the threshold gets an armed desire in CognitionService — the next eligible tick
  // stages their Action Scene from a fresh snapshot. NPCs included: whoever was in the
  // scene can act on it. Best-effort; a missing cognition service must never break a scene.
  private armCognitionDesires(event: SSEvent, scores: Map<string, SceneScore>, monologueBySim: Map<string, string>) {
    // AUTONOMY (ext.conversationActions): no tier, no desires to arm
    const conversationActions = this.ctx.ext.conversationActions;
    if (!conversationActions) {
      return;
    }
    scores.forEach((score, name) => {
      // Scores come back from the model keyed by NAME STRING; mapping that back to a
      // sim must be ambiguity-safe or a name collision arms the WRONG sim's next
      // action (live 2026-08-26: an infant credited with an adult's go_out). Exactly
      // one exact match wins; failing that, exactly one first-name-prefix match; still
      // ambiguous means better no desire than the wrong sim's.
      let matches = event.sentient_sims.filter((candidate) => candidate.name === name);
      if (matches.length === 0) {
        const prefix = `${name.toLowerCase()} `;
        matches = event.sentient_sims.filter((candidate) => candidate.name.toLowerCase().startsWith(prefix));
      }
      if (matches.length !== 1) {
        if (matches.length > 1) {
          log.warn(`[Pipeline] scene score for "${name}" matches ${matches.length} sims — skipping, not guessing`);
        }
        return;
      }
      const sim = matches[0];
      try {
        conversationActions.armDesireFromScene(sim.sim_id, {
          score: score.action,
          reason: score.action_reason,
          thought: monologueBySim.get(sim.sim_id),
        });
      } catch (error) {
        log.debug(`[Pipeline] could not arm cognition desire for ${name}: ${String(error)}`);
      }
    });
  }

  // Each performer's inner monologue is stored as their own private memory row: owned in
  // memory_index (no other sim's retrieval can surface it), importance from the scene's
  // memory score when the scores stage delivered one, else the type's heuristic: the lean
  // pipeline runs no scorer, the idle-lane annotator never gets a quiet slot while the
  // cognition tick runs (3 of 34 rows rated in 12 min, 2026-10-27), and the annotator
  // keeps any numeric stamp as final, so the stamp here is the row's rating. Never
  // notifies the mod — thoughts are not subtitles. Must never break playback.
  // Returns the stored row id per sim id (a row the repository refused, or folded into an
  // earlier duplicate, is still a row and may be re-priced)
  private storeMonologues(
    event: SSEvent,
    performers: SentientSim[],
    monologueBySim: Map<string, string>,
    scores: Map<string, SceneScore>,
  ): Map<string, string> {
    const rows = new Map<string, string>();
    performers.forEach((sim) => {
      const think = monologueBySim.get(sim.sim_id);
      if (!think) {
        return;
      }
      try {
        // Pushed to the mod so the memories window shows the thought live under the
        // sim's lines; the mod keeps monologue rows off the subtitle/pause path.
        const row = this.ctx.memoryRepository.createMemory({
          memory: {
            content: think,
            location_id: event.environment.location_id,
            event_type: 'monologue',
          },
          participants: [{ id: sim.sim_id }],
          index: { owner: sim.sim_id, importance: scores.get(sim.name)?.memory ?? heuristicImportance('monologue') },
        });
        if (row?.id !== undefined) {
          rows.set(sim.sim_id, row.id);
        }
      } catch (error) {
        log.warn(`[Pipeline] Failed to store monologue for ${sim.name}`, error);
      }
    });
    return rows;
  }

  // A reply that aired before its scores (runDirectedGeneration) stored its rows at the
  // type heuristic, and the annotator keeps a numeric stamp as final, so the scorer's
  // memory score is written over the stamp here once it arrives. Owner and day are kept
  // by upsertIndex.
  private priceStoredRows(
    performers: SentientSim[],
    scores: Map<string, SceneScore>,
    monologueRows?: Map<string, string>,
    replyRow?: { id: string; simId: string },
  ) {
    performers.forEach((sim) => {
      const importance = this.findScore(scores, sim)?.memory;
      if (importance === undefined) {
        return;
      }
      const ids = [monologueRows?.get(sim.sim_id), replyRow?.simId === sim.sim_id ? replyRow.id : undefined].filter(
        (id): id is string => Boolean(id),
      );
      ids.forEach((id) => {
        try {
          this.ctx.memoryIndexRepository.upsertIndex({ memory_id: id, importance });
        } catch (error) {
          log.warn(`[Pipeline] Failed to re-price memory ${id} for ${sim.name}`, error);
        }
      });
    });
  }

  async runClassification(
    classificationRequest: ClassificationRequest,
    actionType: AIActionType = AIActionType.CLASSIFICATION,
  ): Promise<InteractionEventResult> {
    const providerConfig = this.ctx.providerConfigs.getConfigForAction(actionType);
    const apiType: ApiType = providerConfig.apiType;

    // The override seam sits before the classifier substitution, so an overriding prompt
    // can still carry the {classifiers} placeholder and get the live list in it.
    const systemPrompt = promptFor(
      StageId.CLASSIFICATION,
      defaultClassificationPrompt,
      this.ctx.settings.stagePromptOverrides,
    ).replaceAll('{classifiers}', classificationRequest.classifiers.join(', '));

    let oneShotRequest: OneShotRequest = {
      systemPrompt,
      messages: classificationRequest.messages,
      maxResponseTokens: 15,
      maxTokens: 3900,
      guidedChoice: classificationRequest.classifiers,
    };

    getInputFormatters(apiType).forEach((formatter) => {
      oneShotRequest = formatter.formatOneShotRequest(oneShotRequest);
    });

    const openAIRequestBuilder = new OpenAIRequestBuilder(this.ctx.getTokenCounter(apiType));
    const openAIRequest = openAIRequestBuilder.buildOneShotOpenAIRequest(oneShotRequest);
    openAIRequest.model = providerConfig.model;
    openAIRequest.apiType = apiType;
    openAIRequest.reasoningEffort = providerConfig.reasoningEffort;
    openAIRequest.purpose = actionType === AIActionType.BUFF ? 'buff_classification' : actionType;

    const response = await this.ctx.aiExchangeLog.runLabeled(
      `Classification: ${classificationRequest.name}`,
      actionType,
      () => this.ctx.getGenerationService(apiType).sentientSimsGenerate(openAIRequest),
      StageId.CLASSIFICATION,
    );

    const output = cleanAIClassificationOutput(response.text);

    let status: InteractionEventStatus = InteractionEventStatus.UNCLASSIFIED;

    if (classificationRequest.classifiers.includes(output.toLowerCase())) {
      status = InteractionEventStatus.CLASSIFIED;
    }

    return {
      status,
      text: output,
      request: response.request,
    };
  }

  async runBuff(event: BuffEventRequest) {
    // A thread with the player is judged whole when it closes (ApiContext's onClosed), and
    // threads ride the directed path: with both on, a buff from here is a second moodlet
    if (this.ctx.settings.conversationMoodletsEnabled && this.ctx.settings.directedScenesEnabled) {
      log.info(`[Scene Moodlets] chat window closed for ${event.name}: the thread's close judges it`);
      return;
    }

    // The whole buff pipeline (classification + description) follows the BUFF override
    const classificationResult = await this.runClassification(
      {
        name: event.name,
        classifiers: event.classifiers,
        messages: event.messages,
      },
      AIActionType.BUFF,
    );

    if (classificationResult.status !== InteractionEventStatus.CLASSIFIED || !classificationResult.text) {
      return;
    }

    sendChatGeneration(classificationResult);

    const buffDescriptionResult = await this.runBuffDescription({
      name: event.name,
      mood: classificationResult.text,
      messages: event.messages,
    });

    if (buffDescriptionResult.status !== InteractionEventStatus.GENERATED || !buffDescriptionResult.text) {
      return;
    }

    sendChatGeneration(buffDescriptionResult);

    const modAddBuff: ModAddBuff = {
      type: ModWebsocketMessageType.ADD_BUFF,
      sim_id: event.sim_id,
      mood: classificationResult.text,
      buff_description: buffDescriptionResult.text,
    };

    sendModNotification(modAddBuff);
  }

  async runBuffDescription(buffRequest: BuffDescriptionRequest): Promise<InteractionEventResult> {
    const providerConfig = this.ctx.providerConfigs.getConfigForAction(AIActionType.BUFF);
    const apiType: ApiType = providerConfig.apiType;

    const systemPrompt = `\
You will write a game buff description that will be displayed about the character ${buffRequest.name}.
${buffRequest.name} has just completed chatting and is feeling ${buffRequest.mood} from the conversation.
Use the details of the conversation to craft the buff description to tell why ${buffRequest.name} is feeling ${buffRequest.mood}.
Return only the description text itself without any commentary or formatting without breaking the 4th wall.
Write me a buff description based on the conversation so that ${buffRequest.name} knows why they have received the "${buffRequest.mood}" buff based on this conversation:\n
`;

    let oneShotRequest: OneShotRequest = {
      systemPrompt: promptFor(
        StageId.BUFF,
        'Response to the request without extra commentary or formatting, only return the answer to the request.',
        this.ctx.settings.stagePromptOverrides,
      ),
      messages: buffRequest.messages,
      userPreResponse: systemPrompt,
      assistantPreResponse: `Buff Title: ${buffRequest.mood}\nBuff Description: ${buffRequest.name} is feeling ${buffRequest.mood} because`,
      maxResponseTokens: 90,
      maxTokens: 3900,
    };

    getInputFormatters(apiType).forEach((formatter) => {
      oneShotRequest = formatter.formatOneShotRequest(oneShotRequest);
    });

    const openAIRequestBuilder = new OpenAIRequestBuilder(this.ctx.getTokenCounter(apiType));
    const openAIRequest = openAIRequestBuilder.buildOneShotOpenAIRequest(oneShotRequest);
    openAIRequest.model = providerConfig.model;
    openAIRequest.apiType = apiType;
    openAIRequest.reasoningEffort = providerConfig.reasoningEffort;
    openAIRequest.purpose = 'buff_description';

    const response = await this.ctx.aiExchangeLog.runLabeled(
      `Buff Description: ${buffRequest.name}`,
      AIActionType.BUFF,
      () => this.ctx.getGenerationService(apiType).sentientSimsGenerate(openAIRequest),
      StageId.BUFF,
    );

    const output = `${buffRequest.name} is feeling ${buffRequest.mood} because ${cleanupAIOutput(response.text)}`;

    return {
      status: InteractionEventStatus.GENERATED,
      text: output,
      request: response.request,
    };
  }

  async getModels(apiType?: ApiType): Promise<AIModel[]> {
    const resolvedApiType = apiType ?? this.ctx.providerConfigs.getDefaultConfig().apiType;
    const models = await this.ctx.getGenerationService(resolvedApiType).getModels();
    if (resolvedApiType !== ApiType.SentientSimsAI) {
      return models;
    }
    return models.filter((model) => !(model.name in retiredSentientSimsAIModels));
  }

  // The scene runs on the stand-in line, so the mod never hears UNMAPPED_INTERACTION and
  // never asks for the mapping popup. The renderer shows this one to mappers only.
  private offerStandInMapping(event: InteractionEvent, standIn: string) {
    if (!this.ctx.settings.mappingNotificationEnabled || event.sentient_sims.length > 2) {
      return;
    }
    const mappingEvent: InteractionMappingEvent = {
      ...event,
      event_type: SSEventType.INTERACTION_MAPPING,
      status: InteractionEventStatus.UNMAPPED_INTERACTION,
      testing_action: standIn,
      stand_in: true,
    };
    notifyMapInteraction(mappingEvent);
  }

  async handleInteractionMapping(event: InteractionMappingEvent) {
    if (event.status === InteractionEventStatus.IGNORED) {
      log.debug(`Interaction mapped to ignored: ${event.interaction_name}`);
      await this.ctx.interactions.updateUnmappedInteraction({
        name: event.interaction_name,
        event,
        ignored: true,
      });
      return { status: InteractionEventStatus.IGNORED };
    }

    if (event.status === InteractionEventStatus.UNMAPPED_INTERACTION) {
      log.debug(`Unmapped interaction will be mapped: ${event.interaction_name}`);
      if (event.sentient_sims.length <= 2) {
        notifyMapInteraction(event);
        return { status: InteractionEventStatus.MAPPING_INTERACTION };
      }
      log.debug(
        `Interaction ${event.interaction_name} has more than 2 sims: ${event.sentient_sims.length}, mapping isnt supported yet for more than 2.`,
      );
    }

    log.debug(`NOOP interaction mapping: ${event.interaction_name}`);
    return { status: InteractionEventStatus.NOOP };
  }

  playTts(text: string, sims?: SentientSim[]) {
    playTTS(text, sims, this.voiceCastingOptions(sims));
  }

  playTtsLines(
    lines: DialogueLine[],
    sims?: SentientSim[],
    options?: {
      paced?: boolean;
      preamble?: string;
      pacedText?: string;
      priority?: boolean;
      sceneId?: string;
      participantSimIds?: string[];
    },
  ) {
    playTTSLines(lines, sims, { ...options, ...this.voiceCastingOptions(sims) });
  }

  // Which provider's voices to cast per sim, plus the voices the user pinned to these
  // sims in the Sims tab. Best effort: TTS should still play with automatically cast
  // voices if the save database isn't loaded.
  private voiceCastingOptions(sims?: SentientSim[]): PlayTTSVoiceOptions {
    const voiceType = voiceTypeForTTS(this.ctx.settings.ttsApiType, this.ctx.settings.sentientSimsAITtsSettings.model);
    if (!voiceType || !sims || sims.length === 0) {
      return { voiceType };
    }

    // The mood-tag switch lives with the ElevenLabs settings; it is the only provider
    // whose models read the tag, so it is the only one whose setting is consulted
    const moodTags =
      voiceType === VoiceType.ElevenLabs ? (this.ctx.settings.elevenLabsTtsSettings.moodTags ?? true) : true;
    try {
      return {
        voiceType,
        moodTags,
        voiceOverrides: this.ctx.participantRepository.getParticipantVoices(
          sims.map((sim) => sim.sim_id),
          voiceType,
        ),
      };
    } catch (err) {
      log.warn('Unable to look up per-sim voice overrides', err);
      return { voiceType, moodTags };
    }
  }
}
