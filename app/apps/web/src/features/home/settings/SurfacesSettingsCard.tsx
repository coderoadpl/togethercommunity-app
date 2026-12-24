import { useState } from 'react';
import { Alert, AlertTitle, Box, Button, Link as MuiLink, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { FurgonetkaSettingsView } from '#core/domain/furgonetka.js';
import { surfaceKeySchema, surfaceRoleSchema, type SurfaceRole } from '#core/domain/surface-domain.js';

import { actions } from '../../../api.js';
import { SectionCard, StatusView, type PageState } from '../../../components/layout/index.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { useUnreachableStudioOrigin } from '../../../host-surfaces.js';
import { localizePanelError, useTranslations, type Messages } from '../../../i18n/index.js';
import { localizeSurfaceError } from '../../../i18n/errors.js';
import { currentHostName, navigateFresh } from '../../../lib/navigation.js';
import { Eyebrow } from '../../../theme.js';
import { domainStatusLabel } from './domain-status.js';
import {
  changedRoles,
  draftOf,
  needsFurgonetka,
  originOf,
  resolvedOrigins,
  roleOptions,
  savePlan,
  studioDestination,
  surfaceCatalog,
  surfaceConsequences,
  type SurfaceCatalog,
  type SurfaceConsequence,
  type SurfaceDraft,
  type SurfaceOrigins,
} from './surface-plan.js';

const INHERIT = '';

const RoleSelect = ({ role, draft, catalog, disabled, onChange }: {
  role: SurfaceRole;
  draft: SurfaceDraft;
  catalog: SurfaceCatalog;
  disabled: boolean;
  onChange: (domain: string | null) => void;
}) => {
  const t = useTranslations();
  const s = t.surfaceSettings;
  const options = roleOptions(role, draft, catalog);
  const value = draft[role] ?? INHERIT;
  const inheritLabel = role === 'main'
    ? s.workspaceAddress({ origin: catalog.platformOrigin })
    : s.inherit({ origin: draft.main === null ? catalog.platformOrigin : originOf(catalog, draft.main) });
  const note = (option: (typeof options)[number]): string | null => {
    if (!option.verified) return s.unavailable({ status: domainStatusLabel(t, option.status) });
    return option.conflict === null ? null : s.conflict({ surface: s.roles[option.conflict] });
  };
  return (
    <TextField
      select
      size="small"
      fullWidth
      label={s.selectLabel({ role: s.roles[role] })}
      value={options.some((option) => option.domain === value) ? value : INHERIT}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value === INHERIT ? null : event.target.value)}
      slotProps={{
        htmlInput: { 'data-testid': `surface-select-${role}` },
        select: { displayEmpty: true },
        inputLabel: { shrink: true },
      }}
    >
      <MenuItem value={INHERIT}>{inheritLabel}</MenuItem>
      {options.map((option) => {
        const reason = note(option);
        return (
          <MenuItem key={option.domain} value={option.domain} disabled={reason !== null}>
            <Stack>
              <Typography variant="body2">{option.domain}</Typography>
              {reason === null ? null : <Typography variant="caption">{reason}</Typography>}
            </Stack>
          </MenuItem>
        );
      })}
    </TextField>
  );
};

const ReadOnlyRole = ({ role, draft, catalog }: { role: SurfaceRole; draft: SurfaceDraft; catalog: SurfaceCatalog }) => {
  const s = useTranslations().surfaceSettings;
  const domain = draft[role];
  const inherited = role === 'main'
    ? s.workspaceAddress({ origin: catalog.platformOrigin })
    : s.inherit({ origin: draft.main === null ? catalog.platformOrigin : originOf(catalog, draft.main) });
  return <Typography variant="body2" data-testid={`surface-value-${role}`}>{domain ?? inherited}</Typography>;
};

const Preview = ({ before, after, changed }: { before: SurfaceOrigins; after: SurfaceOrigins; changed: boolean }) => {
  const s = useTranslations().surfaceSettings;
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="surface-preview">
      <Eyebrow>{s.previewHeading}</Eyebrow>
      {surfaceKeySchema.options.map((surface) => {
        const moved = before[surface] !== after[surface];
        return (
          <Box
            key={surface}
            sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '9rem 1fr' }, columnGap: '1rem', rowGap: '0.15rem' }}
            data-testid={`surface-preview-${surface}`}
          >
            <Typography variant="subtitle2">{s.roles[surface]}</Typography>
            <Stack useFlexGap sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                {changed ? `${s.today}: ${before[surface]}` : before[surface]}
              </Typography>
              {changed ? (
                <Typography
                  variant={moved ? 'subtitle2' : 'body2'}
                  color={moved ? 'primary' : 'text.secondary'}
                  sx={{ overflowWrap: 'anywhere' }}
                >
                  {`${s.afterSave}: ${after[surface]}`}
                </Typography>
              ) : null}
            </Stack>
          </Box>
        );
      })}
    </Stack>
  );
};

