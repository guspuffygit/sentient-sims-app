import {
  buildElevenLabsDialogueRequest,
  buildElevenLabsLineRequest,
  buildElevenLabsSpeechRequest,
  dialogueContext,
  ELEVENLABS_DIALOGUE_CONTEXT_CHARS,
  elevenLabsLineText,
  ElevenLabsTimestampChunk,
  isElevenLabsV3,
  isElevenLabsV4,
  ndjsonTimestampChunks,
  parseTimestampsJson,
  supportsAudioTags,
  supportsSpeechContext,
  timestampChunkAudio,
  usesDialogueEndpoint,
} from 'main/sentient-sims/clients/ElevenLabsTTSRequest';
import {
  defaultElevenLabsTTSSettings,
  defaultElevenLabsVoiceSettings,
  ElevenLabsOutputFormat,
  ElevenLabsSpeechModel,
  ElevenLabsTTSSettings,
  toSpeechModel,
} from 'main/sentient-sims/models/ElevenLabsTTSSettings';
import { buildElevenLabsVoiceRequest, toElevenLabsVoiceInfo } from 'main/sentient-sims/clients/ElevenLabsVoiceRequest';
import { elevenLabsErrorMessage } from 'main/sentient-sims/clients/ElevenLabsError';
import { DialogueLine } from 'main/sentient-sims/formatter/PromptFormatter';
import { defaultElevenLabsEndpoint } from 'main/sentient-sims/constants';
import { elevenLabsVoiceCatalog } from 'main/sentient-sims/formatter/ElevenLabsVoiceCasting';
import {
  currentElevenLabsVoiceId,
  retiredElevenLabsVoices,
} from 'main/sentient-sims/formatter/RetiredElevenLabsVoices';

const rachelVoiceId = '21m00Tcm4TlvDq8ikWAM';

describe('retired ElevenLabs voices', () => {
  const catalogIds = new Set(elevenLabsVoiceCatalog.map((voice) => voice.voiceId));

  it('replaces a retired voice only with a catalog voice', () => {
    retiredElevenLabsVoices.forEach((voice) => {
      expect(catalogIds.has(voice.voiceId)).toBe(false);
      if (voice.replacedBy) {
        expect(catalogIds.has(voice.replacedBy)).toBe(true);
      }
    });
  });

  it('leaves current and unknown voice ids alone', () => {
    expect(currentElevenLabsVoiceId(rachelVoiceId)).toEqual(rachelVoiceId);
    expect(currentElevenLabsVoiceId('myOwnClonedVoice')).toEqual('myOwnClonedVoice');
    catalogIds.forEach((voiceId) => {
      expect(currentElevenLabsVoiceId(voiceId)).toEqual(voiceId);
    });
  });

  it('speaks a pinned Default voice as its replacement', () => {
    const sarah = 'EXAVITQu4vr4xnSDxMaL';
    const talia = 'OZ0L6eISlOejga3XjDFt';
    const params = {
      text: 'Hello.',
      voiceId: sarah,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'key',
      settings: defaultElevenLabsTTSSettings,
    };

    expect(buildElevenLabsSpeechRequest(params).url).toEqual(`${defaultElevenLabsEndpoint}/text-to-speech/${talia}`);
    expect(buildElevenLabsDialogueRequest(params).body.inputs[0].voice_id).toEqual(talia);
  });
});

function settings(overrides?: Partial<ElevenLabsTTSSettings>): ElevenLabsTTSSettings {
  return { ...defaultElevenLabsTTSSettings, ...overrides };
}

function buildRequest(text: string, voiceId: string, ttsSettings: ElevenLabsTTSSettings) {
  return buildElevenLabsSpeechRequest({
    text,
    voiceId,
    endpoint: defaultElevenLabsEndpoint,
    apiKey: 'test-key',
    settings: ttsSettings,
  });
}

