import { ReactNode, useRef } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

type MemoryDayProperties = {
  // None for memories from before Sim days were stored, which are always open
  heading?: string;
  // "43 memories"
  count: string;
  folded: boolean;
  onToggle: (section: HTMLElement | null) => void;
  children: ReactNode;
};

// One Sim day of the list. The heading stays at the top of the list while its day scrolls
export function MemoryDay({ heading, count, folded, onToggle, children }: MemoryDayProperties) {
  const sectionRef = useRef<HTMLElement>(null);

  if (!heading) {
    return children;
  }

  return (
    <Box component="section" ref={sectionRef}>
      <Typography
        component="h3"
        variant="subtitle1"
        sx={{
          position: 'sticky',
          top: 0,
          zIndex: 1,
          // Edge to edge over the card's padding
          marginX: -2,
          marginBottom: folded ? 0.5 : 1.5,
          fontWeight: 700,
          color: 'primary.light',
          // The tint lies over a solid color, so the memories do not show through
          backgroundColor: 'background.paper',
          backgroundImage: (theme) =>
            `linear-gradient(${theme.palette.primary.main}40, ${theme.palette.primary.main}40)`,
          borderLeft: 4,
          borderColor: 'primary.main',
        }}
      >
        <ButtonBase
          aria-expanded={!folded}
          onClick={() => {
            onToggle(sectionRef.current);
          }}
          sx={{
            'display': 'flex',
            'justifyContent': 'flex-start',
            'gap': 0.5,
            'width': '100%',
            'paddingLeft': 1,
            'paddingRight': 2,
            'paddingY': 0.75,
            'font': 'inherit',
            '&:hover, &:focus-visible': { backgroundColor: 'action.hover' },
          }}
        >
          <ExpandMoreIcon sx={{ transform: folded ? 'rotate(-90deg)' : 'none', transition: 'transform 120ms ease' }} />
          {heading}
          <Typography component="span" variant="body2" sx={{ marginLeft: 'auto', color: 'text.secondary' }}>
            {count}
          </Typography>
        </ButtonBase>
      </Typography>
      {folded ? null : children}
    </Box>
  );
}
