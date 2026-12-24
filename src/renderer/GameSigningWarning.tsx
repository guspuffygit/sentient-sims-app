import { useState } from 'react';
import { Alert, Button } from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { appApiUrl } from 'main/sentient-sims/constants';
import type { GameSigningStatus } from 'main/sentient-sims/services/GameSigningService';

const QUERY_KEY = ['gameSigningStatus'];

function warningText(status: GameSigningStatus): string {
  if (!status.found) {
    return 'The Sims 4 was not found, so the in-game overlay cannot be set up. Set Game App Path under Advanced.';
  }
  if (status.gameRunning) {
    return 'The Sims 4 is not set up for the in-game overlay yet. Close the game and the app will set it up.';
  }
  return `The app could not set up The Sims 4 for the in-game overlay.${status.error ? ` ${status.error}` : ''}`;
}

export function GameSigningWarning() {
  const queryClient = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  const { data: status } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => (await (await fetch(`${appApiUrl}/update/game-signing`)).json()) as GameSigningStatus,
    enabled: window.electron.isMac,
    refetchInterval: 15000,
  });

  if (!status?.supported || status.signed) {
    return null;
  }

  const retry = async () => {
    setRetrying(true);
    try {
      const response = await fetch(`${appApiUrl}/update/game-signing`, { method: 'POST' });
      queryClient.setQueryData(QUERY_KEY, (await response.json()) as GameSigningStatus);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Alert
      severity="warning"
      sx={{ marginBottom: 2 }}
      action={
        status.found && !status.gameRunning ? (
          <Button color="inherit" size="small" disabled={retrying} onClick={() => void retry()}>
            {retrying ? 'Working' : 'Try again'}
          </Button>
        ) : undefined
      }
    >
      {warningText(status)}
    </Alert>
  );
}
