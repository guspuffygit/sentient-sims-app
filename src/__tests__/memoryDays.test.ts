import { describe, expect, it } from 'vitest';
import { MemoryEntity, toModMemory } from 'main/sentient-sims/db/entities/MemoryEntity';
import {
  ALL_FOLDED,
  ALL_OPEN,
  dayHeading,
  groupByDay,
  isFolded,
  simDays,
  startDay,
  toggleDay,
} from 'renderer/memoryDays';

// One memory a minute from noon, with these Sim days stored
function list(...days: (number | undefined)[]): MemoryEntity[] {
  return days.map((game_day, i) => ({
    location_id: 1,
    game_day,
    timestamp: `2026-12-16 12:${String(i).padStart(2, '0')}:00`,
  }));
}

describe('simDays', () => {
  it('keeps the stored days', () => {
    expect(simDays(list(3, 3, 4, 6))).toEqual([3, 3, 4, 6]);
    expect(simDays([])).toEqual([]);
  });

  it('gives a memory without a day the one of its neighbour', () => {
    expect(simDays(list(3, undefined, undefined, 3, 4, undefined))).toEqual([3, 3, 3, 3, 4, 4]);
    expect(simDays(list(undefined, 5))).toEqual([5, 5]);
  });

  it('leaves the day open when the neighbours were made more than an hour away, or there are none', () => {
    const old = { location_id: 1, timestamp: '2026-08-14 20:00:00' };
    expect(simDays([old, ...list(5)])).toEqual([undefined, 5]);
    expect(simDays([old, { location_id: 1 }])).toEqual([undefined, undefined]);
  });

  it('puts a single memory between two of the same day with them', () => {
    expect(simDays(list(4, 3, 4, 4))).toEqual([4, 4, 4, 4]);
    // A save loaded again from an earlier day
    expect(simDays(list(9, 9, 4, 4, 5))).toEqual([9, 9, 4, 4, 5]);
  });
});

describe('dayHeading', () => {
  it('counts in Sim days', () => {
    expect(dayHeading(10, 10)).toBe('Today');
    expect(dayHeading(9, 10)).toBe('Yesterday');
    expect(dayHeading(1, 10)).toBe('9 days ago');
  });

  it('says so when the save was loaded again from an earlier day', () => {
    expect(dayHeading(11, 10)).toBe('A later day');
  });

  it('says nothing without a Sim day, or without today', () => {
    expect(dayHeading(undefined, 10)).toBeUndefined();
    expect(dayHeading(10, undefined)).toBeUndefined();
  });
});

describe('groupByDay', () => {
  it('cuts the list into days and keeps each memory at its place in the list', () => {
    const days = groupByDay(list(3, 3, 4), 4);
    expect(days.map(({ key, heading }) => [key, heading])).toEqual([
      ['3', 'Yesterday'],
      ['4', 'Today'],
    ]);
    expect(days.map((day) => day.memories.map(({ index }) => index))).toEqual([[0, 1], [2]]);
    expect(groupByDay([], 4)).toEqual([]);
  });

  it('puts the days still to come under one heading', () => {
    expect(groupByDay(list(9, 10, 11, 9, 9), 9).map(({ key, heading }) => [key, heading])).toEqual([
      ['9', 'Today'],
      ['A later day', 'A later day'],
      ['9', 'Today'],
    ]);
  });

  it('leaves the memories without a heading when today is not known', () => {
    expect(groupByDay(list(3, 4), undefined)).toMatchObject([{ heading: undefined, memories: [{}, {}] }]);
  });
});

describe('folded days', () => {
  it('folds one day, or all but one', () => {
    expect(isFolded(toggleDay(ALL_OPEN, '3'), '3')).toBe(true);
    expect(isFolded(toggleDay(ALL_OPEN, '3'), '4')).toBe(false);
    expect(isFolded(toggleDay(ALL_FOLDED, '3'), '3')).toBe(false);
    expect(isFolded(toggleDay(ALL_FOLDED, '3'), '4')).toBe(true);
    expect(toggleDay(toggleDay(ALL_OPEN, '3'), '3')).toEqual(ALL_OPEN);
  });

  it('starts a new day like the day before it', () => {
    expect(isFolded(startDay(toggleDay(ALL_FOLDED, '3'), 4, 3), '4')).toBe(false);
    expect(isFolded(startDay(toggleDay(ALL_OPEN, '3'), 4, 3), '4')).toBe(true);
    expect(startDay(ALL_FOLDED, 4, 3)).toBe(ALL_FOLDED);
    expect(startDay(ALL_OPEN, 4, undefined)).toBe(ALL_OPEN);
  });
});

it('stays out of the copy the mod gets', () => {
  expect(toModMemory({ location_id: 1, content: 'A walk.', game_day: 4 })).toEqual({
    location_id: 1,
    content: 'A walk.',
  });
});
