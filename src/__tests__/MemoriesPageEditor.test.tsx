/* eslint-disable @typescript-eslint/no-deprecated -- the test runtime has no DOM, so react-test-renderer is the only way to mount the page here */
import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ApiContext } from 'main/sentient-sims/services/ApiContext';
import type { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
import type { MemoryListQuery } from 'main/sentient-sims/models/MemoryListQuery';
import { mockApiContext, randomString } from './util';

const backend = vi.hoisted(() => ({
  ctx: undefined as ApiContext | undefined,
  showMessage: undefined as ((message: string, severity?: string) => void) | undefined,
  // A memory id whose read is held back until release() is called
  heldId: undefined as string | undefined,
  release: undefined as (() => void) | undefined,
  // A participant id whose list is held back the same way
  heldSim: undefined as string | undefined,
  // The search text of every list the page asked for
  searches: [] as string[],
  // The answer about the Sim day is held back the same way
  holdToday: false,
  // The list's scroller, as tall as what it holds
  card: { scrollTop: 0, scrollHeight: 0 },
  // Every list the page asks for fails
  failLists: false,
  // The app's pushes to the page, by the name the page listens under
  push: new Map<string, (event: unknown, payload?: unknown) => void>(),
}));
const snackBar = vi.hoisted(() => ({
  showMessage: (message: string, severity?: string) => backend.showMessage?.(message, severity),
}));

function repository() {
  if (!backend.ctx) {
    throw new Error('no test database loaded');
  }
  return backend.ctx.memoryRepository;
}

// What a row looks like after the HTTP hop between the page and the app's API
function overTheWire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// The page's client, answered by a real repository instead of HTTP
vi.mock('main/sentient-sims/clients/SentientSimsAppClient', () => ({
  SentientSimsAppClient: class {
    memories = {
      getMemories: async (query: MemoryListQuery = {}) => {
        const { participantId, search } = query;
        backend.searches.push(search ?? '');
        if (backend.failLists) {
          throw new Error('the app did not answer');
        }
        const rows = overTheWire(repository().getMemories([], query));
        if (participantId !== undefined && participantId === backend.heldSim) {
          await new Promise<void>((resolve) => {
            backend.release = resolve;
          });
        }
        return rows;
      },
      getMemory: async (id: string) => {
        if (id === backend.heldId) {
          await new Promise<void>((resolve) => {
            backend.release = resolve;
          });
        }
        try {
          return overTheWire(repository().getMemory({ id }));
        } catch (err) {
          // The controller answers a failed read with an error body, not a rejection
          return { error: String(err) };
        }
      },
      updateMemory: (memory: MemoryEntity) => {
        repository().updateMemory(overTheWire(memory));
        return Promise.resolve({ text: 'updated' });
      },
      deleteMemory: () => Promise.resolve({ text: 'deleted' }),
      getToday: async () => {
        const game_day = backend.ctx?.getToday();
        if (backend.holdToday) {
          await new Promise<void>((resolve) => {
            backend.release = resolve;
          });
        }
        return { game_day };
      },
    };

    participant = {
      getParticipants: () => Promise.resolve(overTheWire(backend.ctx?.participantRepository.getAllParticipants())),
    };
  },
}));
vi.mock('renderer/providers/WebsocketProvider', () => ({ useWebsocket: () => ({ status: { mod: true } }) }));
vi.mock('renderer/providers/DebugModeProvider', () => ({ useDebugMode: () => ({ isEnabled: false }) }));
vi.mock('renderer/providers/SnackBarProvider', () => ({
  useSnackBar: () => snackBar,
}));
vi.mock('renderer/tiers/merge', () => ({ rendererTiers: {} }));

// MUI does not load in this runtime: stand-ins that keep their props and render their children
vi.mock('@mui/material', async () => {
  const { createElement: h, Fragment } = await import('react');
  const standIn = (name: string) => {
    const Component = ({ children }: { children?: unknown }) => h(Fragment, null, children as never);
    Component.displayName = name;
    return Component;
  };
  const Card = ({ children, ref }: { children?: unknown; ref?: { current: unknown } }) => {
    if (ref) {
      ref.current = backend.card;
    }
    return h(Fragment, null, children as never);
  };
  const standIns = Object.fromEntries(
    [
      'Autocomplete',
      'Box',
      'Button',
      'ButtonBase',
      'CardActions',
      'CardContent',
      'Chip',
      'Snackbar',
      'TextField',
      'Typography',
    ].map((name) => [name, standIn(name)]),
  );
  return { ...standIns, Card };
});
vi.mock('renderer/AppCard', async () => {
  const { createElement: h, Fragment } = await import('react');
  return {
    default: ({ children, cardActions }: { children?: unknown; cardActions?: unknown }) =>
      h(Fragment, null, children as never, cardActions as never),
  };
});
vi.mock('renderer/components/EmptyState', async () => {
  const { createElement: h, Fragment } = await import('react');
  return {
    EmptyState: ({ title, action }: { title: string; action?: unknown }) => h(Fragment, null, title, action as never),
  };
});
vi.mock('@mui/icons-material/ContentCopy', () => ({ default: () => null }));
vi.mock('@mui/icons-material/Visibility', () => ({ default: () => null }));
vi.mock('@mui/icons-material/SportsEsportsOutlined', () => ({ default: () => null }));
vi.mock('@mui/icons-material/AutoStoriesOutlined', () => ({ default: () => null }));
vi.mock('@mui/icons-material/EditNote', () => ({ default: () => null }));
vi.mock('@mui/icons-material/ExpandMore', () => ({ default: () => null }));

const OUTCOME_NOTE =
  "Marisol Vega tried 'take_shower' and it was canceled (<EnqueueResult: Bills: utility is shut off.>).";
const THOUGHT = 'I told him <NO_COMMA> twice and he still laughed.';

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  });
}

