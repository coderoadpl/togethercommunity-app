import type { ReactNode } from 'react';
import { Stack } from '@mui/material';

import { PanelFilterChip, PanelFilterCount } from '../../theme.js';

interface FilterChipOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number | undefined;
  'data-testid'?: string | undefined;
}

interface FilterChipsProps<T extends string> {
  label: string;
  options: readonly FilterChipOption<T>[];
  value: T;
  onChange: (value: T) => void;
  'data-testid'?: string;
}

export const FilterChip = ({
  pressed,
  label,
  count,
  onClick,
  'data-testid': testId,
}: {
  pressed: boolean;
  label: ReactNode;
  count?: number | undefined;
  onClick: () => void;
  'data-testid'?: string | undefined;
}) => (
  <PanelFilterChip type="button" aria-pressed={pressed} onClick={onClick} data-testid={testId}>
    {label}
    {count === undefined ? null : <PanelFilterCount>{count}</PanelFilterCount>}
  </PanelFilterChip>
);

export const FilterChips = <T extends string>({
  label,
  options,
  value,
  onChange,
  'data-testid': testId,
}: FilterChipsProps<T>) => (
  <Stack direction="row" useFlexGap role="group" aria-label={label} data-testid={testId} sx={{ flexWrap: 'wrap', gap: '6px' }}>
    {options.map((option) => (
      <FilterChip
        key={option.value}
        pressed={option.value === value}
        label={option.label}
        count={option.count}
        onClick={() => onChange(option.value)}
        data-testid={option['data-testid']}
      />
    ))}
  </Stack>
);
