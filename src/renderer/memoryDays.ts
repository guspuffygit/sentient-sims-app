import { MemoryEntity } from 'main/sentient-sims/db/entities/MemoryEntity';

const HOUR_MS = 60 * 60 * 1000;

// Stored timestamps are UTC, as "2026-12-16 20:51:07"
function playedAt(memory: MemoryEntity | undefined): Date | undefined {
  const date = new Date(`${memory?.timestamp?.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function withinAnHour(a: MemoryEntity, b: MemoryEntity): boolean {
  const first = playedAt(a);
  const second = playedAt(b);
  return first !== undefined && second !== undefined && Math.abs(first.getTime() - second.getTime()) <= HOUR_MS;
}

// The Sim day of each memory in a list, oldest first. One without a stored day takes the day of
// the dated memory before it, else after it, when that was made within the hour. A single memory
// that falls between two of the same day belongs to it: around midnight a scene can be stored
// after the next day's first memories.
export function simDays(memories: MemoryEntity[]): (number | undefined)[] {
  const dated = memories.flatMap((memory, index) =>
    typeof memory.game_day === 'number' ? [{ memory, index, day: memory.game_day }] : [],
  );
  let next = 0;
  return memories.map((memory, index) => {
    while (next < dated.length && dated[next].index < index) {
      next += 1;
    }
    const before = next > 0 ? dated[next - 1] : undefined;
    const own = dated[next]?.index === index ? dated[next] : undefined;
    const after = own ? dated.at(next + 1) : dated.at(next);
    if (own) {
      return before && after && before.day === after.day ? before.day : own.day;
    }
    return [before, after].find((neighbour) => neighbour && withinAnHour(neighbour.memory, memory))?.day;
  });
}

const DAY_UNKNOWN = 'Day unknown';

// Memories from days played before the save was loaded again from an earlier one
const LATER_DAY = 'A later day';

// "2 days ago" in Sim days. Nothing for a memory without a Sim day.
export function dayHeading(day: number | undefined, today: number | undefined): string | undefined {
  if (day === undefined || today === undefined) {
    return undefined;
  }
  if (day > today) {
    return LATER_DAY;
  }
  const ago = today - day;
  if (ago === 0) {
    return 'Today';
  }
  return ago === 1 ? 'Yesterday' : `${ago} days ago`;
}

export type DayOfMemories = {
  // Stays the same when the next Sim day turns Today into Yesterday
  key: string;
  // None for the memories above the first day
  heading?: string;
  // Each with its place in the whole list
  memories: { memory: MemoryEntity; index: number }[];
};

// The list cut into its Sim days. Memories without a day need a heading only where they would
// read as part of the day above.
export function groupByDay(memories: MemoryEntity[], today: number | undefined): DayOfMemories[] {
  const days = simDays(memories);
  const groups: DayOfMemories[] = [];
  memories.forEach((memory, index) => {
    const above = groups.at(-1);
    const own = dayHeading(days[index], today);
    const heading = own ?? (above?.heading && DAY_UNKNOWN);
    const key = !own || own === LATER_DAY ? (heading ?? DAY_UNKNOWN) : String(days[index]);
    if (above && above.heading === heading) {
      above.memories.push({ memory, index });
    } else {
      groups.push({ key, heading, memories: [{ memory, index }] });
    }
  });
  return groups;
}

// Which days are folded: every day like `rest`, except the ones named
export type FoldedDays = { rest: boolean; except: string[] };

export const ALL_OPEN: FoldedDays = { rest: false, except: [] };
export const ALL_FOLDED: FoldedDays = { rest: true, except: [] };

export function isFolded(folded: FoldedDays, key: string): boolean {
  return folded.except.includes(key) ? !folded.rest : folded.rest;
}

export function toggleDay(folded: FoldedDays, key: string): FoldedDays {
  return {
    ...folded,
    except: folded.except.includes(key) ? folded.except.filter((other) => other !== key) : [...folded.except, key],
  };
}

// A new Sim day starts the way the day before it is, so an open Today stays open past midnight
export function startDay(folded: FoldedDays, day: number, before: number | undefined): FoldedDays {
  const same = before === undefined || isFolded(folded, String(day)) === isFolded(folded, String(before));
  return same ? folded : toggleDay(folded, String(day));
}
