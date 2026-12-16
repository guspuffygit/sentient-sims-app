import { Autocomplete, Box, Button, TextField } from '@mui/material';
import { ParticipantDTO } from 'main/sentient-sims/db/dto/ParticipantDTO';

export type SimOption = {
  id: string;
  name: string;
};

const EVERYONE: SimOption = { id: '', name: 'Everyone (all memories)' };

// The named Sims of the save, A to Z
export function toSimOptions(participants: ParticipantDTO[]): SimOption[] {
  return participants
    .map((participant) => ({ id: participant.id, name: participant.name?.trim() ?? '' }))
    .filter((sim) => sim.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

type SimPickerProperties = {
  sims: SimOption[];
  // Null is everyone
  selected: SimOption | null;
  onSelect: (sim: SimOption | null) => void;
};

export function SimPicker({ sims, selected, onSelect }: SimPickerProperties) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
      <Autocomplete
        size="small"
        disableClearable
        sx={{ width: 360 }}
        options={[EVERYONE, ...sims]}
        value={selected ?? EVERYONE}
        getOptionLabel={(sim) => sim.name}
        getOptionKey={(sim) => sim.id}
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onChange={(_event, sim) => {
          onSelect(sim.id === EVERYONE.id ? null : sim);
        }}
        renderOption={({ key, ...optionProps }, sim) => (
          <Box
            component="li"
            key={key}
            {...optionProps}
            sx={sim.id === EVERYONE.id ? { fontWeight: 'bold', borderBottom: 1, borderColor: 'divider' } : undefined}
          >
            {sim.name}
          </Box>
        )}
        renderInput={(params) => <TextField {...params} label="Show memories of" />}
      />
      {selected ? (
        <Button
          variant="outlined"
          onClick={() => {
            onSelect(null);
          }}
        >
          Show everyone
        </Button>
      ) : null}
    </Box>
  );
}