const settle = () => wait(20);

let renderer: ReactTestRenderer | undefined;

function page(): ReactTestInstance {
  if (!renderer) {
    throw new Error('the page is not mounted');
  }
  return renderer.root;
}

function listRows(): ReactTestInstance[] {
  return page().findAll((node) => node.props.className === 'hoverHighlightTypography');
}

function button(label: string): ReactTestInstance | undefined {
  return page().findAll((node) => node.props.children === label && typeof node.props.onClick === 'function')[0];
}

// The text box the editor drew for a field, if it drew one
function editorField(label: string): ReactTestInstance | undefined {
  return page().findAll((node) => node.props.label === label && typeof node.props.onChange === 'function')[0];
}

async function click(node: ReactTestInstance | undefined) {
  if (!node) {
    throw new Error('nothing to click');
  }
  await act(() => {
    (node.props.onClick as () => void)();
  });
  await settle();
}

async function type(field: ReactTestInstance | undefined, value: string) {
  if (!field) {
    throw new Error('no text box to type in');
  }
  await act(() => {
    (field.props.onChange as (event: unknown) => void)({ target: { value } });
  });
}

// The stored rows as they are, oldest first, without the read path's shaping
function storedRows(): MemoryEntity[] {
  return repository()
    .getMemories()
    .map((memory) => repository().getMemory({ id: String(memory.id) }));
}

