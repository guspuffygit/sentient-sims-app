// Memory ids are 64-bit game handles — bigger than float64 holds, so like participant ids
// they cross every JSON/IPC boundary as strings and only become BigInt at a sqlite bind.
export type MemoryEntity = {
  id?: string;
  pre_action?: string;
  observation?: string;
  content?: string;
  location_id: number;
  timestamp?: string;
  action?: string;
  event_type?: string;
  interaction_name?: string;
  // Owner: whose inner voice a monologue/reflection/thought row is. The mod's memories
  // window attributes the row by these (overlay_memories.split_lines), so they ride the
  // websocket pushes too.
  owner_participant_id?: string;
  owner_name?: string;
  // V-4: renderer-only name tags (stripped from the mod-bound copy via toModMemory)
  participant_names?: string[];
  // Renderer-only too: the Sim day it was made on, from memory_index
  game_day?: number | null;
};

// Raw memory row as read with safeIntegers() (all INTEGER columns arrive as bigint).
export type MemoryRow = Omit<MemoryEntity, 'id' | 'location_id' | 'game_day'> & {
  id: bigint;
  location_id: bigint;
};

export function toMemoryEntity(row: MemoryRow): MemoryEntity {
  return { ...row, id: row.id.toString(), location_id: Number(row.location_id) };
}

// The row shape handed to the mod: SentientMemory.from_row ignores fields it does not know,
// and the overlay's memories window reads the owner fields off the raw row.
export function toModMemory(memory: MemoryEntity): MemoryEntity {
  const modRow = { ...memory };
  delete modRow.participant_names;
  delete modRow.game_day;
  return modRow;
}

// The mod's Flash memories window concatenates the whole list into one htmlText string, so a
// raw '<' in any memory (e.g. a game repr like "<EnqueueResult: ...>" in a cancel reason) opens
// an unclosed tag that swallows every memory after it. Angle brackets become guillemets: safe in
// htmlText, and still readable in the plain-text subtitle field.
export function neutralizeMarkup(text: string): string {
  return text.replace(/</g, '‹').replace(/>/g, '›');
}

// The in-game memories window renders a row as `action` + `content` and reads content into a
// Flash String: a null one throws on the first character access, and because the window redraws
// the whole list in one pass, a single content-less row blanks every memory in it. Outcome rows
// and pre-action fallbacks keep their text in observation/pre_action, so anything handed to the
// mod (the GET /memories hydrate and the memory_created/memory_edited websocket pushes) goes
// through this first: every row gets a string content and markup-safe text. The stored row keeps
// its own shape. All four text fields are neutralized together so consumers that compare them
// (like the app's duplicate-line filter) still see identical strings.
export function withDisplayContent(memory: MemoryEntity): MemoryEntity {
  const content = memory.content?.trim()
    ? memory.content
    : memory.observation?.trim() || memory.pre_action?.trim() || '';

  return {
    ...memory,
    content: neutralizeMarkup(content),
    action: memory.action ? neutralizeMarkup(memory.action) : memory.action,
    observation: memory.observation ? neutralizeMarkup(memory.observation) : memory.observation,
    pre_action: memory.pre_action ? neutralizeMarkup(memory.pre_action) : memory.pre_action,
  };
}

const TEXT_FIELDS = ['pre_action', 'observation', 'content', 'action'] as const;

// The mod leaves empty fields out of the request, and a text box may drop carriage returns
function editorText(text?: string | null): string {
  return (text ?? '').replace(/\r/g, '');
}

// An editor that was handed a display copy (withDisplayContent) sends every field back on
// Save. A text field that still reads the way it was shown was not edited, so it keeps its
// stored value; one that differs, or was emptied, is the player's edit.
export function keepUntouchedText(edited: MemoryEntity, stored: MemoryEntity): MemoryEntity {
  const shown = withDisplayContent(stored);
  const kept = { ...stored, ...edited };
  TEXT_FIELDS.forEach((field) => {
    kept[field] = editorText(edited[field]) === editorText(shown[field]) ? stored[field] : edited[field];
  });
  return kept;
}
