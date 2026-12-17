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

// The Sim day of each memory in a list, oldest first. A memory made while the game was paused
// has none stored and takes the day of the nearest one made within the hour. A single memory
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

// "2 days ago" in Sim days. Nothing for a memory without a Sim day, or from a day the loaded
// save has not reached.
export function dayHeading(day: number | undefined, today: number | undefined): string | undefined {
  if (day === undefined || today === undefined || day > today) {
    return undefined;
  }
  const ago = today - day;
  if (ago === 0) {
    return 'Today';
  }
  return ago === 1 ? 'Yesterday' : `${ago} days ago`;
}
