import { Box, Button, Card, CardActions, CardContent, Chip, Snackbar, Typography } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { ChangeEvent, Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';
import log from 'electron-log';
import { DeleteMemoryRequest } from 'main/sentient-sims/models/GetMemoryRequest';
import { MEMORY_LIST_LIMIT, MemoryKind, MemoryListQuery } from 'main/sentient-sims/models/MemoryListQuery';
import SportsEsportsOutlinedIcon from '@mui/icons-material/SportsEsportsOutlined';
import AutoStoriesOutlinedIcon from '@mui/icons-material/AutoStoriesOutlined';
import EditNoteIcon from '@mui/icons-material/EditNote';
import AppCard from './AppCard';
import { ALL_FOLDED, ALL_OPEN, FoldedDays, groupByDay, isFolded, startDay, toggleDay } from './memoryDays';
import { EmptyState } from './components/EmptyState';
import { MemoryDay } from './components/MemoryDay';
import { MemoryEditInput } from './components/MemoryEditInput';
import { MemoryFilterBar } from './components/MemoryFilterBar';
import { SimOption, toSimOptions } from './components/SimPicker';
import { rendererTiers } from './tiers/merge';
import { useDebugMode } from './providers/DebugModeProvider';
import { useWebsocket } from './providers/WebsocketProvider';
import { useSnackBar } from './providers/SnackBarProvider';
import { SentientSimsAppClient } from 'main/sentient-sims/clients/SentientSimsAppClient';

// DEV: the pipeline behind a memory ("View Prompt")
const TraceDialog = rendererTiers.MemoryTraceDialog;

type SelectedMemory = {
  memory: MemoryEntity;
  index: number;
};

const client = new SentientSimsAppClient();

const SEARCH_DELAY_MS = 250;

// New memories come in bursts, and one refresh shows them all
const REFRESH_DELAY_MS = 500;

type MemoryFilter = {
  search: string;
  // Empty is every kind
  kinds: MemoryKind[];
};

const NO_FILTER: MemoryFilter = { search: '', kinds: [] };

function isFiltered({ search, kinds }: MemoryFilter): boolean {
  return search.trim().length > 0 || kinds.length > 0;
}

// V-4: "Milo (thought):" style tag from the row's owner + event_type. Skipped when the
// content already leads with the name (older rows carry "Name (thinking):", "Name (diary):",
// or "Name: line" transcripts) so nothing renders twice.
export function memoryNameTag(
  memory: { owner_name?: string; participant_names?: string[]; event_type?: string },
  body: string,
): string | undefined {
  const name = memory.owner_name ?? (memory.participant_names?.length === 1 ? memory.participant_names[0] : undefined);
  const kind = (memory.event_type ?? '').toLowerCase();
  const first = (memory.participant_names ?? [])[0];
  const leadName = name ?? first;
  if (!leadName || !body) {
    return undefined;
  }
  const opening = body.trimStart().toLowerCase();
  const alreadyTagged = (memory.participant_names ?? [])
    .concat(name ? [name] : [])
    .some((candidate) => candidate && opening.startsWith(candidate.toLowerCase()));
  if (alreadyTagged) {
    return undefined;
  }
  if (kind === 'thought' || kind === 'monologue') {
    return `${leadName} (thought):`;
  }
  if (kind === 'reflection') {
    return `${leadName} (diary):`;
  }
  if (kind === 'outcome') {
    return undefined;
  }
  return `${leadName}:`;
}

// The list holds display copies (an empty content filled from the AI-only notes, angle
// brackets swapped), and Save writes every field back. So the editor works on the stored
// row, keeping only the list row's name tags: the saved memory is sent back to the list.
export function memoryForEditing(listed: MemoryEntity, stored: MemoryEntity): MemoryEntity {
  return {
    ...stored,
    owner_participant_id: listed.owner_participant_id,
    owner_name: listed.owner_name,
    participant_names: listed.participant_names,
  };
}

// A fresh newest page put under the older memories already on the page. The same list comes
// back when nothing is new, so the page stays where the reader is.
export function withNewestPage(shown: MemoryEntity[], newest: MemoryEntity[]): MemoryEntity[] {
  const overlap = shown.findIndex((memory) => memory.id === newest[0]?.id);
  if (overlap < 0) {
    return newest;
  }
  const merged = [...shown.slice(0, overlap), ...newest];
  const unchanged = merged.length === shown.length && merged.every((memory, i) => memory.id === shown[i].id);
  return unchanged ? shown : merged;
}

function emptyTitle(sim: SimOption | null, filtered: boolean): string {
  const whose = sim ? ` of ${sim.name}` : '';
  return filtered ? `No memories${whose} match` : `No memories${whose} yet`;
}

export default function MemoriesPage() {
  const [memories, setMemories] = useState<MemoryEntity[]>([]);
  const [sims, setSims] = useState<SimOption[]>([]);
  // Null is everyone. The refs are for the listeners, which outlive a pick
  const [selectedSim, setSelectedSim] = useState<SimOption | null>(null);
  const selectedSimRef = useRef<SimOption | null>(null);
  const [search, setSearch] = useState('');
  const [kinds, setKinds] = useState<MemoryKind[]>([]);
  const filterRef = useRef<MemoryFilter>(NO_FILTER);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Undefined until a list has loaded
  const [hasOlder, setHasOlder] = useState<boolean | undefined>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The Sim day it is now
  const [today, setToday] = useState<number | undefined>();
  const todayRef = useRef<number | undefined>(undefined);
  const todayRequestRef = useRef(0);
  const [foldedDays, setFoldedDays] = useState<FoldedDays>(ALL_OPEN);
  // Where the list scrolls once the days just folded or opened are drawn
  const scrollAfterFoldRef = useRef<((card: HTMLElement) => void) | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  // The list's height before older memories went in above the ones being read
  const heightBeforeOlderRef = useRef<number | undefined>(undefined);
  // Counts list loads, so an answer for an earlier pick is dropped
  const listRequestRef = useRef(0);
  const refreshRequestRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Whether the list on the page is one Sim's, or filtered
  const listNarrowedRef = useRef(false);
  const [memoriesFocused, setMemoriesFocused] = useState(false);
  const memoriesFocusedRef = useRef(memoriesFocused);
  useEffect(() => {
    memoriesFocusedRef.current = memoriesFocused;
  }, [memoriesFocused]);
  const [editedMemory, setEditedMemory] = useState<SelectedMemory | null | undefined>();
  const { status } = useWebsocket();
  const debugMode = useDebugMode();
  const [copiedSnackbar, setCopiedSnackbar] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const { showMessage } = useSnackBar();
  // Counts editor opens and closes, so a stored row that arrives late is dropped
  const editorRequestRef = useRef(0);

  const copyInteractionName = (name: string) => {
    void navigator.clipboard.writeText(name);
    setCopiedSnackbar(true);
  };

  const addMemory = useCallback((memory: MemoryEntity) => {
    setMemories((previousMemories) => [...previousMemories, memory]);
  }, []);

  const deleteMemory = useCallback((deleteMemoryRequest: DeleteMemoryRequest) => {
    setMemories((previousMemories) => previousMemories.filter((memory) => memory.id !== deleteMemoryRequest.id));
  }, []);

  const editMemory = useCallback((memory: MemoryEntity) => {
    setMemories((previousMemories) => {
      return previousMemories.map((previousMemory) => {
        if (previousMemory.id === memory.id) {
          // An edited memory comes back without its day
          return { ...memory, game_day: memory.game_day ?? previousMemory.game_day };
        }
        return previousMemory;
      });
    });
  }, []);

  const listQuery = useCallback(
    (): MemoryListQuery => ({ participantId: selectedSimRef.current?.id, ...filterRef.current }),
    [],
  );

  const getMemories = useCallback(() => {
    const sim = selectedSimRef.current;
    const narrowed = sim !== null || isFiltered(filterRef.current);
    listRequestRef.current += 1;
    const request = listRequestRef.current;
    client.memories
      .getMemories(listQuery())
      .then((memoriesResponse) => {
        if (!Array.isArray(memoriesResponse)) {
          throw new Error('The memories were not returned');
        }
        if (request === listRequestRef.current) {
          listNarrowedRef.current = narrowed;
          setMemories(memoriesResponse);
          setHasOlder(memoriesResponse.length >= MEMORY_LIST_LIMIT);
        }
        return memoriesResponse;
      })
      .catch((error: unknown) => {
        log.error('Error loading memories', error);
        // Never a list that is not the one asked for
        if ((narrowed || listNarrowedRef.current) && request === listRequestRef.current) {
          listNarrowedRef.current = false;
          setMemories([]);
          setHasOlder(undefined);
          showMessage(sim ? `Could not load the memories of ${sim.name}.` : 'Could not load the memories.', 'error');
        }
      });
  }, [listQuery, showMessage]);

  // The same list again, for what is new in it
  const refreshMemories = useCallback(() => {
    const request = listRequestRef.current;
    refreshRequestRef.current += 1;
    const refresh = refreshRequestRef.current;
    client.memories
      .getMemories(listQuery())
      .then((newest) => {
        if (Array.isArray(newest) && request === listRequestRef.current && refresh === refreshRequestRef.current) {
          setMemories((shown) => withNewestPage(shown, newest));
        }
        return newest;
      })
      .catch((error: unknown) => {
        log.error('Error refreshing memories', error);
      });
  }, [listQuery]);

  const refreshSoon = useCallback(() => {
    refreshTimerRef.current ??= setTimeout(() => {
      refreshTimerRef.current = undefined;
      refreshMemories();
    }, REFRESH_DELAY_MS);
  }, [refreshMemories]);

  const getOlderMemories = useCallback(
    (beforeId: string) => {
      const request = listRequestRef.current;
      setLoadingOlder(true);
      client.memories
        .getMemories({ ...listQuery(), beforeId })
        .then((older) => {
          if (!Array.isArray(older)) {
            throw new Error('The older memories were not returned');
          }
          setLoadingOlder(false);
          if (request === listRequestRef.current) {
            heightBeforeOlderRef.current = cardRef.current?.scrollHeight;
            setMemories((shown) => [...older, ...shown]);
            setHasOlder(older.length >= MEMORY_LIST_LIMIT);
          }
          return older;
        })
        .catch((error: unknown) => {
          log.error('Error loading older memories', error);
          setLoadingOlder(false);
          showMessage('Could not load older memories.', 'error');
        });
    },
    [listQuery, showMessage],
  );

  const changeSearch = useCallback(
    (text: string) => {
      setSearch(text);
      // What the search finds is not left inside a folded day
      setFoldedDays(ALL_OPEN);
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = setTimeout(() => {
        filterRef.current = { ...filterRef.current, search: text };
        getMemories();
      }, SEARCH_DELAY_MS);
    },
    [getMemories],
  );

  const changeKinds = useCallback(
    (picked: MemoryKind[]) => {
      setKinds(picked);
      filterRef.current = { ...filterRef.current, kinds: picked };
      getMemories();
    },
    [getMemories],
  );

  const clearFilters = useCallback(() => {
    clearTimeout(searchTimerRef.current);
    setSearch('');
    setKinds([]);
    filterRef.current = NO_FILTER;
    getMemories();
  }, [getMemories]);

  useEffect(
    () => () => {
      clearTimeout(searchTimerRef.current);
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = undefined;
    },
    [],
  );

  const selectSim = useCallback(
    (sim: SimOption | null) => {
      selectedSimRef.current = sim;
      setSelectedSim(sim);
      getMemories();
    },
    [getMemories],
  );

  const getSims = useCallback(() => {
    client.participant
      .getParticipants()
      .then((participants) => {
        if (!Array.isArray(participants)) {
          // No save is loaded yet
          return undefined;
        }
        const options = toSimOptions(participants);
        setSims(options);
        // Another save may not have the picked Sim
        const picked = selectedSimRef.current;
        if (picked && !options.some((sim) => sim.id === picked.id)) {
          selectSim(null);
        }
        return options;
      })
      .catch((error: unknown) => {
        log.error('Error loading the Sims to pick from', error);
      });
  }, [selectSim]);

  useEffect(() => {
    const removeListener = window.electron.onNewMemoryAdded((_event: any, memory: MemoryEntity) => {
      if (selectedSimRef.current || isFiltered(filterRef.current)) {
        // Only the database knows whether the pushed memory fits: ask for the list again
        refreshSoon();
      } else {
        addMemory(memory);
      }
    });

    return () => {
      removeListener();
    };
  }, [addMemory, refreshSoon]);

  const getToday = useCallback(() => {
    todayRequestRef.current += 1;
    const request = todayRequestRef.current;
    client.memories
      .getToday()
      .then(({ game_day }) => {
        if (request !== todayRequestRef.current) {
          return undefined;
        }
        todayRef.current = game_day;
        setToday(game_day);
        return game_day;
      })
      .catch((error: unknown) => {
        log.error('Error loading the Sim day', error);
      });
  }, []);

  useEffect(() => {
    const removeListener = window.electron.onGameDayChanged((_event: any, gameDay: number) => {
      // An answer still on its way is older than this
      todayRequestRef.current += 1;
      const before = todayRef.current;
      todayRef.current = gameDay;
      setToday(gameDay);
      setFoldedDays((folded) => startDay(folded, gameDay, before));
    });

    return () => {
      removeListener();
    };
  }, []);

  useEffect(() => {
    const removeListener = window.electron.onSimsChanged(() => {
      getSims();
    });

    return () => {
      removeListener();
    };
  }, [getSims]);

  // Older memories go in above: keep the one being read where it is
  useLayoutEffect(() => {
    const before = heightBeforeOlderRef.current;
    if (before !== undefined && cardRef.current) {
      cardRef.current.scrollTop += cardRef.current.scrollHeight - before;
    }
  }, [memories]);

  useLayoutEffect(() => {
    if (cardRef.current) {
      scrollAfterFoldRef.current?.(cardRef.current);
    }
    scrollAfterFoldRef.current = null;
  }, [foldedDays]);

  useEffect(() => {
    if (heightBeforeOlderRef.current !== undefined) {
      heightBeforeOlderRef.current = undefined;
      return;
    }
    // Scroll new memories into view, but only if the user isn't actively interacting with the list.
    // The day headings show once today is known, and make the list longer.
    // Read latest focus state via ref so this effect only re-runs when the list changes.
    if (cardRef.current && !memoriesFocusedRef.current) {
      cardRef.current.scrollTop = cardRef.current.scrollHeight;
    }
  }, [memories, today]);

  // Try to load memories once
  useEffect(() => {
    getMemories();
    getSims();
    getToday();
  }, [getMemories, getSims, getToday]);

  // An open memory belongs to the save it was opened from: its id is another memory in the next one
  const closeEditor = useCallback(() => {
    editorRequestRef.current += 1;
    setEditedMemory(null);
  }, []);

  useEffect(() => {
    const removeListener = window.electron.onDatabaseLoaded(() => {
      closeEditor();
      setFoldedDays(ALL_OPEN);
      getMemories();
      getSims();
      getToday();
    });

    return () => {
      removeListener();
    };
  }, [closeEditor, getMemories, getSims, getToday]);

  useEffect(() => {
    const removeListener = window.electron.onDatabaseUnloaded(() => {
      setMemories([]);
      setHasOlder(undefined);
      closeEditor();
    });

    return () => {
      removeListener();
    };
  }, [closeEditor]);

  const handleSetSelectedMemory = useCallback(
    (index: number) => {
      setTraceOpen(false);
      editorRequestRef.current += 1;
      const request = editorRequestRef.current;
      const listed = index < 0 ? undefined : memories[index];
      if (!listed?.id) {
        setEditedMemory(null);
        return;
      }

      client.memories
        .getMemory(listed.id)
        .then((stored) => {
          if (request !== editorRequestRef.current) {
            return undefined;
          }
          if (stored.id !== listed.id) {
            throw new Error(`Memory ${listed.id} was not returned`);
          }
          setEditedMemory({ memory: memoryForEditing(listed, stored), index });
          return stored;
        })
        .catch((error: unknown) => {
          log.error('Error opening memory for editing', error);
          if (request === editorRequestRef.current) {
            setEditedMemory(null);
            showMessage('Could not open that memory.', 'error');
          }
        });
    },
    [memories, showMessage],
  );

  useEffect(() => {
    const removeListener = window.electron.onMemoryDeleted((_event: any, deleteMemoryRequest: DeleteMemoryRequest) => {
      deleteMemory(deleteMemoryRequest);
      handleSetSelectedMemory(-1);
    });

    return () => {
      removeListener();
    };
  }, [deleteMemory, handleSetSelectedMemory]);

  useEffect(() => {
    const removeListener = window.electron.onMemoryEdited((_event: any, memory: MemoryEntity) => {
      editMemory(memory);
      handleSetSelectedMemory(-1);
    });

    return () => {
      removeListener();
    };
  }, [editMemory, handleSetSelectedMemory]);

  async function handleSave() {
    if (editedMemory) {
      log.debug(`Edited Memory: ${JSON.stringify(editedMemory.memory)}`);

      try {
        await client.memories.updateMemory(editedMemory.memory);
      } catch (error) {
        log.error('Error saving updated memory', error);
        if (error instanceof Error && error.cause) {
          log.error(error.cause);
        }
      } finally {
        handleSetSelectedMemory(-1);
      }
    } else {
      handleSetSelectedMemory(-1);
    }
  }

  const handleDelete = useCallback(async () => {
    if (editedMemory && editedMemory.memory.id) {
      try {
        await client.memories.deleteMemory(editedMemory.memory.id);
      } catch (error) {
        log.error('Deletion of memory failed', error);
        if (error instanceof Error && error.cause) {
          log.error(error.cause);
        }
      }
    } else {
      handleSetSelectedMemory(-1);
    }
  }, [editedMemory, handleSetSelectedMemory]);

  const handleObservationEdit = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditedMemory((previousMemory) => ({
      index: Number(previousMemory?.index),
      memory: {
        ...previousMemory?.memory,
        observation: event.target.value,
        location_id: Number(previousMemory?.memory.location_id),
      },
    }));
  }, []);

  const handleContentEdit = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditedMemory((previousMemory) => ({
      index: Number(previousMemory?.index),
      memory: {
        ...previousMemory?.memory,
        content: event.target.value,
        location_id: Number(previousMemory?.memory.location_id),
      },
    }));
  }, []);

  const handlePreActionEdit = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditedMemory((previousMemory) => ({
      index: Number(previousMemory?.index),
      memory: {
        ...previousMemory?.memory,
        pre_action: event.target.value,
        location_id: Number(previousMemory?.memory.location_id),
      },
    }));
  }, []);

  const handleActionEdit = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditedMemory((previousMemory) => ({
      index: Number(previousMemory?.index),
      memory: {
        ...previousMemory?.memory,
        action: event.target.value,
        location_id: Number(previousMemory?.memory.location_id),
      },
    }));
  }, []);

  if (!status.mod) {
    return (
      <EmptyState
        icon={<SportsEsportsOutlinedIcon />}
        title="Not connected to The Sims 4"
        description="Start a Sims 4 game to connect and see memories appear here."
      />
    );
  }

  const days = groupByDay(memories, today);
  const foldableDays = days.filter((day) => day.heading);

  const memoryRow = (memory: MemoryEntity, index: number) => {
    // A content-less memory is served with its observation/pre_action as content so the
    // in-game window can render it, so drop the repeat instead of printing it twice
    const body = [memory.observation, memory.action, memory.content]
      .filter((m, i, all) => m && all.indexOf(m) === i)
      .join('\n');
    const tag = memoryNameTag(memory, body);
    return (
      <Fragment key={memory.id ?? index}>
        <Typography
          variant="body2"
          onClick={() => {
            handleSetSelectedMemory(index);
          }}
          className="hoverHighlightTypography"
        >
          {tag ? (
            <Typography component="span" variant="body2" sx={{ color: 'text.secondary', marginRight: 0.5 }}>
              {tag}
            </Typography>
          ) : null}
          {body}
        </Typography>
        <Typography> </Typography>
      </Fragment>
    );
  };

  const dayList = days.map((day, i) => {
    // The oldest day on the page may go on in the older memories
    const more = i === 0 && hasOlder ? '+' : '';
    const single = day.memories.length === 1 && !more;
    return (
      <MemoryDay
        key={`${day.key} ${days.slice(0, i).filter((other) => other.key === day.key).length}`}
        heading={day.heading}
        count={`${day.memories.length}${more} ${single ? 'memory' : 'memories'}`}
        folded={isFolded(foldedDays, day.key)}
        onToggle={(section) => {
          // Folding a day from the middle of it leaves its heading where the reader is
          scrollAfterFoldRef.current = (card) => {
            const above = section ? card.getBoundingClientRect().top - section.getBoundingClientRect().top : 0;
            card.scrollTop -= Math.max(0, above);
          };
          setFoldedDays((folded) => toggleDay(folded, day.key));
        }}
      >
        {day.memories.map(({ memory, index }) => memoryRow(memory, index))}
      </MemoryDay>
    );
  });

  let editMemoryBox;

  if (editedMemory) {
    editMemoryBox = (
      <AppCard
        title="Edit Memory"
        icon={<EditNoteIcon fontSize="small" />}
        cardActions={
          <CardActions
            sx={{
              justifyContent: 'space-between',
              marginLeft: 1,
              marginRight: 1,
              marginBottom: 1,
            }}
          >
            <div>
              <Button
                sx={{ marginRight: 1 }}
                variant="contained"
                onClick={() => {
                  void handleSave();
                }}
              >
                Save
              </Button>
              <Button
                color="secondary"
                variant="outlined"
                onClick={() => {
                  handleSetSelectedMemory(-1);
                }}
              >
                Cancel
              </Button>
              {TraceDialog && debugMode.isEnabled && editedMemory.memory.id !== undefined && (
                <Button
                  sx={{ marginLeft: 1 }}
                  variant="outlined"
                  startIcon={<VisibilityIcon />}
                  onClick={() => {
                    setTraceOpen(true);
                  }}
                >
                  View Prompt
                </Button>
              )}
            </div>
            <div>
              <Button
                color="error"
                variant="outlined"
                onClick={() => {
                  void handleDelete();
                }}
              >
                Delete
              </Button>
            </div>
          </CardActions>
        }
      >
        {editedMemory.memory.interaction_name && (
          <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
                mr: 1,
              }}
            >
              Interaction:
            </Typography>
            <Chip
              label={editedMemory.memory.interaction_name}
              size="small"
              variant="outlined"
              onClick={() => {
                if (editedMemory.memory.interaction_name) {
                  copyInteractionName(editedMemory.memory.interaction_name);
                }
              }}
              onDelete={() => {
                if (editedMemory.memory.interaction_name) {
                  copyInteractionName(editedMemory.memory.interaction_name);
                }
              }}
              deleteIcon={<ContentCopyIcon fontSize="small" />}
              sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
            />
          </Box>
        )}
        <MemoryEditInput
          label="Observation (Shown only to the AI)"
          handleEdit={handleObservationEdit}
          value={editedMemory.memory.observation}
        />
        <MemoryEditInput
          label="Pre Action (Shown only to the AI)"
          handleEdit={handlePreActionEdit}
          value={editedMemory.memory.pre_action}
        />
        <MemoryEditInput label="Action" handleEdit={handleActionEdit} value={editedMemory.memory.action} />
        <MemoryEditInput label="Content" handleEdit={handleContentEdit} rows={5} value={editedMemory.memory.content} />
      </AppCard>
    );
  }

  const filtered = isFiltered({ search, kinds });
  const oldestId = memories[0]?.id;

  return (
    // The list shrinks to fit the window, so the page does not scroll the day heading under the bar.
    // With the editor below it, the page scrolls.
    <Box sx={{ display: 'flex', flexDirection: 'column', height: editedMemory ? 'auto' : '100%' }}>
      {sims.length > 0 ? (
        <MemoryFilterBar
          sims={sims}
          selectedSim={selectedSim}
          onSelectSim={(sim) => {
            handleSetSelectedMemory(-1);
            selectSim(sim);
          }}
          search={search}
          onSearch={changeSearch}
          kinds={kinds}
          onKinds={changeKinds}
          allDaysFolded={
            foldableDays.length > 0 ? foldableDays.every((day) => isFolded(foldedDays, day.key)) : undefined
          }
          onFoldAllDays={(folded) => {
            scrollAfterFoldRef.current = (card) => {
              card.scrollTop = card.scrollHeight;
            };
            setFoldedDays(folded ? ALL_FOLDED : ALL_OPEN);
          }}
        />
      ) : null}
      {memories.length > 0 ? (
        <Card
          ref={cardRef}
          onMouseEnter={() => {
            setMemoriesFocused(true);
          }}
          onMouseLeave={() => {
            setMemoriesFocused(false);
          }}
          sx={{
            minWidth: 275,
            minHeight: 240,
            maxHeight: editedMemory ? 400 : 700,
            marginBottom: 2,
            overflow: 'auto',
            overflowAnchor: 'none',
          }}
        >
          <CardContent>
            {hasOlder && oldestId ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', marginBottom: 2 }}>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={loadingOlder}
                  onClick={() => {
                    getOlderMemories(oldestId);
                  }}
                >
                  Load older memories
                </Button>
              </Box>
            ) : null}
            {hasOlder === false ? (
              <Typography variant="body2" sx={{ color: 'text.secondary', textAlign: 'center', marginBottom: 2 }}>
                That&apos;s all of them
              </Typography>
            ) : null}
            {dayList}
          </CardContent>
        </Card>
      ) : (
        <EmptyState
          icon={<AutoStoriesOutlinedIcon />}
          title={emptyTitle(selectedSim, filtered)}
          description={
            filtered
              ? 'Try fewer words, or other buttons above.'
              : 'Interactions between Sims in game will appear here.'
          }
          action={
            filtered ? (
              <Button variant="outlined" onClick={clearFilters}>
                Clear search and filters
              </Button>
            ) : undefined
          }
        />
      )}
      {editMemoryBox}
      {TraceDialog ? (
        <TraceDialog
          open={traceOpen}
          memoryId={editedMemory?.memory.id}
          onClose={() => {
            setTraceOpen(false);
          }}
        />
      ) : null}
      <Snackbar
        open={copiedSnackbar}
        autoHideDuration={1500}
        onClose={() => {
          setCopiedSnackbar(false);
        }}
        message="Copied to clipboard"
      />
    </Box>
  );
}
