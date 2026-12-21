import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext } from 'main/sentient-sims/services/ApiContext';
import { InteractionEventStatus } from 'main/sentient-sims/models/InteractionEventResult';
import { InteractionEvent, SSEventType } from 'main/sentient-sims/models/InteractionEvents';
import { LocationEntity } from 'main/sentient-sims/db/entities/LocationEntity';
import { SentientSim } from 'main/sentient-sims/models/SentientSim';
import { notifyMapInteraction } from 'main/sentient-sims/util/notifyRenderer';
import { mockApiContext } from './util';

vi.mock('main/sentient-sims/util/notifyRenderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('main/sentient-sims/util/notifyRenderer')>()),
  notifyMapInteraction: vi.fn(),
}));

const standIn = '{actor.0}: Talk about Recent Studies (with {actor.1})';
const renderedStandIn = 'Audrey Bennett: Talk about Recent Studies (with Yuki Behr)';

function sim(name: string, isPlayerSim: boolean): SentientSim {
  return { name, is_player_sim: isPlayerSim } as SentientSim;
}

function unmappedInteraction(sims: SentientSim[]): InteractionEvent {
  return {
    event_id: 'event-1',
    event_type: SSEventType.INTERACTION,
    location_id: 5,
    environment: {
      location_id: 5,
      world_id: 0,
      time: { second: 0, minute: 0, hour: 0, day: 0, week: 0 },
    },
    sentient_sims: sims,
    interaction_name: 'Archetype_Sage_TalkAboutRecentStudies',
    interaction_display_name: 'Talk about Recent Studies',
  };
}

// The scene runs on a stand-in line, so the mod never hears UNMAPPED_INTERACTION and never
// asks for the mapping popup. The app has to offer it.
describe('an interaction the app gives a stand-in line', () => {
  let ctx: ApiContext;
  const pair = [sim('Audrey Bennett', true), sim('Yuki Behr', false)];

  beforeEach(() => {
    ctx = mockApiContext();
    vi.spyOn(ctx.interactions, 'getInteractionDescription').mockResolvedValue(undefined);
    vi.spyOn(ctx.interactionRepository, 'recordUnmappedInteraction').mockImplementation(() => {});
    vi.spyOn(ctx.locationRepository, 'getLocation').mockReturnValue({
      name: 'Home',
      lot_type: 'Residential',
      description: '',
    } as unknown as LocationEntity);
    vi.mocked(notifyMapInteraction).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the mapping popup, filled with the stand-in line, and still runs the scene on it', async () => {
    ctx.settings.mappingNotificationEnabled = true;
    const event = unmappedInteraction(pair);

    const resolved = await ctx.ai.resolveInteractionPreAction(event);

    expect(resolved.preAction).toBe(renderedStandIn);
    expect(notifyMapInteraction).toHaveBeenCalledExactlyOnceWith({
      ...event,
      event_type: SSEventType.INTERACTION_MAPPING,
      status: InteractionEventStatus.UNMAPPED_INTERACTION,
      testing_action: standIn,
      stand_in: true,
    });
    expect(event.testing_action).toBeUndefined();
  });

  it('stays quiet when mapping notifications are off', async () => {
    ctx.settings.mappingNotificationEnabled = false;

    const resolved = await ctx.ai.resolveInteractionPreAction(unmappedInteraction(pair));

    expect(resolved.preAction).toBe(renderedStandIn);
    expect(notifyMapInteraction).not.toHaveBeenCalled();
  });

  it('stays quiet for more than two sims, which the popup cannot map', async () => {
    ctx.settings.mappingNotificationEnabled = true;

    await ctx.ai.resolveInteractionPreAction(unmappedInteraction([...pair, sim('Elliot Behr', false)]));

    expect(notifyMapInteraction).not.toHaveBeenCalled();
  });

  it('stays quiet for an interaction that already has a mapping', async () => {
    ctx.settings.mappingNotificationEnabled = true;
    vi.spyOn(ctx.interactions, 'getInteractionDescription').mockResolvedValue({ pre_actions: ['{actor.0} chats.'] });

    await ctx.ai.resolveInteractionPreAction(unmappedInteraction(pair));

    expect(notifyMapInteraction).not.toHaveBeenCalled();
  });
});
