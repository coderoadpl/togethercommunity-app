import { useId, useState } from 'react';
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormLabel, OutlinedInput,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { TenantTeamMember } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ResponsiveTable } from '../../../components/layout/index.js';
import { PanelListSection } from '../../../components/layout/PanelListSection.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { useToastOutcome } from '../../../components/ui/Toast.js';
import { localizePanelError, useTranslations, type Messages } from '../../../i18n/index.js';
import { ListRowSecondary, ListRowTitle, MembersTableFrame, StatusPill, VisuallyHidden } from '../../../theme.js';
import { usePanelContext } from '../panel-context.js';
import { RowActionsMenu } from '../RowActionsMenu.js';
import { StudioUserPlusIcon } from '../studio-nav-icons.js';

const roleLabel = (t: Messages, member: TenantTeamMember): string =>
  member.role === 'owner' ? t.tenantTeam.owner : t.tenantTeam.administrator;

const AccessPill = ({ member }: { member: TenantTeamMember }) => {
  const t = useTranslations();
  return member.status === 'invited'
    ? <StatusPill tone="warning">{t.tenantTeam.invitationSent}</StatusPill>
    : <StatusPill tone="positive">{t.tenantTeam.active}</StatusPill>;
};

const InviteDialog = ({ pending, onInvite, onClose }: { pending: boolean; onInvite: (email: string) => void; onClose: () => void }) => {
  const t = useTranslations();
  const titleId = useId();
  const [email, setEmail] = useState('');

  return (
    <Dialog open fullWidth maxWidth="sm" aria-labelledby={titleId} onClose={pending ? undefined : onClose}>
      <Box component="form" onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onInvite(email);
      }}>
        <DialogTitle id={titleId}>{t.tenantTeam.addAdministrator}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: '1rem' }}>{t.tenantTeam.helper}</Typography>
          <FormControl fullWidth>
            <FormLabel htmlFor="team-admin-email">{t.auth.emailLabel}</FormLabel>
            <OutlinedInput id="team-admin-email" type="email" required autoFocus value={email} disabled={pending} onChange={(event) => setEmail(event.target.value)} />
          </FormControl>
        </DialogContent>
        <DialogActions>
          <Button disabled={pending} onClick={onClose}>{t.common.cancel}</Button>
          <Button type="submit" variant="contained" disabled={pending || email.trim().length === 0}>{t.common.add}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
};

export const TeamSettingsPanel = () => {
  const t = useTranslations();
  const { email: currentEmail } = usePanelContext();
  const queryClient = useQueryClient();
  const team = useQuery(actions.tenantTeam);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<TenantTeamMember | null>(null);
  const add = useMutation({
    ...actions.addTenantAdmin,
    onSuccess: async () => {
      setInviting(false);
      await queryClient.invalidateQueries(actions.tenantTeamInvalidates());
    },
  });
  const remove = useMutation({
    ...actions.removeTenantAdmin,
    onSuccess: async () => {
      setRemoving(null);
      await queryClient.invalidateQueries(actions.tenantTeamInvalidates());
    },
  });
  useToastOutcome(add.isSuccess, t.tenantTeam.invitationSuccess, add.error === null ? null : localizePanelError(add.error, t));
  useToastOutcome(remove.isSuccess, t.common.saved, remove.error === null ? null : localizePanelError(remove.error, t));
  const members = team.data?.members ?? [];

  return (
    <>
      <PanelListSection
        data-testid="team-settings"
        status={team.isError
          ? { kind: 'error', message: localizePanelError(team.error, t), retry: { label: t.common.retry, onRetry: () => void team.refetch() } }
          : team.isPending ? { kind: 'loading', label: t.common.loading } : undefined}
        toolbar={{
          filters: team.isSuccess ? <Typography variant="body2" color="text.secondary">{t.tenantTeam.count({ count: members.length })}</Typography> : undefined,
          actions: <Button variant="contained" startIcon={<StudioUserPlusIcon />} onClick={() => setInviting(true)}>{t.tenantTeam.invite}</Button>,
        }}
        isEmpty={false}
        empty={null}
      >
        <MembersTableFrame>
          <ResponsiveTable>
            <TableContainer>
              <Table size="small" aria-label={t.tenantTeam.heading}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t.tenantTeam.person}</TableCell>
                    <TableCell className="MembersTable-wide">{t.tenantTeam.role}</TableCell>
                    <TableCell className="MembersTable-status">{t.tenantTeam.access}</TableCell>
                    <TableCell align="right" className="MembersTable-actions"><VisuallyHidden>{t.tenantTeam.actions}</VisuallyHidden></TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {members.map((member) => {
                    const isCurrentUser = member.email.toLowerCase() === currentEmail.toLowerCase();
                    const removable = member.role === 'admin' && !isCurrentUser;
                    return (
                      <TableRow key={member.userId}>
                        <TableCell>
                          <ListRowTitle component="span" sx={{ display: 'block' }}>{member.name ?? member.email}</ListRowTitle>
                          {member.name === null ? null : <ListRowSecondary component="span" sx={{ display: 'block' }}>{member.email}</ListRowSecondary>}
                          {isCurrentUser ? <ListRowSecondary component="span" sx={{ display: 'block' }}>{t.tenantTeam.you}</ListRowSecondary> : null}
                          <ListRowSecondary component="span" className="MembersTable-narrow">{roleLabel(t, member)}</ListRowSecondary>
                        </TableCell>
                        <TableCell className="MembersTable-wide">{roleLabel(t, member)}</TableCell>
                        <TableCell><AccessPill member={member} /></TableCell>
                        <TableCell align="right">
                          <RowActionsMenu
                            label={t.tenantTeam.rowActions({ email: member.email })}
                            actions={[removable && {
                              label: member.status === 'invited' ? t.tenantTeam.revokeInvitation : t.common.remove,
                              destructive: true,
                              disabled: remove.isPending,
                              onSelect: () => setRemoving(member),
                            }]}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          </ResponsiveTable>
        </MembersTableFrame>
      </PanelListSection>
      {inviting ? <InviteDialog pending={add.isPending} onInvite={(email) => add.mutate({ email })} onClose={() => { add.reset(); setInviting(false); }} /> : null}
      {removing ? (
        <ConfirmDialog open title={removing.status === 'invited' ? t.tenantTeam.revokeInvitation : t.tenantTeam.removeConfirm} body={<Typography>{removing.email}</Typography>}
          confirmLabel={removing.status === 'invited' ? t.tenantTeam.revokeInvitation : t.common.remove} cancelLabel={t.common.cancel} pending={remove.isPending}
          onClose={() => setRemoving(null)} onConfirm={() => remove.mutate({ userId: removing.userId })} />
      ) : null}
    </>
  );
};