describe('Memories page editor', () => {
  let MemoriesPage: () => React.JSX.Element;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    backend.push.clear();
    const listener = (name: string) => (callback: (event: unknown, payload?: unknown) => void) => {
      backend.push.set(name, callback);
      return () => {};
    };
    vi.stubGlobal('window', {
      electron: Object.fromEntries(
        [
          'onNewMemoryAdded',
          'onDatabaseLoaded',
          'onDatabaseUnloaded',
          'onMemoryDeleted',
          'onMemoryEdited',
          'onSimsChanged',
          'onGameDayChanged',
        ].map((name) => [name, listener(name)]),
      ),
    });

    const ctx = mockApiContext();
    fs.mkdirSync(ctx.directory.getSentientSimsFolder(), { recursive: true });
    ctx.db.loadDatabase({ sessionId: randomString(), saveId: '1' });
    backend.ctx = ctx;
    backend.showMessage = vi.fn();
    backend.heldId = undefined;
    backend.heldSim = undefined;
    backend.failLists = false;
    backend.release = undefined;

    // An outcome row: no content, its text sits in the AI-only observation
    ctx.memoryRepository.createMemory({
      memory: { location_id: 7, observation: OUTCOME_NOTE, action: 'take_shower', event_type: 'outcome' },
      participants: [],
    });
    ctx.memoryRepository.createMemory({
      memory: { location_id: 7, content: THOUGHT, event_type: 'thought' },
      participants: [],
    });

    MemoriesPage = (await import('renderer/MemoriesPage')).default;
    await act(() => {
      renderer = create(createElement(MemoriesPage));
    });
    await settle();
  });

  afterEach(() => {
    renderer?.unmount();
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('lists display copies that differ from the stored rows', () => {
    const [outcome, thought] = repository().getMemories();
    const [storedOutcome, storedThought] = storedRows();

    expect(storedOutcome.content).toBeNull();
    expect(outcome.content).toContain('‹EnqueueResult');
    expect(storedThought.content).toEqual(THOUGHT);
    expect(thought.content).toContain('‹NO_COMMA›');
    expect(listRows()).toHaveLength(2);
  });

  it('saves a memory exactly as stored when nothing was typed', async () => {
    const before = storedRows();

    for (const index of [0, 1]) {
      await click(listRows()[index]);
      await click(button('Save'));
    }

    expect(storedRows()).toEqual(before);
  });

  it('shows no Content box for a memory that has no content', async () => {
    await click(listRows()[0]);

    expect(editorField('Observation (Shown only to the AI)')?.props.value).toEqual(OUTCOME_NOTE);
    expect(editorField('Content')).toBeUndefined();
  });

  it('saves what was typed and leaves the other fields as stored', async () => {
    const [outcomeBefore, thoughtBefore] = storedRows();

    await click(listRows()[0]);
    const observation = editorField('Observation (Shown only to the AI)');
    await type(observation, 'Marisol could not shower: the water is off.');
    await click(button('Save'));

    const [outcome, thought] = storedRows();
    expect(outcome).toEqual({ ...outcomeBefore, observation: 'Marisol could not shower: the water is off.' });
    expect(thought).toEqual(thoughtBefore);
  });

  it('keeps the memory clicked last when an earlier read answers late', async () => {
    const [outcome] = storedRows();
    backend.heldId = outcome.id;

    await click(listRows()[0]);
    await click(listRows()[1]);
    expect(editorField('Content')?.props.value).toEqual(THOUGHT);

    await act(() => {
      backend.release?.();
    });
    await settle();

    expect(editorField('Content')?.props.value).toEqual(THOUGHT);
    expect(editorField('Observation (Shown only to the AI)')).toBeUndefined();
  });

  it('does not open the editor when the stored memory cannot be read', async () => {
    const [outcome] = storedRows();
    repository().deleteMemory({ id: String(outcome.id) });

    await click(listRows()[0]);

    expect(button('Save')).toBeUndefined();
    expect(backend.showMessage).toHaveBeenCalledWith('Could not open that memory.', 'error');
  });
});

