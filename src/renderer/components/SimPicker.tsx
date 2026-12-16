import { Autocomplete, TextField } from '@mui/material';
import { ParticipantDTO } from 'main/sentient-sims/db/dto/ParticipantDTO';

export type SimOption = {
  id: string;
  name: string;
};

const EVERYONE: SimOption = { id: '', name: 'Everyone' };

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
    <Autocomplete
      size="small"
      sx={{ maxWidth: 360, marginBottom: 2 }}
      options={[EVERYONE, ...sims]}
      value={selected ?? EVERYONE}
      getOptionLabel={(sim) => sim.name}
      getOptionKey={(sim) => sim.id}
      isOptionEqualToValue={(option, value) => option.id === value.id}
      onChange={(_event, sim) => {
        onSelect(sim && sim.id !== EVERYONE.id ? sim : null);
      }}
      renderInput={(params) => <TextField {...params} label="Show memories of" />}
    />
  );
}
