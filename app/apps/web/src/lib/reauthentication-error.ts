export const activationErrorReason = (error: unknown) => {
  if (typeof error !== 'object' || error === null || !('appError' in error)) return null;
  const { appError } = error;
  if (typeof appError !== 'object' || appError === null || !('details' in appError)) return null;
  const { details } = appError;
  return typeof details === 'object' && details !== null && 'reason' in details && typeof details.reason === 'string'
    ? details.reason : null;
};

export const requiresRecentAuthentication = (error: unknown) => {
  const reason = activationErrorReason(error);
  return reason === 'reauthentication_required' || reason === 'attestation_session_reused';
};
