import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Modal,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { IpcRendererEvent } from 'electron';
import {
  ActorMapping,
  formatListToString,
  getMappingStringErrorPairs,
  getMappingStringReplacementPairs,
} from 'main/sentient-sims/formatter/PromptFormatter';
import { InteractionEvent, InteractionMappingEvent, SSEventType } from 'main/sentient-sims/models/InteractionEvents';
import { SentientSim } from 'main/sentient-sims/models/SentientSim';
import { Dispatch, ReactNode, SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { JSX } from 'react/jsx-runtime';
import { InteractionEventResult } from 'main/sentient-sims/models/InteractionEventResult';
import log from 'electron-log';
import { appApiUrl } from 'main/sentient-sims/constants';
import { CreateMemoryRequest } from 'main/sentient-sims/models/GetMemoryRequest';
import { InteractionDTO, BasicInteraction } from 'main/sentient-sims/db/dto/InteractionDTO';
import SpaceBetweenDiv from './SpaceBetweenDiv';
import { SentientSimsAppClient } from 'main/sentient-sims/clients/SentientSimsAppClient';
import { MappingReview } from 'main/sentient-sims/models/MappingReview';
import { MappingReviewPanel } from './MappingReviewPanel';
import { Membership } from 'main/sentient-sims/wrappers/Membership';
import { useAuth } from 'renderer/providers/AuthProvider';
import { useSnackBar } from 'renderer/providers/SnackBarProvider';

type SimMappingRowProperties = {
  sentientSim: SentientSim;
  setInput: Dispatch<SetStateAction<string>>;
};

type ReplacementOutput = {
  outputNodes: ReactNode[];
  hasErrors: boolean;
  actionString: string;
};

export function replaceActorStringWithSimNames(targetString: string, replacements: ActorMapping[]): string {
  let actionString: string = targetString;

  replacements.forEach((replacement) => {
    actionString = actionString.replaceAll(replacement.actor, replacement.mapping);
  });

  return actionString;
}

export function replaceKeyValuePairs(
  targetString: string,
  replacements: ActorMapping[],
  errors: Map<string, string>,
): ReplacementOutput {
  let actionString: string[] = [targetString];
  let newLines: ReactNode[] = [targetString];
  let foundError = false;

  replacements.forEach((replacement) => {
    newLines = newLines.flatMap((node) => {
      if (typeof node !== 'string') {
        return [node];
      }

      const regex = new RegExp(`\\b${replacement.mapping}\\b`, 'gi');

      return node.split(regex).reduce<ReactNode[]>((acc, value, index, array) => {
        acc.push(value);
        if (index < array.length - 1) {
          acc.push(
            <Tooltip title={replacement.actor} placement="top">
              <Chip label={replacement.mapping} variant="filled" />
            </Tooltip>,
          );
        }
        return acc;
      }, []);
    });
  });

  replacements.forEach((replacement) => {
    actionString = actionString.flatMap((node) => {
      const regex = new RegExp(`\\b${replacement.mapping}\\b`, 'gi');

      return node.split(regex).reduce<string[]>((acc, value, index, array) => {
        acc.push(value);
        if (index < array.length - 1) {
          acc.push(replacement.actor);
        }
        return acc;
      }, []);
    });
  });

  errors.forEach((errorMessage, error) => {
    newLines = newLines.flatMap((node) => {
      if (typeof node !== 'string') {
        return [node];
      }

      const regex = new RegExp(`\\b${error}\\b`, 'gi');

      if (regex.test(node)) {
        foundError = true;
      }

      return node.split(regex).reduce<ReactNode[]>((acc, value, index, array) => {
        acc.push(value);
        if (index < array.length - 1) {
          acc.push(
            <Tooltip title={errorMessage} placement="top">
              <Chip label={error} color="error" />
            </Tooltip>,
          );
        }
        return acc;
      }, []);
    });
  });

  return {
    outputNodes: newLines,
    hasErrors: foundError,
    actionString: actionString.join(''),
  };
}

export function SimMappingRow({ sentientSim, setInput }: SimMappingRowProperties) {
  function add(piece: string) {
    // TODO: Input at cursor location instead of the end if the cursor is within the text box
    setInput((previousInput) => `${previousInput}${piece} `);
  }

  return (
    <Box>
      <Button
        onClick={() => {
          add(sentientSim.name);
        }}
      >
        {sentientSim.name}
      </Button>
      {sentientSim.gender === 'Male' ? (
        <>
          <Button
            onClick={() => {
              add(`he.${sentientSim.name}`);
            }}
          >
            he
          </Button>
          <Button
            onClick={() => {
              add(`him.${sentientSim.name}`);
            }}
          >
            him
          </Button>
          <Button
            onClick={() => {
              add(`his.${sentientSim.name}`);
            }}
          >
            his
          </Button>
          <Button
            onClick={() => {
              add(`himself.${sentientSim.name}`);
            }}
          >
            himself
          </Button>
        </>
      ) : (
        <>
          <Button
            onClick={() => {
              add(`she.${sentientSim.name}`);
            }}
          >
            she
          </Button>
          <Button
            onClick={() => {
              add(`her.${sentientSim.name}`);
            }}
          >
            her
          </Button>
          <Button
            onClick={() => {
              add(`herself.${sentientSim.name}`);
            }}
          >
            herself
          </Button>
        </>
      )}
    </Box>
  );
}

const client = new SentientSimsAppClient();

export function InteractionMappingComponent() {
  const [event, setEvent] = useState<InteractionMappingEvent | undefined | null>();
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [testResults, setTestResults] = useState<InteractionEventResult[]>([]);
  const [review, setReview] = useState<MappingReview | undefined>();
  const [reviewLoading, setReviewLoading] = useState(false);
  // Which review is current, so one that lands after Edit or Cancel is dropped
  const reviewRunRef = useRef(0);
  const [namesFromSave, setNamesFromSave] = useState<string[]>([]);
  const [heldSaveToMemory, setHeldSaveToMemory] = useState(false);
  const { showMessage } = useSnackBar();
  const { userAttributes } = useAuth();

  const isMapper = new Membership(userAttributes).isMapper();
  const popupOpen = !!event;
  // Stand-in offers already shown, so a cancelled one stays quiet until the app restarts
  const offeredStandInsRef = useRef(new Set<string>());

  const clearReview = useCallback(() => {
    reviewRunRef.current += 1;
    setReview(undefined);
    setReviewLoading(false);
  }, []);

  const onClose = useCallback(() => {
    clearReview();
    setTestResults([]);
    setNamesFromSave([]);
    setEvent(null);
    setInput('');
    setLoading(false);
  }, [clearReview]);

  useEffect(() => {
    const removeListener = window.electron.onMapInteraction(
      (_event: IpcRendererEvent, receivedEvent: InteractionMappingEvent) => {
        const { stand_in: standIn, ...interactionEvent } = receivedEvent;
        if (standIn) {
          const offered = offeredStandInsRef.current;
          if (!isMapper || popupOpen || offered.has(interactionEvent.interaction_name)) {
            return;
          }
          offered.add(interactionEvent.interaction_name);
        }

        onClose();
        setEvent(interactionEvent);

        if (interactionEvent.testing_action) {
          const formattedInput = replaceActorStringWithSimNames(
            interactionEvent.testing_action,
            getMappingStringReplacementPairs(interactionEvent.sentient_sims),
          );
          setInput(formattedInput);
        } else {
          const simNames = interactionEvent.sentient_sims.map((sim) => sim.name);
          const simNamesList = formatListToString(simNames);
          setInput(`${simNamesList} are `);
        }
      },
    );

    return () => {
      removeListener();
    };
  }, [onClose, isMapper, popupOpen]);

  function add(piece: string) {
    // TODO: Input at cursor location instead of the end if the cursor is within the text box
    setInput((previousInput) => `${previousInput}${piece} `);
  }

  const rows: JSX.Element[] = [];
  if (event?.sentient_sims) {
    event.sentient_sims.forEach((sentientSim) => {
      rows.push(<SimMappingRow sentientSim={sentientSim} setInput={setInput} />);
    });

    if (event.sentient_sims.length > 2) {
      const nonInitiatorParticipants: string[] = [];
      for (let i = 1; i < event.sentient_sims.length; i++) {
        nonInitiatorParticipants.push(event.sentient_sims[i].name);
      }
      rows.push(
        <Box>
          <Button
            onClick={() => {
              add(nonInitiatorParticipants.join(', '));
            }}
          >
            non_initiator_participants
          </Button>
        </Box>,
      );
      // {non_initiator_participants}
    }
  }

  const output = replaceKeyValuePairs(
    input,
    getMappingStringReplacementPairs(event?.sentient_sims),
    getMappingStringErrorPairs(event?.sentient_sims),
  );

  async function handleSave(saveToMemory: boolean, force = false) {
    if (!event) {
      return;
    }

    setLoading(true);

    const formattedOutput = replaceKeyValuePairs(
      input,
      getMappingStringReplacementPairs(event.sentient_sims),
      getMappingStringErrorPairs(event.sentient_sims),
    );

    const interaction: InteractionDTO & { force?: boolean } = {
      name: event.interaction_name,
      event,
      action: formattedOutput.actionString,
      ignored: false,
      ...(force ? { force: true } : {}),
    };

    try {
      const response = await fetch(`${appApiUrl}/interactions`, {
        method: 'POST',
        body: JSON.stringify(interaction),
        headers: { 'Content-Type': 'application/json' },
      });
      // Held back because the text names somebody in this save. Nothing was published:
      // show who, and let it through only on a second, deliberate press.
      if (response.status === 422) {
        const refusal = (await response.json()) as { names?: string[] };
        setHeldSaveToMemory(saveToMemory);
        setNamesFromSave(refusal.names?.length ? refusal.names : ['a name from your save']);
        setLoading(false);
        return;
      }
      if (!response.ok) {
        throw new Error(`Request failed with status ${response.status}`);
      }
      showMessage(`Saved online: ${event.interaction_name}`, 'success');
    } catch (error) {
      showMessage(`Failed to save online: ${event.interaction_name}`, 'error');
      log.error(`Error saving interaction online: ${event.interaction_name}`, error);
      setLoading(false);
      return;
    }

    try {
      if (!testResults[0].memory) {
        throw Error('No test results present when saving interaction');
      }

      if (saveToMemory) {
        const memory: CreateMemoryRequest = {
          memory: testResults[0].memory,
          participants: event.sentient_sims.map((sim) => {
            return {
              id: sim.sim_id,
            };
          }),
        };
        await client.memories.createMemory(memory);
      }
    } catch (error) {
      log.error('An error occurred saving interaction:', error);
    }

    setLoading(false);
    onClose();
  }

  async function handleSaveLocally() {
    if (!event || !event.interaction_name) {
      log.error('Cannot save locally, event or interaction_name is missing');
      return;
    }

    setLoading(true);

    const formattedOutput = replaceKeyValuePairs(
      input,
      getMappingStringReplacementPairs(event.sentient_sims),
      getMappingStringErrorPairs(event.sentient_sims),
    );

    const interaction: BasicInteraction = {
      name: event.interaction_name,
      action: formattedOutput.actionString,
      ignored: false,
    };

    try {
      const response = await fetch(`${appApiUrl}/interactions/save-locally`, {
        method: 'POST',
        body: JSON.stringify(interaction),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`Request failed with status ${response.status}`);
      }
      showMessage(`Saved locally: ${interaction.name}`, 'success');
    } catch (error) {
      showMessage(`Failed to save locally: ${interaction.name}`, 'error');
      log.error(`Error saving interaction locally: ${interaction.name}`, error);
      setLoading(false);
      return;
    }

    setLoading(false);
    onClose();
  }

  async function runReview(action: string, results: InteractionEventResult[]) {
    if (!event) {
      return;
    }
    reviewRunRef.current += 1;
    const run = reviewRunRef.current;
    setReview(undefined);
    setReviewLoading(true);
    try {
      const reviewed = await client.mapping.review({
        kind: 'interaction',
        name: event.interaction_name,
        action,
        samples: results.map((result) => result.text ?? ''),
        sims: event.sentient_sims.map((sim) => ({ name: sim.name, gender: sim.gender })),
      });
      if (run === reviewRunRef.current) {
        setReview(reviewed);
      }
    } catch (error) {
      log.error('An error occurred reviewing the mapping:', error);
    }
    if (run === reviewRunRef.current) {
      setReviewLoading(false);
    }
  }

  function applySuggestion() {
    if (!event || !review?.suggestion) {
      return;
    }
    setInput(replaceActorStringWithSimNames(review.suggestion, getMappingStringReplacementPairs(event.sentient_sims)));
    clearReview();
    setTestResults([]);
  }

  async function handleTest() {
    if (!event) {
      return;
    }

    setLoading(true);

    try {
      const testOutput = replaceKeyValuePairs(
        input,
        getMappingStringReplacementPairs(event.sentient_sims),
        getMappingStringErrorPairs(event.sentient_sims),
      );

      const testEvent: InteractionEvent = {
        interaction_name: event.interaction_name,
        testing_action: testOutput.actionString,
        event_id: event.event_id,
        location_id: event.location_id,
        event_type: SSEventType.INTERACTION,
        environment: event.environment,
        sentient_sims: event.sentient_sims,
      };

      const results = await Promise.all([
        client.ai.interactionEvent(testEvent),
        client.ai.interactionEvent(testEvent),
        client.ai.interactionEvent(testEvent),
      ]);

      results.forEach((result) => {
        log.info(`status: ${result.status}`);
      });

      setTestResults(results);
      void runReview(testOutput.actionString, results);
    } catch (error) {
      log.error('An error occurred:', error);
    }

    setLoading(false);
  }

  let testOutcome: ReactNode;
  if (testResults.length > 0) {
    const items: ReactNode[] = [];
    items.push(
      <MappingReviewPanel
        key="review"
        review={review}
        loading={reviewLoading}
        suggestionText={
          review?.suggestion && event
            ? replaceActorStringWithSimNames(review.suggestion, getMappingStringReplacementPairs(event.sentient_sims))
            : undefined
        }
        onUseSuggestion={applySuggestion}
      />,
    );
    testResults.forEach((result, index) => {
      const itemKey = `${index}-${result.text ?? ''}`;
      items.push(
        <Typography key={`label-${itemKey}`} sx={{ marginBottom: 1 }}>
          Test {index + 1}:
        </Typography>,
      );
      items.push(
        <Typography key={`result-${itemKey}`} variant="body2" sx={{ marginBottom: 1 }}>
          {result.text}
        </Typography>,
      );
    });
    testOutcome = items;
  } else {
    testOutcome = (
      <>
        {rows}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            marginTop: 1,
          }}
        >
          <TextField
            id="outlined-basic"
            variant="outlined"
            multiline
            rows={5}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
            }}
            size="small"
            // label={label}
            fullWidth
            sx={{ height: '100%', marginBottom: 1 }}
          />
        </Box>
        <Box>
          <Typography variant="body2" sx={{ marginBottom: 1 }}>
            Prompt:
          </Typography>
          <Typography variant="body2" sx={{ lineHeight: 3 }}>
            {output.outputNodes}
          </Typography>
        </Box>
      </>
    );
  }

  return (
    <>
      <Modal open={!!event} onClose={onClose}>
        <Box
          sx={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: 1000,
            maxWidth: '95vw',
            maxHeight: '90vh',
            overflowY: 'auto',
            bgcolor: 'background.paper',
            boxShadow: 24,
            p: 4,
          }}
        >
          <Typography>Interaction Name: {event?.interaction_name}</Typography>
          <Divider sx={{ marginTop: 1, marginBottom: 1 }} />
          {testOutcome}
          <Divider sx={{ marginTop: 1, marginBottom: 2 }} />
          <Box>
            <SpaceBetweenDiv>
              <div>
                {testResults.length > 0 ? (
                  <div>
                    <Tooltip title="This will save the interaction mapping, and add Test 1 to your Sims memories.">
                      <Button
                        loading={loading}
                        color="secondary"
                        variant="outlined"
                        onClick={() => {
                          void handleSave(true);
                        }}
                        sx={{ marginRight: 1 }}
                      >
                        Save + Add Memory
                      </Button>
                    </Tooltip>
                    <Tooltip title="This will save interaction mapping localy">
                      <Button
                        loading={loading}
                        color="primary"
                        variant="contained"
                        onClick={() => {
                          void handleSaveLocally();
                        }}
                        sx={{ marginRight: 1 }}
                      >
                        Save Locally
                      </Button>
                    </Tooltip>
                    <Tooltip title="This will save the interaction mapping without modifying Sims memories.">
                      <Button
                        loading={loading}
                        color="secondary"
                        variant="outlined"
                        onClick={() => {
                          void handleSave(false);
                        }}
                        sx={{ marginRight: 1 }}
                      >
                        Save
                      </Button>
                    </Tooltip>
                    <Button
                      loading={loading}
                      color="secondary"
                      variant="outlined"
                      onClick={() => {
                        clearReview();
                        setTestResults([]);
                      }}
                    >
                      Edit
                    </Button>
                  </div>
                ) : (
                  <div>
                    <Button
                      loading={loading}
                      color="secondary"
                      variant="outlined"
                      onClick={() => {
                        void handleTest();
                      }}
                      disabled={output.hasErrors}
                      sx={{ marginRight: 1 }}
                    >
                      Test
                    </Button>
                  </div>
                )}
              </div>
              <div>
                <Button
                  color="secondary"
                  variant="outlined"
                  onClick={() => {
                    onClose();
                  }}
                >
                  Cancel
                </Button>
              </div>
            </SpaceBetweenDiv>
          </Box>
        </Box>
      </Modal>
      <Dialog
        open={namesFromSave.length > 0}
        onClose={() => {
          setNamesFromSave([]);
        }}
      >
        <DialogTitle>This text names somebody in your save</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {namesFromSave.length === 1
              ? `"${namesFromSave[0]}" is a name from your save.`
              : `${namesFromSave.map((name) => `"${name}"`).join(', ')} are names from your save.`}{' '}
            An online mapping is shared with everyone who uses the mod, and nobody else has a sim by that name - they
            would read your sim's name in their own game.
          </DialogContentText>
          <DialogContentText sx={{ mt: 1 }}>
            Nothing has been published. Press Edit and use the sim buttons where the names are, then save again, or
            publish anyway if the word really is meant to be there.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            variant="contained"
            onClick={() => {
              setNamesFromSave([]);
            }}
          >
            Let me fix it
          </Button>
          <Button
            color="warning"
            loading={loading}
            onClick={() => {
              setNamesFromSave([]);
              void handleSave(heldSaveToMemory, true);
            }}
          >
            Publish anyway
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
