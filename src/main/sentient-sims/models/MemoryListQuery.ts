// What a memory is to the player. Every stored row is exactly one of these.
export const MEMORY_KINDS = ['conversation', 'thought', 'diary', 'woohoo', 'result'] as const;

export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryListQuery = {
  // Only the memories this Sim is part of
  participantId?: string;
  // Every word has to fit: it is in the memory's shown text, or names a Sim who was there
  search?: string;
  // Any of these kinds; empty is every kind
  kinds?: MemoryKind[];
  // Only memories older than this one
  beforeId?: string;
};

// A list answers with at most this many memories, the newest ones that fit the query
export const MEMORY_LIST_LIMIT = 100;
