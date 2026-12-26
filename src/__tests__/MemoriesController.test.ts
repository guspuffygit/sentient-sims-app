import * as fs from 'fs';
import { Server } from 'http';
import { runApi } from 'main/sentient-sims/api';
import { MemoriesClient } from 'main/sentient-sims/clients/MemoriesClient';
import { ParticipantDTO } from 'main/sentient-sims/db/dto/ParticipantDTO';
import { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
import { MEMORY_KINDS, MemoryListQuery } from 'main/sentient-sims/models/MemoryListQuery';
import { mockApiContext } from './util';

describe('MemoriesController', () => {
  const ctx = mockApiContext();
  const apiUrl = `http://localhost:${ctx.port}`;
  let server: Server;

  beforeAll(() => {
    server = runApi(ctx);
    fs.mkdirSync(ctx.directory.getSentientSimsFolder(), { recursive: true });
    ctx.db.loadDatabase({ sessionId: '5150', saveId: '1' });
    const rows: Array<[string, string]> = [
      ['outcome', "Marisol Vega tried 'pay_bills' and it succeeded."],
      ['interaction', 'Marisol Vega is asking Julio Brewer about their career.'],
      ['chat', 'Julio Brewer: Fine, thanks.'],
    ];
    rows.forEach(([event_type, content]) => {
      ctx.memoryRepository.createMemory({
        memory: { location_id: 1, content, event_type },
        participants: [{ id: '128937674' }, ...(event_type === 'interaction' ? [{ id: '5' }] : [])],
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err: Error | undefined) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  });

  async function eventTypes(query: string): Promise<string[]> {
    const res = await fetch(`${apiUrl}/memories${query}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MemoryEntity[];
    return body.map((memory) => memory.event_type as string);
  }

  it('returns every row without a query', async () => {
    expect(await eventTypes('')).toEqual(['outcome', 'interaction', 'chat']);
  });

  it('leaves out the event types named in exclude_event_types', async () => {
    expect(await eventTypes('?exclude_event_types=outcome')).toEqual(['interaction', 'chat']);
    expect(await eventTypes('?exclude_event_types=outcome,chat')).toEqual(['interaction']);
    expect(await eventTypes('?exclude_event_types=outcome&exclude_event_types=chat')).toEqual(['interaction']);
  });

  it('returns only the memories of the Sim named in participant_id', async () => {
    expect(await eventTypes('?participant_id=128937674')).toEqual(['outcome', 'interaction', 'chat']);
    expect(await eventTypes('?participant_id=5')).toEqual(['interaction']);
    expect(await eventTypes('?participant_id=6')).toEqual([]);
  });

  it('combines participant_id with exclude_event_types', async () => {
    expect(await eventTypes('?participant_id=128937674&exclude_event_types=outcome')).toEqual(['interaction', 'chat']);
    expect(await eventTypes('?participant_id=5&exclude_event_types=interaction')).toEqual([]);
  });

  it('ignores an empty or unknown exclude list', async () => {
    expect(await eventTypes('?exclude_event_types=')).toEqual(['outcome', 'interaction', 'chat']);
    expect(await eventTypes('?exclude_event_types=nothing_like_this')).toEqual(['outcome', 'interaction', 'chat']);
  });

  it('keeps the diary and thoughts of another Sim out of the list of the Sim named in participant_id', async () => {
    const [milo, tessa] = ctx.participantRepository.getParticipants([
      { id: '71', fullName: 'Milo Calder' },
      { id: '72', fullName: 'Tessa Calder' },
    ]);
    const write = (event_type: string, content: string, participants: ParticipantDTO[], owner?: string) =>
      ctx.memoryRepository.createMemory({
        memory: { location_id: 2, content, event_type },
        participants,
        index: owner ? { owner } : undefined,
      });
    write('reflection', 'Milo Calder (diary): Tessa and I planted tomatoes.', [milo, tessa], '71');
    write('reflection', 'Tessa Calder (diary): Milo drowned the tomatoes.', [milo, tessa], '72');
    write('monologue', 'Milo Calder (thinking): The soil looks dry again.', [tessa, milo]);
    write('reflection', 'I left the garden with mixed feelings.', [milo, tessa]);
    write('reflection', 'I slept badly.', [tessa]);
    write('interaction', 'Milo Calder waters the garden with Tessa Calder.', [milo, tessa]);

    const listOf = async (id: string) => {
      const res = await fetch(`${apiUrl}/memories?participant_id=${id}`);
      return ((await res.json()) as MemoryEntity[]).map((memory) => memory.content);
    };
    expect(await listOf('71')).toEqual([
      'Milo Calder (diary): Tessa and I planted tomatoes.',
      'Milo Calder (thinking): The soil looks dry again.',
      'Milo Calder waters the garden with Tessa Calder.',
    ]);
    expect(await listOf('72')).toEqual([
      'Tessa Calder (diary): Milo drowned the tomatoes.',
      'I slept badly.',
      'Milo Calder waters the garden with Tessa Calder.',
    ]);
  });

  describe('the Sim day', () => {
    const client = new MemoriesClient(apiUrl);
    const report = (seq: number, absolute_day: number) => {
      ctx.simStateCache.ingest({ type: 'state_report', seq, lot: { clock: { absolute_day } } });
    };
    const write = (content: string) =>
      ctx.memoryRepository.createMemory({ memory: { location_id: 4, content, event_type: 'chat' }, participants: [] });

    afterAll(() => {
      ctx.simStateCache.reset();
    });

    it('is the one of the game, also while it is paused, and else the one the save left off on', async () => {
      expect(await client.getToday()).toEqual({});

      report(1, 12);
      write('A chat on day twelve.');
      expect(await client.getToday()).toEqual({ game_day: 12 });

      report(2, 13);
      ctx.simStateCache.ingest({ type: 'state_report', seq: 3, paused: true });
      expect(await client.getToday()).toEqual({ game_day: 13 });

      ctx.simStateCache.clearGameDay();
      expect(await client.getToday()).toEqual({ game_day: 12 });
    });

    it('is stored with a memory made while the game is paused, or before its first report', async () => {
      const dayOf = async (search: string) => (await client.getMemories({ search }))[0].game_day;

      ctx.simStateCache.clearGameDay();
      write('A chat before the first report.');
      expect(await dayOf('before the first')).toBe(12);

      report(4, 14);
      ctx.simStateCache.ingest({ type: 'state_report', seq: 5, paused: true });
      write('A chat over a paused game.');
      expect(await dayOf('over a paused')).toBe(14);
    });

    it('is not carried over to another save', async () => {
      report(6, 40);
      ctx.db.loadDatabase({ sessionId: '5151', saveId: '2' });
      expect(await client.getToday()).toEqual({});

      write('The first chat of another save.');
      const [memory] = await client.getMemories({ search: 'another save' });
      expect(memory.content).toBe('The first chat of another save.');
      expect(memory).not.toHaveProperty('game_day');

      ctx.db.loadDatabase({ sessionId: '5150', saveId: '1' });
    });

    it('comes with each memory that has one', async () => {
      const [memory] = await client.getMemories({ search: 'day twelve' });
      expect(memory.game_day).toBe(12);
      const [undated] = await client.getMemories({ search: 'Fine, thanks' });
      expect(undated).not.toHaveProperty('game_day');
    });
  });

  describe('search, kinds and before', () => {
    const list = async (params: Record<string, string>) => {
      const res = await fetch(`${apiUrl}/memories?${new URLSearchParams(params).toString()}`);
      expect(res.status).toBe(200);
      return (await res.json()) as MemoryEntity[];
    };
    const texts = async (params: Record<string, string>) =>
      (await list({ participant_id: '81', ...params })).map((memory) => memory.content);

    beforeAll(() => {
      const [nadia, omar] = ctx.participantRepository.getParticipants([
        { id: '81', fullName: 'Nadia Hale' },
        { id: '82', fullName: 'Omar Finch' },
      ]);
      const write = (memory: Partial<MemoryEntity>, participants: ParticipantDTO[]) =>
        ctx.memoryRepository.createMemory({ memory: { location_id: 3, ...memory }, participants });
      write({ event_type: 'interaction', content: 'They split the bill 50/50.' }, [nadia, omar]);
      write({ event_type: 'chat', content: 'It’s 50% off, and snake_case is a word.' }, [nadia]);
      write({ event_type: 'thought', content: 'The bill was too high.' }, [nadia]);
      write({ event_type: 'monologue', content: 'Nothing but rain.' }, [nadia]);
      write({ event_type: 'reflection', content: 'A quiet day.' }, [nadia]);
      write({ event_type: 'wickedwhims', content: 'A closed door.' }, [nadia]);
      write({ event_type: 'outcome', observation: 'The bill was paid.', pre_action: 'hidden reason' }, [nadia]);
      write({ event_type: 'outcome', pre_action: 'only a reason' }, [nadia]);
      write({ content: 'A row without a kind.' }, [nadia]);
    });

    it('finds every word of the search in any order and any letter case', async () => {
      expect(await texts({ search: 'BILL split' })).toEqual(['They split the bill 50/50.']);
      expect(await texts({ search: 'bill' })).toEqual([
        'They split the bill 50/50.',
        'The bill was too high.',
        'The bill was paid.',
      ]);
      expect(await texts({ search: 'bill rain' })).toEqual([]);
    });

    it('ignores letter case beyond A to Z too, in the text and in names', async () => {
      const [emile] = ctx.participantRepository.getParticipants([{ id: '83', fullName: 'Émile Жуков' }]);
      ctx.memoryRepository.createMemory({
        memory: { location_id: 3, event_type: 'chat', content: 'Привет, как дела? Très bien.' },
        participants: [emile],
      });
      const found = async (search: string) => (await list({ participant_id: '83', search })).length;

      expect(await found('привет')).toBe(1);
      expect(await found('Дела')).toBe(1);
      expect(await found('TRÈS')).toBe(1);
      expect(await found('émile')).toBe(1);
      expect(await found('жуков')).toBe(1);
      expect(await found('пока')).toBe(0);
    });

    it('answers the app client the same way', async () => {
      const client = new MemoriesClient(apiUrl);
      const [first, second] = await client.getMemories({ participantId: '81', search: 'bill' });
      expect([first.content, second.content]).toEqual(['They split the bill 50/50.', 'The bill was too high.']);

      const contents = async (query: MemoryListQuery) =>
        (await client.getMemories({ participantId: '81', ...query })).map((memory) => memory.content);
      expect(await contents({ search: ' ', kinds: ['diary', 'woohoo'] })).toEqual(['A quiet day.', 'A closed door.']);
      expect(await contents({ search: 'bill', beforeId: String(second.id) })).toEqual(['They split the bill 50/50.']);
      expect(await client.getMemories()).toHaveLength((await list({})).length);
    });

    it('takes % and _ as typed, and either apostrophe', async () => {
      const row = ['It’s 50% off, and snake_case is a word.'];
      expect(await texts({ search: '50%' })).toEqual(row);
      expect(await texts({ search: 'snake_' })).toEqual(row);
      expect(await texts({ search: "it's" })).toEqual(row);
      expect(await texts({ search: 'it’s' })).toEqual(row);
    });

    it('finds a Sim who was there by first or last name, not by part of one', async () => {
      expect(await texts({ search: 'omar' })).toEqual(['They split the bill 50/50.']);
      expect(await texts({ search: 'finch split' })).toEqual(['They split the bill 50/50.']);
      expect(await texts({ search: 'oma' })).toEqual([]);
    });

    it('searches a pre_action only when it is the text shown', async () => {
      expect(await texts({ search: 'reason' })).toEqual(['only a reason']);
    });

    it('puts every memory in exactly one kind', async () => {
      const everything = await list({ participant_id: '81' });
      const byKind = await Promise.all(MEMORY_KINDS.map((kinds) => list({ participant_id: '81', kinds })));

      expect(byKind.map((rows) => rows.map((memory) => memory.event_type ?? null))).toEqual([
        ['interaction', 'chat', null],
        ['thought', 'monologue'],
        ['reflection'],
        ['wickedwhims'],
        ['outcome', 'outcome'],
      ]);
      expect(byKind.flat()).toHaveLength(everything.length);
      expect(await texts({ kinds: 'diary,woohoo' })).toEqual(['A quiet day.', 'A closed door.']);
    });

    it('returns only the memories older than the one named in before, also within one second', async () => {
      const all = await list({ participant_id: '81' });
      const seen = [];
      for (const memory of all) {
        seen.push((await list({ participant_id: '81', before: String(memory.id) })).length);
      }

      expect(seen).toEqual(all.map((_memory, i) => i));
    });
  });
});
