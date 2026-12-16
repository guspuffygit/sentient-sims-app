import * as fs from 'fs';
import { Server } from 'http';
import { runApi } from 'main/sentient-sims/api';
import { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
import { mockApiContext } from './util';

type TextFields = Pick<MemoryEntity, 'pre_action' | 'observation' | 'content' | 'action'>;

describe('saving a memory from the in-game window', () => {
  const ctx = mockApiContext();
  const apiUrl = `http://localhost:${ctx.port}`;
  let server: Server;

  beforeAll(() => {
    server = runApi(ctx);
    fs.mkdirSync(ctx.directory.getSentientSimsFolder(), { recursive: true });
    ctx.db.loadDatabase({ sessionId: '5150', saveId: '1' });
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

  // Written straight to the table, so the create-time text clean-up cannot change the row
  function store(text: TextFields): string {
    const result = ctx.db
      .getDb()
      .prepare(
        `INSERT INTO memory (pre_action, observation, content, action, location_id, event_type, interaction_name)
         VALUES (?, ?, ?, ?, 7, 'interaction', 'sim_Chat')`,
      )
      .run(text.pre_action ?? null, text.observation ?? null, text.content ?? null, text.action ?? null);
    return result.lastInsertRowid.toString();
  }

  function stored(id: string): MemoryEntity {
    return ctx.memoryRepository.getMemory({ id });
  }

  // What the window sends on Save: the listed row with the edits on top. The mod leaves empty
  // fields out of the request, and a text box may drop carriage returns
  async function saveInGame(id: string, edits: TextFields = {}) {
    const listed = (await (await fetch(`${apiUrl}/memories`)).json()) as MemoryEntity[];
    const row = listed.find((memory) => memory.id === id);
    if (!row) {
      throw new Error(`memory ${id} is not in the list`);
    }
    const text = {
      pre_action: row.pre_action,
      observation: row.observation,
      content: row.content,
      action: row.action,
      ...edits,
    };
    const body: Record<string, unknown> = {
      id,
      location_id: row.location_id,
      event_type: row.event_type,
      interaction_name: row.interaction_name,
      timestamp: row.timestamp,
    };
    Object.entries(text).forEach(([field, value]) => {
      if (value) {
        body[field] = value.replace(/\r/g, '');
      }
    });
    const res = await fetch(`${apiUrl}/memories/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(await res.json()).toEqual({ text: `Updated memory with id ${id}` });
  }

  it.each<[string, TextFields]>([
    ['an ordinary memory', { content: 'Seth: Morning.', action: 'Arlene: Hi.' }],
    ['a hidden observation behind a blank content', { observation: 'Seth looked tired.' }],
    ['a pre-action behind a blank content', { pre_action: 'Seth is cooking.', content: '' }],
    ['angle brackets', { content: 'Seth: <NO_COMMA> Morning.', observation: '<Result: ok>' }],
    ['carriage returns', { content: 'Seth: Morning.\r\nArlene: Hi.' }],
    ['spaces at the ends', { content: ' Seth: Morning. ', action: 'Arlene: Hi. ' }],
  ])('changes nothing when nothing was edited: %s', async (_name, text) => {
    const id = store(text);
    const before = stored(id);

    await saveInGame(id);

    expect(stored(id)).toEqual(before);
  });

  it('saves the edited field and leaves the others as stored', async () => {
    const id = store({ content: 'Seth: Morning.', action: 'Arlene: <wave>', observation: 'Seth waved back.' });
    const before = stored(id);

    await saveInGame(id, { content: 'Seth: Good evening.' });

    expect(stored(id)).toEqual({ ...before, content: 'Seth: Good evening.' });
  });

  it('keeps the content blank when only the observation behind it was edited', async () => {
    const id = store({ observation: 'Seth looked tired.' });

    await saveInGame(id, { observation: 'Seth looked happy.' });

    expect(stored(id).content).toBeNull();
    expect(stored(id).observation).toBe('Seth looked happy.');
  });

  it('saves words typed over a blank content', async () => {
    const id = store({ observation: 'Seth looked tired.' });

    await saveInGame(id, { content: 'Seth yawned.' });

    expect(stored(id).content).toBe('Seth yawned.');
    expect(stored(id).observation).toBe('Seth looked tired.');
  });

  it('empties a field the player emptied', async () => {
    const id = store({ content: 'Seth: Morning.', action: 'Arlene: Hi.' });

    await saveInGame(id, { action: '' });

    expect(stored(id).action).toBeNull();
    expect(stored(id).content).toBe('Seth: Morning.');
  });

  it('keeps the time, place and kind a request leaves out', async () => {
    const id = store({ content: 'Seth: Morning.' });
    const before = stored(id);

    await fetch(`${apiUrl}/memories/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, content: 'Seth: Good evening.' }),
    });

    expect(stored(id)).toEqual({ ...before, content: 'Seth: Good evening.' });
  });

  it('answers as before for a live line that was never stored', async () => {
    const res = await fetch(`${apiUrl}/memories/-5`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: -5, location_id: 0, content: 'Seth: Morning.' }),
    });

    expect(await res.json()).toEqual({ text: 'Updated memory with id -5' });
  });
});
