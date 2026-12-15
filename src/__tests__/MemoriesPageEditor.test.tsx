/* eslint-disable @typescript-eslint/no-deprecated -- the test runtime has no DOM, so react-test-renderer is the only way to mount the page here */
import * as fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ApiContext } from 'main/sentient-sims/services/ApiContext';
import type { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
import { mockApiContext, randomString } from './util';

const backend = vi.hoisted(() => ({
  ctx: undefined as ApiContext | undefined,
  showMessage: undefined as ((message: string, severity?: string) => void) | undefined,
  // A memory id whose read is held back until release() is called
  heldId: undefined as string | undefined,
  release: undefined as (() => void) | undefined,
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
      getMemories: () => Promise.resolve(overTheWire(repository().getMemories())),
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
    };
  },
}));
vi.mock('renderer/providers/WebsocketProvider', () => ({ useWebsocket: () => ({ status: { mod: true } }) }));
vi.mock('renderer/providers/DebugModeProvider', () => ({ useDebugMode: () => ({ isEnabled: false }) }));
vi.mock('renderer/providers/SnackBarProvider', () => ({
  useSnackBar: () => ({
    showMessage: (message: string, severity?: string) => backend.showMessage?.(message, severity),
  }),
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
  return Object.fromEntries(
    ['Box', 'Button', 'Card', 'CardActions', 'CardContent', 'Chip', 'Snackbar', 'TextField', 'Typography'].map(
      (name) => [name, standIn(name)],
    ),
  );
});
vi.mock('renderer/AppCard', async () => {
  const { createElement: h, Fragment } = await import('react');
  return {
    default: ({ children, cardActions }: { children?: unknown; cardActions?: unknown }) =>
      h(Fragment, null, children as never, cardActions as never),
  };
});
vi.mock('renderer/components/EmptyState', () => ({ EmptyState: () => null }));
vi.mock('@mui/icons-material/ContentCopy', () => ({ default: () => null }));
vi.mock('@mui/icons-material/Visibility', () => ({ default: () => null }));
vi.mock('@mui/icons-material/SportsEsportsOutlined', () => ({ default: () => null }));
vi.mock('@mui/icons-material/AutoStoriesOutlined', () => ({ default: () => null }));
vi.mock('@mui/icons-material/EditNote', () => ({ default: () => null }));

const OUTCOME_NOTE =
  "Marisol Vega tried 'take_shower' and it was canceled (<EnqueueResult: Bills: utility is shut off.>).";
const THOUGHT = 'I told him <NO_COMMA> twice and he still laughed.';

async function settle() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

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
    const listener = () => () => {};
    vi.stubGlobal('window', {
      electron: {
        onNewMemoryAdded: listener,
        onDatabaseLoaded: listener,
        onDatabaseUnloaded: listener,
        onMemoryDeleted: listener,
        onMemoryEdited: listener,
      },
    });

    const ctx = mockApiContext();
    fs.mkdirSync(ctx.directory.getSentientSimsFolder(), { recursive: true });
    ctx.db.loadDatabase({ sessionId: randomString(), saveId: '1' });
    backend.ctx = ctx;
    backend.showMessage = vi.fn();
    backend.heldId = undefined;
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
