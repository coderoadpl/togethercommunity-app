import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  OutlinedInput,
  Radio,
  RadioGroup,
  Typography,
} from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import {
  MAX_MEMBER_EMAIL_REASSIGNMENT_REASON_LENGTH,
  MEMBER_EMAIL_REASSIGNMENT_REFUSALS,
  type MemberEmailReassignmentMode,
  type MemberEmailReassignmentRefusal,
  type MemberWithProductIds,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.js';
import { errorCodeOf, localizePanelError, reasonOf, useTranslations, type Messages } from '../../../i18n/index.js';

const MODE_LABEL_ID = 'member-reassign-mode';
const EMAIL_INPUT_ID = 'member-reassign-email';
const REASON_INPUT_ID = 'member-reassign-reason';
const REASON_ERROR_ID = 'member-reassign-reason-error';
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PENDING_ADDRESS = '…';

const isMode = (value: string): value is MemberEmailReassignmentMode => value === 'change' || value === 'transfer';

const refusalOf = (error: unknown): MemberEmailReassignmentRefusal | null => {
  const reason = reasonOf(error);
  return MEMBER_EMAIL_REASSIGNMENT_REFUSALS.find((refusal) => refusal === reason) ?? null;
};

const failureMessage = (error: unknown, t: Messages): string => {
  if (errorCodeOf(error) === 'member_email_exists') return t.members.reassignEmailTaken;
  const refusal = refusalOf(error);
  return refusal === null ? localizePanelError(error, t) : t.members.reassignRefusal[refusal];
};

interface MemberEmailReassignmentDialogProps {
  member: MemberWithProductIds;
  open: boolean;
  onClose(): void;
  onDone(message: string): void;
}

export const MemberEmailReassignmentDialog = ({ member, open, onClose, onDone }: MemberEmailReassignmentDialogProps) => {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<MemberEmailReassignmentMode>('change');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const target = email.trim().toLowerCase();
  const reasonHasAddress = reason.includes('@');

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries(actions.membersInvalidates()),
      queryClient.invalidateQueries(actions.memberGrantsInvalidates(member.id)),
    ]);
  };
  const reset = () => {
    setMode('change');
    setEmail('');
    setReason('');
  };
  const change = useMutation({
    ...actions.changeMemberEmail,
    onSuccess: async () => {
      onDone(t.members.reassignChanged({ email: target }));
      reset();
      await refresh();
    },
  });
  const transfer = useMutation({
    ...actions.transferMemberAccess,
    onSuccess: async () => {
      onDone(t.members.reassignTransferred({ email: target }));
      reset();
      await refresh();
    },
  });
  const active = mode === 'change' ? change : transfer;
  const pending = change.isPending || transfer.isPending;

  const switchMode = (next: MemberEmailReassignmentMode) => {
    change.reset();
    transfer.reset();
    setMode(next);
  };
  const close = () => {
    change.reset();
    transfer.reset();
    reset();
    onClose();
  };
  const submit = () => {
    const input = { memberId: member.id, email: target, ...(reason.trim() === '' ? {} : { reason }) };
    if (mode === 'change') change.mutate(input);
    else transfer.mutate(input);
  };

  return (
    <ConfirmDialog
      open={open}
      data-testid="member-reassign-dialog"
      confirmTestId="member-reassign-confirm"
      title={t.members.reassignAction}
      confirmLabel={mode === 'change' ? t.members.reassignConfirmChange : t.members.reassignConfirmTransfer}
      cancelLabel={t.common.cancel}
      pending={pending}
      confirmDisabled={!EMAIL_SHAPE.test(target) || target === member.email || reasonHasAddress}
      onClose={close}
      onConfirm={submit}
      body={(
        <>
          <FormControl>
            <FormLabel id={MODE_LABEL_ID}>{t.members.reassignModeLabel}</FormLabel>
            <RadioGroup
              aria-labelledby={MODE_LABEL_ID}
              value={mode}
              onChange={(event) => {
                if (isMode(event.target.value)) switchMode(event.target.value);
              }}
            >
              <FormControlLabel value="change" control={<Radio />} label={t.members.reassignModeChange} />
              <FormControlLabel value="transfer" control={<Radio />} label={t.members.reassignModeTransfer} />
            </RadioGroup>
          </FormControl>
          <FormControl size="small">
            <FormLabel htmlFor={EMAIL_INPUT_ID}>{t.members.reassignEmailLabel}</FormLabel>
            <OutlinedInput
              id={EMAIL_INPUT_ID}
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </FormControl>
          <FormControl size="small" error={reasonHasAddress}>
            <FormLabel htmlFor={REASON_INPUT_ID}>{t.members.reassignReasonLabel}</FormLabel>
            <OutlinedInput
              id={REASON_INPUT_ID}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              inputProps={{
                maxLength: MAX_MEMBER_EMAIL_REASSIGNMENT_REASON_LENGTH,
                ...(reasonHasAddress ? { 'aria-describedby': REASON_ERROR_ID } : {}),
              }}
            />
            {reasonHasAddress ? <FormHelperText id={REASON_ERROR_ID}>{t.members.reassignReasonAddress}</FormHelperText> : null}
          </FormControl>
          <Box component="section">
            <Typography variant="subtitle2" component="h3">{t.members.reassignConsequencesHeading}</Typography>
            <Box component="ul" sx={{ m: 0, pl: '1.25rem' }}>
              {(mode === 'change'
                ? [
                    t.members.reassignChangeMoves({ from: member.email, to: target === '' ? PENDING_ADDRESS : target }),
                    t.members.reassignChangeLocksOut,
                    t.members.reassignChangeKeepsAccount,
                  ]
                : [
                    t.members.reassignTransferMoves({ from: member.email, to: target === '' ? PENDING_ADDRESS : target }),
                    t.members.reassignTransferKeepsMember,
                    t.members.reassignTransferSubscriptions,
                  ]
              ).concat(t.members.reassignNotices, t.members.reassignAuditNote).map((line) => (
                <Typography key={line} component="li" variant="body2">{line}</Typography>
              ))}
            </Box>
          </Box>
          {active.isError ? (
            <Alert
              severity="error"
              action={mode === 'change' && errorCodeOf(active.error) === 'member_email_exists' ? (
                <Button color="inherit" size="small" sx={{ minWidth: 'max-content' }} onClick={() => switchMode('transfer')}>{t.members.reassignOfferTransfer}</Button>
              ) : undefined}
            >
              {failureMessage(active.error, t)}
            </Alert>
          ) : null}
        </>
      )}
    />
  );
};