const ConsequenceItem = ({ consequence, t }: { consequence: SurfaceConsequence; t: Messages }) => {
  const s = t.surfaceSettings;
  switch (consequence.kind) {
    case 'studio-moves':
      return (
        <>
          {`${s.studioMoves} `}
          <MuiLink href={`${consequence.origin}/panel`} data-testid="surface-studio-destination">{consequence.origin}</MuiLink>
          {`. ${s.studioMovesAfter}`}
        </>
      );
    case 'sign-in-again':
      return s.signInAgain({
        surfaces: consequence.moves.map((move) => `${s.roles[move.surface]} (${move.origin})`).join(', '),
      });
    case 'passkeys':
      return s.passkeys;
    case 'google':
      return s.google;
    case 'furgonetka-redirect':
      return (
        <>
          {`${s.furgonetkaRedirect} `}
          <Box component="code" sx={{ overflowWrap: 'anywhere' }}>{consequence.redirectUri}</Box>
        </>
      );
    case 'furgonetka-map':
      return s.furgonetkaMap({ origin: consequence.origin });
  }
};

export type SurfacesSettingsViewProps = {
  saved: SurfaceDraft;
  draft: SurfaceDraft;
  catalog: SurfaceCatalog;
  currentHostName: string;
  furgonetka: FurgonetkaSettingsView | undefined;
  canEdit: boolean;
  saving: boolean;
  error: string | null;
  onChange: (draft: SurfaceDraft) => void;
  onSave: () => void;
  onDiscard: () => void;
};

export const SurfacesSettingsView = ({
  saved,
  draft,
  catalog,
  currentHostName,
  furgonetka,
  canEdit,
  saving,
  error,
  onChange,
  onSave,
  onDiscard,
}: SurfacesSettingsViewProps) => {
  const t = useTranslations();
  const s = t.surfaceSettings;
  const changed = canEdit && changedRoles(saved, draft).length > 0;
  const shown = changed ? draft : saved;
  const plan = changed ? savePlan(saved, draft, catalog, currentHostName) : null;
  const stranded = plan?.kind === 'strands-host' ? plan : null;
  const studioElsewhere = studioDestination(saved, catalog, currentHostName);
  const consequences = changed && stranded === null
    ? surfaceConsequences({ saved, draft, catalog, currentHostName, furgonetka })
    : [];
  return (
    <SectionCard
      title={s.heading}
      description={s.intro}
      data-testid="surface-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && stranded === null && !saving) onSave();
      }}
      actions={canEdit ? (
        <Stack direction="row" useFlexGap sx={{ gap: '0.5rem', flexWrap: 'wrap' }}>
          <Button type="submit" variant="contained" disabled={!changed || stranded !== null || saving} data-testid="surface-save">
            {saving ? s.saving : s.save}
          </Button>
          {changed ? (
            <Button type="button" disabled={saving} onClick={onDiscard} data-testid="surface-discard">{s.discard}</Button>
          ) : null}
        </Stack>
      ) : undefined}
    >
      <Stack useFlexGap spacing="1.25rem" sx={{ mt: '1rem' }}>
        {canEdit ? null : <Alert severity="info" data-testid="surface-read-only">{s.readOnly}</Alert>}
        {catalog.domains.some((domain) => domain.verified)
          ? null
          : <Alert severity="info" data-testid="surface-no-verified-domain">{s.noVerifiedDomain}</Alert>}
        <Stack useFlexGap spacing="1rem">
          {surfaceRoleSchema.options.map((role) => (
            <Box
              key={role}
              sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '14rem 1fr' }, gap: '0.5rem 1rem', alignItems: 'center' }}
              data-testid={`surface-row-${role}`}
            >
              <Stack>
                <Typography variant="subtitle2">{s.roles[role]}</Typography>
                <Typography variant="caption" color="text.secondary">{s.roleHints[role]}</Typography>
              </Stack>
              {canEdit ? (
                <RoleSelect
                  role={role}
                  draft={shown}
                  catalog={catalog}
                  disabled={saving}
                  onChange={(domain) => onChange({ ...draft, [role]: domain })}
                />
              ) : <ReadOnlyRole role={role} draft={saved} catalog={catalog} />}
            </Box>
          ))}
        </Stack>
        <Preview before={resolvedOrigins(saved, catalog)} after={resolvedOrigins(shown, catalog)} changed={changed} />
        {consequences.length > 0 ? (
          <Alert severity="warning" data-testid="surface-consequences">
            <AlertTitle>{s.whatWillHappen}</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: '1.25rem' }}>
              {consequences.map((consequence) => (
                <li key={consequence.kind} data-testid={`surface-consequence-${consequence.kind}`}>
                  <ConsequenceItem consequence={consequence} t={t} />
                </li>
              ))}
            </Box>
          </Alert>
        ) : null}
        {stranded === null ? null : (
          <Alert severity="warning" data-testid="surface-strands-host">
            <AlertTitle>{s.strandsHost({ host: currentHostName })}</AlertTitle>
            {`${s.strandsHostReason} `}
            {stranded.alternative === null ? null : (
              <>
                {`${s.strandsHostElsewhere} `}
                <MuiLink href={`${stranded.alternative}/panel/settings#surfaces`} data-testid="surface-strands-host-alternative">
                  {stranded.alternative}
                </MuiLink>
                {'. '}
              </>
            )}
            {s.strandsHostOneAtATime}
          </Alert>
        )}
        {studioElsewhere === null ? null : (
          <Alert severity="info" data-testid="surface-studio-elsewhere">
            {`${s.studioNowAt} `}
            <MuiLink href={`${studioElsewhere}/panel/settings#surfaces`} data-testid="surface-studio-elsewhere-link">{studioElsewhere}</MuiLink>
            {'.'}
          </Alert>
        )}
        {error === null ? null : <Alert severity="error" role="alert" data-testid="surface-error">{error}</Alert>}
      </Stack>
    </SectionCard>
  );
};