describe('ElevenLabs speech model', () => {
  it('accepts eleven_v3', () => {
    expect(toSpeechModel('eleven_v3')).toEqual(ElevenLabsSpeechModel.ELEVEN_V3);
    expect(isElevenLabsV3(ElevenLabsSpeechModel.ELEVEN_V3)).toBe(true);
    expect(isElevenLabsV3(ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toBe(false);
  });

  it('accepts eleven_v3_conversational and treats it as v3', () => {
    expect(toSpeechModel('eleven_v3_conversational')).toEqual(ElevenLabsSpeechModel.ELEVEN_V3_CONVERSATIONAL);
    expect(isElevenLabsV3(ElevenLabsSpeechModel.ELEVEN_V3_CONVERSATIONAL)).toBe(true);
  });

  it('accepts eleven_v4 and eleven_v4_turbo as v4, not v3', () => {
    expect(toSpeechModel('eleven_v4')).toEqual(ElevenLabsSpeechModel.ELEVEN_V4);
    expect(toSpeechModel('eleven_v4_turbo')).toEqual(ElevenLabsSpeechModel.ELEVEN_V4_TURBO);
    expect(isElevenLabsV4(ElevenLabsSpeechModel.ELEVEN_V4)).toBe(true);
    expect(isElevenLabsV4(ElevenLabsSpeechModel.ELEVEN_V4_TURBO)).toBe(true);
    expect(isElevenLabsV4(ElevenLabsSpeechModel.ELEVEN_V3)).toBe(false);
    expect(isElevenLabsV3(ElevenLabsSpeechModel.ELEVEN_V4)).toBe(false);
  });

  it('reads audio tags on v3 and v4 only', () => {
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_V3)).toBe(true);
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_V3_CONVERSATIONAL)).toBe(true);
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_V4)).toBe(true);
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_V4_TURBO)).toBe(true);
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toBe(false);
    expect(supportsAudioTags(ElevenLabsSpeechModel.ELEVEN_MULTILINGUAL_V2)).toBe(false);
  });

  it('sends only v4 to the dialogue endpoint', () => {
    expect(usesDialogueEndpoint(ElevenLabsSpeechModel.ELEVEN_V4)).toBe(true);
    expect(usesDialogueEndpoint(ElevenLabsSpeechModel.ELEVEN_V4_TURBO)).toBe(true);
    expect(usesDialogueEndpoint(ElevenLabsSpeechModel.ELEVEN_V3)).toBe(false);
    expect(usesDialogueEndpoint(ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toBe(false);
  });

  it('keeps flash as the default so existing users are unchanged', () => {
    expect(defaultElevenLabsTTSSettings.model).toEqual(ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5);
  });

  it('rejects an unknown model', () => {
    expect(() => toSpeechModel('eleven_not_a_model')).toThrow();
  });

  it('defaults to a speed the API accepts', () => {
    expect(defaultElevenLabsVoiceSettings.speed).toBeGreaterThanOrEqual(0.7);
    expect(defaultElevenLabsVoiceSettings.speed).toBeLessThanOrEqual(1.2);
  });
});

