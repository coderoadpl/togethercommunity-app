import { createElement, useCallback, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useTranslations } from '../../i18n/index.js';
import { useBlocker } from '@tanstack/react-router';

export const useEditorNavigation = ({ dirty, pending, save, discard }: {
  dirty: boolean;
  pending: boolean;
  save: () => Promise<boolean>;
  discard: () => void;
}) => {
  const t = useTranslations();
  const allowRef = useRef(false);
  const [destination, setDestination] = useState<(() => void) | null>(null);
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !allowRef.current,
    enableBeforeUnload: () => dirty && !allowRef.current,
    withResolver: true,
  });
  const close = () => { setDestination(null); blocker.reset?.(); };
  const proceed = () => {
    const next = destination;
    setDestination(null);
    if (blocker.status === 'blocked') blocker.proceed();
    next?.();
  };
  const request = (next: () => void) => {
    if (dirty) setDestination(() => next);
    else next();
  };
  const dialog = createElement(Dialog, { open: blocker.status === 'blocked' || destination !== null, onClose: pending ? undefined : close },
    createElement(DialogTitle, null, t.common.unsavedChanges),
    createElement(DialogContent, null, createElement(DialogContentText, null, t.common.unsavedChangesConfirm)),
    createElement(DialogActions, null,
      createElement(Button, { disabled: pending, onClick: close }, t.studioEditor.stay),
      createElement(Button, { disabled: pending, onClick: () => { discard(); proceed(); } }, t.studioEditor.discard),
      createElement(Button, { disabled: pending, variant: 'contained', onClick: () => { void save().then((saved) => { if (saved) proceed(); }); } }, t.studioEditor.saveAndLeave),
    ),
  );
  return { dialog, request, allow: () => { allowRef.current = true; } };
};

export const useUnsavedChanges = (dirty: boolean, message: string) => {
  const allowRef = useRef(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useBlocker({
    shouldBlockFn: () => {
      if (allowRef.current || !dirtyRef.current) return false;
      return !window.confirm(message);
    },
    enableBeforeUnload: () => dirtyRef.current && !allowRef.current,
  });

  return useCallback(() => {
    allowRef.current = true;
  }, []);
};