export const SurfacesSettingsStatus = ({ state }: { state: PageState }) => {
  const s = useTranslations().surfaceSettings;
  return (
    <SectionCard title={s.heading} description={s.intro} data-testid="surface-settings">
      <StatusView surface={false} state={state} data-testid={`surface-settings-${state.kind}`} />
    </SectionCard>
  );
};

export const SurfacesSettingsCard = ({ canEdit }: { canEdit: boolean }) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const unreachableStudioOrigin = useUnreachableStudioOrigin();
  const surfaces = useQuery(actions.surfaceAssignments);
  const routing = useQuery(actions.tenantRouting);
  const [draft, setDraft] = useState<SurfaceDraft | null>(null);
  const saved = surfaces.data === undefined ? null : draftOf(surfaces.data.surfaces);
  const catalog = routing.data === undefined ? null : surfaceCatalog(routing.data.routing, unreachableStudioOrigin);
  const current = draft ?? saved;
  const furgonetka = useQuery({
    ...actions.furgonetka.settings,
    retry: false,
    enabled: canEdit && saved !== null && catalog !== null && current !== null && needsFurgonetka(saved, current, catalog),
  });
  const apply = useMutation({
    ...actions.applySurfaceAssignments,
    onSettled: () => queryClient.invalidateQueries(actions.surfaceAssignmentsInvalidates()),
  });
  useToastOutcome(apply.isSuccess, t.common.saved, null);

  const failure = surfaces.error ?? routing.error;
  if (failure !== null) {
    return (
      <SurfacesSettingsStatus
        state={{
          kind: 'error',
          message: localizePanelError(failure, t),
          retry: { label: t.common.retry, onRetry: () => void Promise.all([surfaces.refetch(), routing.refetch()]) },
        }}
      />
    );
  }

  if (saved === null || catalog === null || current === null) {
    return <SurfacesSettingsStatus state={{ kind: 'loading', label: t.common.loading }} />;
  }

  const hostName = currentHostName();
  const save = () => {
    const plan = savePlan(saved, current, catalog, hostName);
    if (plan.kind !== 'ready') return;
    const [first, ...rest] = plan.steps;
    if (first === undefined) return;
    const destination = studioDestination(current, catalog, hostName);
    apply.mutate([first, ...rest], {
      onSuccess: () => {
        if (destination !== null) {
          navigateFresh(`${destination}/panel/settings#surfaces`, { replace: true });
          return;
        }
        setDraft(null);
        void queryClient.invalidateQueries(actions.publicSurfacesInvalidates());
      },
    });
  };

  return (
    <SurfacesSettingsView
      saved={saved}
      draft={current}
      catalog={catalog}
      currentHostName={hostName}
      furgonetka={furgonetka.data}
      canEdit={canEdit}
      saving={apply.isPending}
      error={apply.error === null ? null : localizeSurfaceError(apply.error, t)}
      onChange={(next) => {
        apply.reset();
        setDraft(next);
      }}
      onSave={save}
      onDiscard={() => {
        apply.reset();
        setDraft(null);
      }}
    />
  );
};
