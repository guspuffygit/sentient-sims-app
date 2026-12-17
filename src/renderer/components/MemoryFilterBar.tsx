import { Box, Button, Chip, TextField } from '@mui/material';
import { MEMORY_KINDS, MemoryKind } from 'main/sentient-sims/models/MemoryListQuery';
import { SimOption, SimPicker } from './SimPicker';

const KIND_LABELS: Record<MemoryKind, string> = {
  conversation: 'Conversations',
  thought: 'Thoughts',
  diary: 'Diary',
  woohoo: 'WooHoo',
  result: 'Action results',
};

type MemoryFilterBarProperties = {
  sims: SimOption[];
  // Null is everyone
  selectedSim: SimOption | null;
  onSelectSim: (sim: SimOption | null) => void;
  search: string;
  onSearch: (search: string) => void;
  // Empty is every kind
  kinds: MemoryKind[];
  onKinds: (kinds: MemoryKind[]) => void;
  // Undefined when the list has no days to fold
  allDaysFolded?: boolean;
  onFoldAllDays: (folded: boolean) => void;
};

// Stays at the top of the page while the memories scroll under it
export function MemoryFilterBar({
  sims,
  selectedSim,
  onSelectSim,
  search,
  onSearch,
  kinds,
  onKinds,
  allDaysFolded,
  onFoldAllDays,
}: MemoryFilterBarProperties) {
  const kindChip = (label: string, on: boolean, onClick: () => void) => (
    <Chip
      key={label}
      label={label}
      color={on ? 'primary' : 'default'}
      variant={on ? 'filled' : 'outlined'}
      aria-pressed={on}
      onClick={onClick}
    />
  );

  return (
    <Box
      sx={{
        position: 'sticky',
        top: 0,
        zIndex: 2,
        paddingTop: 1.5,
        paddingBottom: 1.5,
        backgroundColor: 'background.default',
      }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
        <SimPicker sims={sims} selected={selectedSim} onSelect={onSelectSim} />
        <TextField
          size="small"
          type="search"
          label="Search memories"
          sx={{ flexGrow: 1, minWidth: 220 }}
          value={search}
          onChange={(event) => {
            onSearch(event.target.value);
          }}
        />
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, marginTop: 1.5 }}>
        {kindChip('All', kinds.length === 0, () => {
          onKinds([]);
        })}
        {MEMORY_KINDS.map((kind) =>
          kindChip(KIND_LABELS[kind], kinds.includes(kind), () => {
            onKinds(kinds.includes(kind) ? kinds.filter((other) => other !== kind) : [...kinds, kind]);
          }),
        )}
        {allDaysFolded === undefined ? null : (
          <Button
            size="small"
            sx={{ marginLeft: 'auto' }}
            onClick={() => {
              onFoldAllDays(!allDaysFolded);
            }}
          >
            {allDaysFolded ? 'Open all days' : 'Collapse all days'}
          </Button>
        )}
      </Box>
    </Box>
  );
}
