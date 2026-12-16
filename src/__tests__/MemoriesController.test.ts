import * as fs from 'fs';
import { Server } from 'http';
import { runApi } from 'main/sentient-sims/api';
import { ParticipantDTO } from 'main/sentient-sims/db/dto/ParticipantDTO';
import { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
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
});