describe('buildElevenLabsSpeechRequest', () => {
  it('targets the voice on the text-to-speech endpoint', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings());
    expect(request.url).toEqual(`${defaultElevenLabsEndpoint}/text-to-speech/${rachelVoiceId}`);
    expect(request.headers['xi-api-key']).toEqual('test-key');
    expect(request.headers['Content-Type']).toEqual('application/json');
  });

  it('sends model_id so the configured model is not ignored', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings({ model: ElevenLabsSpeechModel.ELEVEN_V3 }));
    expect(request.body.model_id).toEqual('eleven_v3');
  });

  it('sends a custom voice model id verbatim', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings({ model: 'eleven_turbo_v2_5' }));
    expect(request.body.model_id).toEqual('eleven_turbo_v2_5');
  });

  it('uses the configured speed', () => {
    const request = buildRequest(
      'Hello there.',
      rachelVoiceId,
      settings({
        voice_settings: { ...defaultElevenLabsVoiceSettings, speed: 0.9 },
      }),
    );
    expect(request.body.voice_settings.speed).toEqual(0.9);
  });

  it('falls back to the default speed for settings saved before the field existed', () => {
    const legacySettings: ElevenLabsTTSSettings = {
      model: ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5,
      voice: rachelVoiceId,
      output_format: ElevenLabsOutputFormat.mp3_44100_128,
    };
    const request = buildRequest('Hello there.', rachelVoiceId, legacySettings);
    expect(request.body.voice_settings.speed).toEqual(defaultElevenLabsVoiceSettings.speed);
  });

  it('sends the text unchanged', () => {
    const request = buildRequest('Been fishing here for years.', rachelVoiceId, settings());
    expect(request.body.text).toEqual('Been fishing here for years.');
  });

  it('sends no speed on v4, which has no speed setting', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings({ model: ElevenLabsSpeechModel.ELEVEN_V4 }));
    expect(request.body.voice_settings).toEqual({ stability: 0, similarity_boost: 0 });
    expect('speed' in request.body.voice_settings).toBe(false);

    const turbo = buildRequest(
      'Hello there.',
      rachelVoiceId,
      settings({ model: ElevenLabsSpeechModel.ELEVEN_V4_TURBO }),
    );
    expect('speed' in turbo.body.voice_settings).toBe(false);
  });

  it('keeps sending speed on flash', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings());
    expect(request.body.voice_settings.speed).toEqual(defaultElevenLabsVoiceSettings.speed);
  });

  it('omits previous_text and next_text unless given', () => {
    const request = buildRequest('Hello there.', rachelVoiceId, settings());
    expect('previous_text' in request.body).toBe(false);
    expect('next_text' in request.body).toBe(false);
  });

  it('sends the neighbouring lines as previous_text and next_text', () => {
    const request = buildElevenLabsSpeechRequest({
      text: 'Hello there.',
      voiceId: rachelVoiceId,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
      settings: settings(),
      previousText: 'Who goes there?',
      nextText: 'Come in, then.',
    });
    expect(request.body.previous_text).toEqual('Who goes there?');
    expect(request.body.next_text).toEqual('Come in, then.');
  });

  it('drops previous_text and next_text on v3, which the API rejects them for', () => {
    expect(supportsSpeechContext(ElevenLabsSpeechModel.ELEVEN_V3)).toBe(false);
    expect(supportsSpeechContext(ElevenLabsSpeechModel.ELEVEN_V3_CONVERSATIONAL)).toBe(false);
    expect(supportsSpeechContext(ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toBe(true);
    expect(supportsSpeechContext(ElevenLabsSpeechModel.ELEVEN_MULTILINGUAL_V2)).toBe(true);

    [ElevenLabsSpeechModel.ELEVEN_V3, ElevenLabsSpeechModel.ELEVEN_V3_CONVERSATIONAL].forEach((model) => {
      const request = buildElevenLabsSpeechRequest({
        text: 'Hello there.',
        voiceId: rachelVoiceId,
        endpoint: defaultElevenLabsEndpoint,
        apiKey: 'test-key',
        settings: settings({ model }),
        previousText: 'Who goes there?',
        nextText: 'Come in, then.',
      });
      expect('previous_text' in request.body).toBe(false);
      expect('next_text' in request.body).toBe(false);
    });
  });

  it('targets /stream when asked to', () => {
    const request = buildElevenLabsSpeechRequest({
      text: 'Hello there.',
      voiceId: rachelVoiceId,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
      settings: settings(),
      stream: true,
    });
    expect(request.url).toEqual(`${defaultElevenLabsEndpoint}/text-to-speech/${rachelVoiceId}/stream`);
  });

  it('targets the with-timestamps variants, buffered and streamed', () => {
    const base = {
      text: 'Hello there.',
      voiceId: rachelVoiceId,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
      settings: settings(),
    };
    expect(buildElevenLabsSpeechRequest({ ...base, timestamps: true }).url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-speech/${rachelVoiceId}/with-timestamps`,
    );
    expect(buildElevenLabsSpeechRequest({ ...base, stream: true, timestamps: true }).url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-speech/${rachelVoiceId}/stream/with-timestamps`,
    );
  });
});

