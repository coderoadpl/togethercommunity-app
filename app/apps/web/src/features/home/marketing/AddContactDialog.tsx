import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { marketingContactUpsertSchema } from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { useTranslations } from '../../../i18n/index.js';
import { usePanelContext } from '../panel-context.js';
import { DirectoryError, DirectoryField, DirectoryListSelect, directoryTokens } from './DirectoryFields.js';

export const AddContactDialog = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslations();
  const { tenant } = usePanelContext();
  const cache = useQueryClient();
  const contact = useMutation(actions.directory.upsertMarketingContact);
  const membership = useMutation(actions.directory.addMarketingListContacts);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [listId, setListId] = useState('');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [unchangedNotice, setUnchangedNotice] = useState(false);
  const [archivedNotice, setArchivedNotice] = useState(false);
  const [validationError, setValidationError] = useState(false);
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (archivedNotice) return;
    const parsed = marketingContactUpsertSchema.safeParse({ email, displayName: name || null, tags: directoryTokens(tags) });
    if (!parsed.success) { setValidationError(true); return; }
    setValidationError(false);
    setUnchangedNotice(false);
    setPending(true);
    try {
      let id = savedId;
      if (id === null) {
        const created = await contact.mutateAsync(parsed.data);
        id = created.contact.id;
        setSavedId(id);
        await cache.invalidateQueries(actions.directory.invalidates(tenant.id));
        if (created.contact.archivedAt !== null) {
          setArchivedNotice(true);
          return;
        }
        if (created.outcome === 'unchanged' && !listId) {
          setUnchangedNotice(true);
          return;
        }
      }
      if (listId) {
        await membership.mutateAsync({ listId, contactIds: [id] });
        await cache.invalidateQueries(actions.directory.invalidates(tenant.id));
      }
      onClose();
    } catch {
      return;
    } finally {
      setPending(false);
    }
  };
  return <Dialog open fullWidth maxWidth="sm" onClose={() => { if (!pending) onClose(); }}>
    <DialogTitle>{t.directory.addContact}</DialogTitle>
    <DialogContent><Stack component="form" id="add-contact-form" spacing="1.25rem" sx={{ pt: '0.5rem' }} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <DirectoryField label={t.directory.email} value={email} onChange={setEmail} type="email" required disabled={pending || savedId !== null} />
      <DirectoryField label={t.directory.name} value={name} onChange={setName} disabled={pending || savedId !== null} />
      <DirectoryField label={t.directory.tags} value={tags} onChange={setTags} disabled={pending || savedId !== null} />
      <DirectoryListSelect value={listId} onChange={setListId} disabled={pending || archivedNotice || unchangedNotice} staticOnly emptyLabel={t.directory.noList} />
      <Typography variant="body2" color="text.secondary">{t.directory.addContactConsentHint}</Typography>
      {validationError ? <Alert severity="error">{t.directory.contactInvalid}</Alert> : null}
      {unchangedNotice ? <Alert severity="info">{t.directory.contactUnchanged}</Alert> : null}
      {archivedNotice ? <Alert severity="info">{t.directory.contactArchived}</Alert> : null}
      {savedId !== null && membership.isError ? <Alert severity="warning">{t.directory.contactSavedListFailed}</Alert> : null}
      <DirectoryError error={contact.error ?? membership.error} />
    </Stack></DialogContent>
    <DialogActions><Button disabled={pending} onClick={onClose}>{unchangedNotice || archivedNotice ? t.common.close : t.common.cancel}</Button>{unchangedNotice || archivedNotice ? null : <Button form="add-contact-form" type="submit" variant="contained" disabled={pending}>{t.common.save}</Button>}</DialogActions>
  </Dialog>;
};