describe('Memories page Sim picker', () => {
  const MARISOL = { id: '11', fullName: 'Marisol Vega' };
  const JULIO = { id: '12', fullName: 'Julio Brewer' };
  const ALMA = { id: '13', fullName: 'Alma Ortiz' };

  const EVERYONE = 'Everyone (all memories)';

  function remember(content: string, ...sims: { id: string; fullName: string }[]) {
    return repository().createMemory({
      memory: { location_id: 7, content, event_type: 'interaction' },
      participants: backend.ctx?.participantRepository.getParticipants(sims) ?? [],
    });
  }

  function picker(): ReactTestInstance {
    return page().findAll((node) => node.props.getOptionLabel !== undefined)[0];
  }

  async function pick(name: string) {
    const options = picker().props.options as { name: string }[];
    const option = options.find((sim) => sim.name === name);
    await act(() => {
      (picker().props.onChange as (event: unknown, value: unknown) => void)({}, option);
    });
    await settle();
  }

  async function push(name: string, payload?: unknown) {
    await act(() => {
      backend.push.get(name)?.({}, payload);
    });
    await settle();
  }

  // A new memory the page has to ask the app about before it shows
  async function pushNewMemory(memory: unknown) {
    await push('onNewMemoryAdded', memory);
    await wait(550);
  }

  function shown(): string[] {
    return listRows().map((row) => (row.props.children as unknown[])[1] as string);
  }

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    backend.push.clear();
    const listener = (name: string) => (callback: (event: unknown, payload?: unknown) => void) => {
      backend.push.set(name, callback);
      return () => {};
    };
    vi.stubGlobal('window', { electron: new Proxy({}, { get: (_target, name) => listener(String(name)) }) });

    const ctx = mockApiContext();
    fs.mkdirSync(ctx.directory.getSentientSimsFolder(), { recursive: true });
    ctx.db.loadDatabase({ sessionId: randomString(), saveId: '1' });
    backend.ctx = ctx;
    backend.showMessage = vi.fn();
    backend.heldId = undefined;
    backend.heldSim = undefined;
    backend.failLists = false;
    backend.release = undefined;

    ctx.participantRepository.getParticipants([MARISOL, JULIO, ALMA]);
    remember('Marisol waters the garden.', MARISOL);
    remember('Marisol and Julio argue about rent.', MARISOL, JULIO);
    remember('Julio naps on the sofa.', JULIO);

    const MemoriesPage = (await import('renderer/MemoriesPage')).default;
    await act(() => {
      renderer = create(createElement(MemoriesPage));
    });
    await settle();
  });

  afterEach(() => {
    renderer?.unmount();
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('starts on everyone and offers the Sims A to Z', () => {
    expect((picker().props.options as { name: string }[]).map((sim) => sim.name)).toEqual([
      EVERYONE,
      'Alma Ortiz',
      'Julio Brewer',
      'Marisol Vega',
    ]);
    expect((picker().props.value as { name: string }).name).toBe(EVERYONE);
    expect(shown()).toHaveLength(3);
  });

  it('shows only the memories the picked Sim is part of, and everyone again', async () => {
    await pick('Marisol Vega');
    expect(shown()).toEqual(['Marisol waters the garden.', 'Marisol and Julio argue about rent.']);

    await pick(EVERYONE);
    expect(shown()).toHaveLength(3);

    await pick('Julio Brewer');
    await click(button('Show everyone'));
    expect(shown()).toHaveLength(3);
    expect(button('Show everyone')).toBeUndefined();
  });

  it('keeps the picker when the picked Sim has no memories', async () => {
    await pick('Alma Ortiz');

    expect(shown()).toEqual([]);
    expect(JSON.stringify(renderer?.toJSON())).toContain('No memories of Alma Ortiz yet');
    await pick(EVERYONE);
    expect(shown()).toHaveLength(3);
  });

  it('adds a new memory to the list only when the picked Sim is in it', async () => {
    await pick('Marisol Vega');

    await pushNewMemory(remember('Julio burns the toast.', JULIO));
    expect(shown()).toHaveLength(2);

    await pushNewMemory(remember('Marisol laughs at the toast.', MARISOL));
    expect(shown()).toEqual([
      'Marisol waters the garden.',
      'Marisol and Julio argue about rent.',
      'Marisol laughs at the toast.',
    ]);
  });

  it('keeps the Sim picked last when an earlier list answers late', async () => {
    backend.heldSim = MARISOL.id;
    await pick('Marisol Vega');
    await pick('Julio Brewer');
    await act(() => {
      backend.release?.();
    });
    await settle();

    expect(shown()).toEqual(['Marisol and Julio argue about rent.', 'Julio naps on the sofa.']);
  });

  it('closes the editor when another Sim is picked', async () => {
    await click(listRows()[0]);
    expect(button('Save')).toBeDefined();

    await pick('Julio Brewer');
    expect(button('Save')).toBeUndefined();
  });

  it('keeps the pick through a reload, and drops it for a save without that Sim', async () => {
    await pick('Marisol Vega');
    await push('onDatabaseLoaded');
    expect(shown()).toHaveLength(2);

    backend.ctx?.participantRepository.deleteParticipant({ id: MARISOL.id });
    await push('onDatabaseLoaded');
    expect((picker().props.value as { name: string }).name).toBe(EVERYONE);
    expect(shown()).toHaveLength(3);
  });

  describe('search and filters', () => {
    const PAGE = 100;

    function searchBox(): ReactTestInstance {
      const box = page()
        .findAll((node) => node.props.label === 'Search memories')
        .at(0);
      if (!box) {
        throw new Error('no search box');
      }
      return box;
    }

    async function search(text: string) {
      await type(searchBox(), text);
      await wait(300);
    }

    function kind(label: string): ReactTestInstance {
      return page().findAll((node) => node.props.label === label && typeof node.props.onClick === 'function')[0];
    }

    function pressed(): string[] {
      return page()
        .findAll((node) => node.props['aria-pressed'] === true && typeof node.type !== 'string')
        .map((node) => node.props.label as string);
    }

    function saysThatIsAll(): boolean {
      return JSON.stringify(renderer?.toJSON()).includes("That's all of them");
    }

    function write(event_type: string, content: string, ...sims: { id: string; fullName: string }[]) {
      return repository().createMemory({
        memory: { location_id: 7, content, event_type },
        participants: backend.ctx?.participantRepository.getParticipants(sims) ?? [],
      });
    }

    it('shows only what matches, once the typing pauses', async () => {
      backend.searches = [];
      await type(searchBox(), 'r');
      await type(searchBox(), 're');
      await search('rent');

      expect(shown()).toEqual(['Marisol and Julio argue about rent.']);
      expect(backend.searches).toEqual(['rent']);

      await search('');
      expect(shown()).toHaveLength(3);
    });

    it('searches within the picked Sim, and keeps the search for the next one', async () => {
      await pick('Marisol Vega');
      await search('the');
      expect(shown()).toEqual(['Marisol waters the garden.']);

      await pick('Julio Brewer');
      expect(shown()).toEqual(['Julio naps on the sofa.']);
      expect(searchBox().props.value).toBe('the');
    });

    it('shows the kinds that are on, and everything when none is', async () => {
      write('reflection', 'A slow day in the garden.', MARISOL);
      write('outcome', 'Julio could not pay the bills.', JULIO);
      await push('onDatabaseLoaded');
      expect(pressed()).toEqual(['All']);

      await click(kind('Diary'));
      expect(shown()).toEqual(['A slow day in the garden.']);
      expect(pressed()).toEqual(['Diary']);

      await click(kind('Action results'));
      expect(shown()).toEqual(['A slow day in the garden.', 'Julio could not pay the bills.']);

      await click(kind('Diary'));
      expect(shown()).toEqual(['Julio could not pay the bills.']);

      await click(kind('Action results'));
      expect(shown()).toHaveLength(5);
      expect(pressed()).toEqual(['All']);

      await click(kind('Diary'));
      await click(kind('All'));
      expect(shown()).toHaveLength(5);
    });

    it('keeps the search box when nothing matches, and clears from there', async () => {
      await search('rent');
      await click(kind('Diary'));

      expect(shown()).toEqual([]);
      expect(JSON.stringify(renderer?.toJSON())).toContain('No memories match');
      expect(searchBox().props.value).toBe('rent');

      await click(button('Clear search and filters'));
      expect(searchBox().props.value).toBe('');
      expect(pressed()).toEqual(['All']);
      expect(shown()).toHaveLength(3);
    });

    it('adds a new memory to a searched list only when it matches', async () => {
      await search('rent');

      await pushNewMemory(remember('Alma feeds the cat.', ALMA));
      expect(shown()).toHaveLength(1);

      await pushNewMemory(remember('Alma pays the rent.', ALMA));
      expect(shown()).toEqual(['Marisol and Julio argue about rent.', 'Alma pays the rent.']);
    });

    it('keeps an open memory and what was typed in it through a search', async () => {
      await click(listRows()[0]);
      await type(editorField('Content'), 'Marisol waters the roses.');
      await search('nothing like this');

      expect(editorField('Content')?.props.value).toBe('Marisol waters the roses.');
    });

    it('asks for the list once for a burst of new memories', async () => {
      await search('rent');
      backend.searches = [];

      await push('onNewMemoryAdded', remember('Alma pays the rent.', ALMA));
      await push('onNewMemoryAdded', remember('Alma feeds the cat.', ALMA));
      await pushNewMemory(remember('Julio pays the rent.', JULIO));
      expect(backend.searches).toEqual(['rent']);
      expect(shown()).toEqual(['Marisol and Julio argue about rent.', 'Alma pays the rent.', 'Julio pays the rent.']);
    });

    it('closes an open memory when its save closes or another one loads', async () => {
      await click(listRows()[0]);
      await push('onDatabaseUnloaded');
      expect(button('Save')).toBeUndefined();

      await push('onDatabaseLoaded');
      await click(listRows()[0]);
      expect(button('Save')).toBeDefined();
      await push('onDatabaseLoaded');
      expect(button('Save')).toBeUndefined();
    });

    it('drops a filtered list, and says so, when the full one cannot be loaded', async () => {
      await search('rent');
      backend.failLists = true;
      await search('');

      expect(shown()).toEqual([]);
      expect(backend.showMessage).toHaveBeenCalledWith('Could not load the memories.', 'error');
    });

    it('says when the whole list is on the page, with a filter on too', async () => {
      expect(saysThatIsAll()).toBe(true);

      for (let i = 0; i < PAGE; i += 1) {
        write('outcome', `Alma counts sheep number ${i}.`, ALMA);
      }
      await push('onDatabaseLoaded');
      expect(button('Load older memories')).toBeDefined();
      expect(saysThatIsAll()).toBe(false);

      // Exactly one page: there may be more until the next one comes back empty
      await click(kind('Action results'));
      expect(saysThatIsAll()).toBe(false);
      await click(button('Load older memories'));
      expect(shown()).toHaveLength(PAGE);
      expect(saysThatIsAll()).toBe(true);

      await search('number 99');
      expect(shown()).toHaveLength(1);
      expect(button('Load older memories')).toBeUndefined();
      expect(saysThatIsAll()).toBe(true);
    });

    it('does not say the list is complete when nothing matches or the save is closed', async () => {
      await search('nothing like this');
      expect(saysThatIsAll()).toBe(false);

      await search('');
      await push('onDatabaseUnloaded');
      await push('onNewMemoryAdded', remember('Alma feeds the cat.', ALMA));
      expect(saysThatIsAll()).toBe(false);
    });

    it('loads older memories above the ones shown until there are no more', async () => {
      expect(button('Load older memories')).toBeUndefined();
      for (let i = 0; i < PAGE * 2; i += 1) {
        remember(`Alma counts sheep number ${i}.`, ALMA);
      }
      await push('onDatabaseLoaded');
      expect(shown()).toHaveLength(PAGE);

      await click(button('Load older memories'));
      expect(shown()).toHaveLength(PAGE * 2);
      expect(shown()[0]).toBe('Alma counts sheep number 0.');
      expect(shown().at(-1)).toBe(`Alma counts sheep number ${PAGE * 2 - 1}.`);

      await click(button('Load older memories'));
      expect(shown()).toHaveLength(PAGE * 2 + 3);
      expect(shown()[0]).toBe('Marisol waters the garden.');
      expect(button('Load older memories')).toBeUndefined();
    });

    it('keeps the older memories when a new one arrives', async () => {
      for (let i = 0; i < PAGE + 5; i += 1) {
        remember(`Alma counts sheep number ${i}.`, ALMA);
      }
      await pick('Alma Ortiz');
      await click(button('Load older memories'));
      expect(shown()).toHaveLength(PAGE + 5);

      await pushNewMemory(remember('Alma falls asleep.', ALMA));
      expect(shown()).toHaveLength(PAGE + 6);
      expect(shown()[0]).toBe('Alma counts sheep number 0.');
      expect(shown().at(-1)).toBe('Alma falls asleep.');
    });
  });

  describe('day headings', () => {
    const reachDay = (day: number) => {
      backend.ctx?.simStateCache.ingest({ type: 'state_report', seq: day, lot: { clock: { absolute_day: day } } });
    };

    const headings = () => page().findAll((node) => node.props['aria-expanded'] !== undefined);
    const headingText = (node: ReactTestInstance) => String((node.props.children as unknown[])[1]);
    const heading = (text: string) => headings().find((node) => headingText(node) === text);
    const counts = () =>
      headings().map(
        (node) => ((node.props.children as unknown[])[2] as { props: { children: string } }).props.children,
      );

    // The headings and the memories, from top to bottom
    function lines(): string[] {
      return page()
        .findAll(
          (node) => node.props['aria-expanded'] !== undefined || node.props.className === 'hoverHighlightTypography',
        )
        .map((node) =>
          node.props['aria-expanded'] === undefined
            ? ((node.props.children as unknown[])[1] as string)
            : `# ${headingText(node)}`,
        );
    }

    beforeEach(async () => {
      repository().deleteAllMemories();
      reachDay(40);
      remember('Marisol plants a lemon tree.', MARISOL);
      remember('Julio waters the lemon tree.', JULIO);
      reachDay(41);
      remember('Marisol finds the first lemon.', MARISOL);
      await push('onDatabaseLoaded');
    });

    it('puts the Sim day above the memories of that day', () => {
      expect(lines()).toEqual([
        '# Yesterday',
        'Marisol plants a lemon tree.',
        'Julio waters the lemon tree.',
        '# Today',
        'Marisol finds the first lemon.',
      ]);
    });

    it('moves on when the game reaches the next day, and dates a new memory', async () => {
      reachDay(42);
      await push('onGameDayChanged', 42);
      await push('onNewMemoryAdded', remember('Julio makes lemonade.', JULIO));

      expect(lines().filter((line) => line.startsWith('#'))).toEqual(['# 2 days ago', '# Yesterday', '# Today']);
      expect(lines().at(-1)).toBe('Julio makes lemonade.');
    });

    it('has no heading above memories without a day, unless they come after a day', async () => {
      const ids = repository()
        .getMemories()
        .map((memory) => String(memory.id));
      const forget = (id: string) =>
        backend.ctx?.db.getDb().prepare('UPDATE memory_index SET game_day = NULL WHERE memory_id = ?').run(BigInt(id));
      const backdate = (id: string, timestamp: string) =>
        backend.ctx?.db.getDb().prepare('UPDATE memory SET timestamp = ? WHERE id = ?').run(timestamp, BigInt(id));
      forget(ids[0]);
      backdate(ids[0], '2026-01-01 10:00:00');
      backdate(ids[1], '2026-01-02 10:00:00');
      forget(ids[2]);
      await push('onDatabaseLoaded');

      expect(lines()).toEqual([
        'Marisol plants a lemon tree.',
        '# Yesterday',
        'Julio waters the lemon tree.',
        '# Day unknown',
        'Marisol finds the first lemon.',
      ]);
    });

    it('counts only the days of a filtered list', async () => {
      await pick('Julio Brewer');
      expect(lines()).toEqual(['# Yesterday', 'Julio waters the lemon tree.']);
    });

    it('keeps the day of a memory edited on the page or in the game', async () => {
      await click(listRows()[0]);
      await type(editorField('Content'), 'Marisol plants an orange tree.');
      await click(button('Save'));
      const [edited] = storedRows();
      await push('onMemoryEdited', edited);

      expect(lines().slice(0, 2)).toEqual(['# Yesterday', 'Marisol plants an orange tree.']);
    });

    it('folds a day away and opens it again', async () => {
      expect(counts()).toEqual(['2 memories', '1 memory']);

      await click(heading('Yesterday'));
      expect(lines()).toEqual(['# Yesterday', '# Today', 'Marisol finds the first lemon.']);
      expect(heading('Yesterday')?.props['aria-expanded']).toBe(false);
      expect(counts()).toEqual(['2 memories', '1 memory']);

      await click(heading('Yesterday'));
      expect(lines()).toHaveLength(5);
    });

    it('opens the memory that was clicked when a day above it is folded', async () => {
      await click(heading('Yesterday'));
      await click(listRows()[0]);

      expect(editorField('Content')?.props.value).toBe('Marisol finds the first lemon.');
    });

    it('folds all days with one button, and opens them all', async () => {
      await click(button('Collapse all days'));
      expect(lines()).toEqual(['# Yesterday', '# Today']);

      await click(heading('Today'));
      expect(lines()).toEqual(['# Yesterday', '# Today', 'Marisol finds the first lemon.']);

      await click(button('Collapse all days'));
      await click(button('Open all days'));
      expect(lines()).toHaveLength(5);
    });

    it('keeps the days folded or open when the game reaches the next day', async () => {
      await click(button('Collapse all days'));
      await click(heading('Today'));
      reachDay(42);
      await push('onGameDayChanged', 42);
      await push('onNewMemoryAdded', remember('Julio makes lemonade.', JULIO));

      expect(lines()).toEqual([
        '# 2 days ago',
        '# Yesterday',
        'Marisol finds the first lemon.',
        '# Today',
        'Julio makes lemonade.',
      ]);
    });

    it('counts a new memory in a folded day without opening it', async () => {
      await click(heading('Today'));
      await push('onNewMemoryAdded', remember('Julio makes lemonade.', JULIO));

      expect(lines().at(-1)).toBe('# Today');
      expect(counts()).toEqual(['2 memories', '2 memories']);
    });

    describe('scrolling', () => {
      const ROW = 20;
      const remount = async () => {
        const MemoriesPage = (await import('renderer/MemoriesPage')).default;
        renderer?.unmount();
        await act(() => {
          renderer = create(createElement(MemoriesPage));
        });
        await settle();
      };

      beforeEach(() => {
        backend.card = {
          scrollTop: 0,
          get scrollHeight() {
            return lines().length * ROW;
          },
        };
      });

      afterEach(() => {
        backend.holdToday = false;
        backend.card = { scrollTop: 0, scrollHeight: 0 };
      });

      it('opens at the newest memory when the day is known after the list', async () => {
        backend.holdToday = true;
        await remount();
        expect(lines()).toHaveLength(3);
        expect(backend.card.scrollTop).toBe(3 * ROW);

        await act(() => {
          backend.release?.();
        });
        await settle();
        expect(lines()).toHaveLength(5);
        expect(backend.card.scrollTop).toBe(5 * ROW);
      });

      it('is at the newest memory after all days are opened', async () => {
        await click(button('Collapse all days'));
        await click(button('Open all days'));
        expect(backend.card.scrollTop).toBe(5 * ROW);
      });

      it('keeps the newer day when an earlier answer comes late', async () => {
        backend.holdToday = true;
        await remount();
        reachDay(42);
        await push('onGameDayChanged', 42);
        await act(() => {
          backend.release?.();
        });
        await settle();
        expect(lines()[0]).toBe('# 2 days ago');
      });
    });

    it('opens the days for a search, and keeps them folded for a Sim', async () => {
      await click(button('Collapse all days'));
      await pick('Julio Brewer');
      expect(lines()).toEqual(['# Yesterday']);

      await type(editorField('Search memories'), 'lemon');
      await wait(300);
      expect(lines()).toEqual(['# Yesterday', 'Julio waters the lemon tree.']);
    });
  });

  it('offers a Sim who shows up while the page is open', async () => {
    backend.ctx?.participantRepository.getParticipants([{ id: '14', fullName: 'Bea Lund' }]);
    await push('onSimsChanged');

    expect((picker().props.options as { name: string }[]).map((sim) => sim.name)).toContain('Bea Lund');
  });
});

describe('toSimOptions', () => {
  it('leaves out Sims without a name', async () => {
    const { toSimOptions } = await import('renderer/components/SimPicker');

    expect(toSimOptions([{ id: '1' }, { id: '2', name: ' ' }, { id: '3', name: 'Bea Lund' }])).toEqual([
      { id: '3', name: 'Bea Lund' },
    ]);
  });
});

describe('memoryForEditing', () => {
  it('takes every stored field and keeps the list row name tags', async () => {
    const { memoryForEditing } = await import('renderer/MemoriesPage');
    const listed: MemoryEntity = {
      id: '5',
      location_id: 7,
      content: 'shown ‹text›',
      observation: 'shown ‹text›',
      owner_participant_id: '11',
      owner_name: 'Marisol Vega',
      participant_names: ['Marisol Vega'],
    };
    const stored: MemoryEntity = { id: '5', location_id: 7, observation: 'shown <text>', timestamp: '2026-12-14' };

    expect(memoryForEditing(listed, stored)).toEqual({
      ...stored,
      owner_participant_id: '11',
      owner_name: 'Marisol Vega',
      participant_names: ['Marisol Vega'],
    });
  });
});