describe('with-timestamps responses', () => {
  const alignment = {
    characters: ['H', 'i'],
    character_start_times_seconds: [0, 0.2],
    character_end_times_seconds: [0.2, 0.4],
  };

  it('parses the audio bytes and prefers the alignment of the text as sent', () => {
    const chunk = parseTimestampsJson({
      audio_base64: 'AQID',
      alignment,
      normalized_alignment: { ...alignment, characters: ['h', 'i'] },
    });
    expect(Array.from(chunk.bytes)).toEqual([1, 2, 3]);
    expect(chunk.alignment?.characters).toEqual(['H', 'i']);
  });

  it('falls back to the normalized alignment, and to none', () => {
    expect(parseTimestampsJson({ audio_base64: 'AQID', normalized_alignment: alignment }).alignment).toEqual(alignment);
    const bare = parseTimestampsJson({ audio_base64: 'AQID' });
    expect(bare.alignment).toBeNull();
    expect(parseTimestampsJson(null).bytes).toHaveLength(0);
  });

  it('splits a newline-delimited stream into chunks, the last line without a newline too', async () => {
    const lines = [
      JSON.stringify({ audio_base64: 'AQ==', alignment }),
      'not json',
      JSON.stringify({ audio_base64: 'Ag==', alignment: null }),
    ];
    const body = new TextEncoder().encode(`${lines[0]}\n${lines[1]}\n${lines[2]}`);
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        // split mid-object to prove buffering across reads
        controller.enqueue(body.slice(0, 20));
        controller.enqueue(body.slice(20));
        controller.close();
      },
    });
    const reader = source.pipeThrough(ndjsonTimestampChunks()).getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(chunks).toHaveLength(2);
    expect(Array.from(chunks[0].bytes)).toEqual([1]);
    expect(chunks[0].alignment?.characters).toEqual(['H', 'i']);
    expect(Array.from(chunks[1].bytes)).toEqual([2]);
    expect(chunks[1].alignment).toBeNull();
  });

  it('reads past chunks that carry timing and no audio', async () => {
    const empty = new Uint8Array(0);
    const source = new ReadableStream<ElevenLabsTimestampChunk>({
      start(controller) {
        controller.enqueue({ bytes: empty, alignment });
        controller.enqueue({ bytes: empty, alignment: null });
        controller.enqueue({ bytes: new Uint8Array([1, 2]), alignment });
        controller.enqueue({ bytes: empty, alignment });
        controller.enqueue({ bytes: empty, alignment: null });
        controller.close();
      },
    });
    let heard = 0;
    let ended = false;
    const reader = timestampChunkAudio(
      source,
      () => {
        heard += 1;
      },
      () => {
        ended = true;
      },
    ).getReader();
    // The player asks for one piece of audio at a time and waits for it
    const audio: number[][] = [];
    const drained = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return true;
        audio.push(Array.from(value));
      }
    })();
    const stalled = new Promise<false>((resolve) => {
      setTimeout(() => {
        resolve(false);
      }, 1000);
    });

    expect(await Promise.race([drained, stalled])).toBe(true);
    expect(audio).toEqual([[1, 2]]);
    expect(heard).toBe(5);
    expect(ended).toBe(true);
  });
});

describe('buildElevenLabsDialogueRequest', () => {
  const v4 = settings({ model: ElevenLabsSpeechModel.ELEVEN_V4 });

  function buildDialogue(overrides?: {
    previousText?: string;
    nextText?: string;
    stream?: boolean;
    timestamps?: boolean;
  }) {
    return buildElevenLabsDialogueRequest({
      text: '[nervous] Been fishing here for years.',
      voiceId: rachelVoiceId,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
      settings: v4,
      ...overrides,
    });
  }

  it('targets text-to-dialogue with the output format as a query parameter', () => {
    const request = buildDialogue();
    expect(request.url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-dialogue?output_format=${defaultElevenLabsTTSSettings.output_format}`,
    );
    expect(request.headers['xi-api-key']).toEqual('test-key');
    expect(request.headers['Content-Type']).toEqual('application/json');
  });

  it('targets the stream variant before the query string', () => {
    const request = buildDialogue({ stream: true });
    expect(request.url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-dialogue/stream?output_format=${defaultElevenLabsTTSSettings.output_format}`,
    );
  });

  it('targets the with-timestamps variants before the query string', () => {
    expect(buildDialogue({ timestamps: true }).url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-dialogue/with-timestamps?output_format=${defaultElevenLabsTTSSettings.output_format}`,
    );
    expect(buildDialogue({ stream: true, timestamps: true }).url).toEqual(
      `${defaultElevenLabsEndpoint}/text-to-dialogue/stream/with-timestamps?output_format=${defaultElevenLabsTTSSettings.output_format}`,
    );
  });

  it('sends one voiced input, the model, and dialogue-style settings without speed', () => {
    const request = buildDialogue();
    expect(request.body.inputs).toEqual([{ text: '[nervous] Been fishing here for years.', voice_id: rachelVoiceId }]);
    expect(request.body.model_id).toEqual('eleven_v4');
    expect(request.body.settings).toEqual({ stability: 0, similarity: 0 });
    expect('similarity_boost' in request.body.settings).toBe(false);
    expect(JSON.stringify(request.body)).not.toContain('speed');
  });

  it('omits context unless given', () => {
    const request = buildDialogue();
    expect('previous_text' in request.body).toBe(false);
    expect('future_text' in request.body).toBe(false);
  });

  it('sends the neighbouring lines as previous_text and future_text', () => {
    const request = buildDialogue({ previousText: 'Who goes there?', nextText: 'Come in, then.' });
    expect(request.body.previous_text).toEqual('Who goes there?');
    expect(request.body.future_text).toEqual('Come in, then.');
  });

  it('clamps context to 100 chars: the tail of the line before, the head of the line after', () => {
    const long = `${'a'.repeat(150)}END`;
    const request = buildDialogue({ previousText: long, nextText: `START${'b'.repeat(150)}` });
    expect(request.body.previous_text).toHaveLength(ELEVENLABS_DIALOGUE_CONTEXT_CHARS);
    expect(request.body.previous_text?.endsWith('END')).toBe(true);
    expect(request.body.future_text).toHaveLength(ELEVENLABS_DIALOGUE_CONTEXT_CHARS);
    expect(request.body.future_text?.startsWith('START')).toBe(true);
  });

  it('treats blank context as absent', () => {
    expect(dialogueContext('   ', 'previous')).toBeUndefined();
    expect(dialogueContext(undefined, 'next')).toBeUndefined();
    expect(dialogueContext(' short ', 'next')).toEqual('short');
  });
});

describe('buildElevenLabsLineRequest', () => {
  const params = {
    text: 'Hello there.',
    voiceId: rachelVoiceId,
    endpoint: defaultElevenLabsEndpoint,
    apiKey: 'test-key',
  };

  it('picks the dialogue endpoint for v4', () => {
    const request = buildElevenLabsLineRequest({ ...params, settings: settings({ model: 'eleven_v4_turbo' }) });
    expect(request.url).toContain('/text-to-dialogue?');
    expect('inputs' in request.body).toBe(true);
  });

  it('picks text-to-speech for everything else', () => {
    const request = buildElevenLabsLineRequest({ ...params, settings: settings({ model: 'eleven_v3' }) });
    expect(request.url).toEqual(`${defaultElevenLabsEndpoint}/text-to-speech/${rachelVoiceId}`);
    expect('text' in request.body).toBe(true);
  });
});

describe('buildElevenLabsVoiceRequest', () => {
  it('looks the voice up on the voices endpoint', () => {
    const request = buildElevenLabsVoiceRequest({
      voiceId: rachelVoiceId,
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
    });
    expect(request.url).toEqual(`${defaultElevenLabsEndpoint}/voices/${rachelVoiceId}`);
    expect(request.headers['xi-api-key']).toEqual('test-key');
  });

  it('escapes a voice id that would otherwise change the path', () => {
    const request = buildElevenLabsVoiceRequest({
      voiceId: '../user/subscription',
      endpoint: defaultElevenLabsEndpoint,
      apiKey: 'test-key',
    });
    expect(request.url).toEqual(`${defaultElevenLabsEndpoint}/voices/..%2Fuser%2Fsubscription`);
  });
});

describe('toElevenLabsVoiceInfo', () => {
  it('reads the name, description, category and labels', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {
      voice_id: rachelVoiceId,
      name: 'Rachel',
      description: 'A calm narration voice.',
      category: 'premade',
      preview_url: 'https://example.com/preview.mp3',
      labels: { accent: 'american', age: 'young', gender: 'female', use_case: 'narration' },
    });

    expect(voice.name).toEqual('Rachel');
    expect(voice.description).toEqual('A calm narration voice.');
    expect(voice.category).toEqual('premade');
    expect(voice.previewUrl).toEqual('https://example.com/preview.mp3');
    expect(voice.labels).toEqual([
      { name: 'Accent', value: 'american' },
      { name: 'Age', value: 'young' },
      { name: 'Gender', value: 'female' },
      { name: 'Use case', value: 'narration' },
    ]);
  });

  it('keeps the requested id when a retired voice redirects to a replacement', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {
      voice_id: 'eLDc7xhWxG2FElT3kUTj',
      name: 'Janet',
      category: 'professional',
      labels: { accent: 'en-american' },
    });

    expect(voice.voiceId).toEqual(rachelVoiceId);
    expect(voice.redirectedTo).toEqual('eLDc7xhWxG2FElT3kUTj');
    expect(voice.name).toEqual('Janet');
  });

  it('reports no redirect when the requested voice answers for itself', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, { voice_id: rachelVoiceId, name: 'Rachel' });

    expect(voice.redirectedTo).toBeUndefined();
  });

  it('takes the photo from the sharing block', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {
      name: 'Rachel',
      sharing: { image_url: 'https://example.com/rachel.jpg' },
    });

    expect(voice.imageUrl).toEqual('https://example.com/rachel.jpg');
  });

  it('falls back to shared details for a voice copied from the library', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {
      voice_id: rachelVoiceId,
      name: null,
      description: null,
      labels: {},
      sharing: {
        name: 'Ricky',
        description: 'A gravelly fisherman.',
        labels: { accent: 'southern' },
      },
    });

    expect(voice.name).toEqual('Ricky');
    expect(voice.description).toEqual('A gravelly fisherman.');
    expect(voice.labels).toEqual([{ name: 'Accent', value: 'southern' }]);
  });

  it('drops empty labels instead of rendering blank chips', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {
      name: 'Rachel',
      labels: { accent: 'american', age: '', gender: null },
    });

    expect(voice.labels).toEqual([{ name: 'Accent', value: 'american' }]);
  });

  it('falls back to the voice id when the response has no name at all', () => {
    const voice = toElevenLabsVoiceInfo(rachelVoiceId, {});

    expect(voice.voiceId).toEqual(rachelVoiceId);
    expect(voice.name).toEqual(rachelVoiceId);
    expect(voice.labels).toEqual([]);
    expect(voice.imageUrl).toBeUndefined();
  });
});

describe('elevenLabsErrorMessage', () => {
  it('unwraps the message instead of showing the raw JSON envelope', () => {
    const body = JSON.stringify({
      detail: {
        type: 'authentication_error',
        code: 'unauthorized',
        message: 'Invalid API key',
        status: 'invalid_api_key',
        request_id: '4de962550b3acb8c31066745d73cf13a',
      },
    });

    expect(elevenLabsErrorMessage(401, body)).toEqual('Invalid API key');
  });

  it('handles a plain string detail', () => {
    expect(elevenLabsErrorMessage(422, JSON.stringify({ detail: 'voice_id is required' }))).toEqual(
      'voice_id is required',
    );
  });

  it('explains an unauthorized response with no usable body', () => {
    expect(elevenLabsErrorMessage(401, '')).toEqual('Invalid ElevenLabs key');
    expect(elevenLabsErrorMessage(401, JSON.stringify({ detail: {} }))).toEqual('Invalid ElevenLabs key');
  });

  it('falls back to the status when the body is not ElevenLabs JSON', () => {
    expect(elevenLabsErrorMessage(500, '')).toEqual('ElevenLabs returned 500');
    expect(elevenLabsErrorMessage(502, '<html>Bad Gateway</html>')).toEqual('<html>Bad Gateway</html>');
  });
});

describe('elevenLabsLineText', () => {
  const line: DialogueLine = { speaker: 'Ricky', text: 'Been fishing here for years.', deliveryNote: 'nervous' };

  it('turns a delivery note into a v3 audio tag', () => {
    expect(elevenLabsLineText(line, ElevenLabsSpeechModel.ELEVEN_V3)).toEqual('[nervous] Been fishing here for years.');
  });

  it('never speaks the delivery note on models without audio tags', () => {
    expect(elevenLabsLineText(line, ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toEqual('Been fishing here for years.');
    expect(elevenLabsLineText(line, ElevenLabsSpeechModel.ELEVEN_MULTILINGUAL_V2)).toEqual(
      'Been fishing here for years.',
    );
  });

  it('turns a delivery note into a v4 audio tag', () => {
    expect(elevenLabsLineText(line, ElevenLabsSpeechModel.ELEVEN_V4)).toEqual('[nervous] Been fishing here for years.');
    expect(elevenLabsLineText(line, ElevenLabsSpeechModel.ELEVEN_V4_TURBO)).toEqual(
      '[nervous] Been fishing here for years.',
    );
  });

  it('leaves a line without a delivery note alone on v3', () => {
    const plain: DialogueLine = { speaker: 'Ricky', text: 'Been fishing here for years.' };
    expect(elevenLabsLineText(plain, ElevenLabsSpeechModel.ELEVEN_V3)).toEqual('Been fishing here for years.');
  });

  it("keeps a line's inline tags on v3/v4 and strips them on models that would read them aloud", () => {
    const tagged: DialogueLine = {
      speaker: 'Ricky',
      text: 'Oh, sorry.',
      ttsText: 'Oh, [laughs] sorry.',
      deliveryNote: 'nervous',
    };
    expect(elevenLabsLineText(tagged, ElevenLabsSpeechModel.ELEVEN_V3)).toEqual('[nervous] Oh, [laughs] sorry.');
    expect(elevenLabsLineText(tagged, ElevenLabsSpeechModel.ELEVEN_V4)).toEqual('[nervous] Oh, [laughs] sorry.');
    expect(elevenLabsLineText(tagged, ElevenLabsSpeechModel.ELEVEN_FLASH_V2_5)).toEqual('Oh, sorry.');
    expect(elevenLabsLineText(tagged, ElevenLabsSpeechModel.ELEVEN_MULTILINGUAL_V2)).toEqual('Oh, sorry.');
  });
});
