import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  Link as MuiLink,
  Stack,
  SvgIcon,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';

import { OAUTH2_CONSENT_PATH } from '#core/contract/oauth2.js';
import { MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS, type SignInMethod } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { StatusView } from '../../components/layout/StatusView.js';
import { BuildStamp } from '../../components/ui/BuildStamp.js';
import {
  EmailVerificationResult,
  emailVerificationOutcome,
  isFailedEmailVerification,
} from '../../components/ui/EmailVerificationStatus.js';
import {
  errorCodeOf,
  formatRetryDelay,
  localizeError,
  providerCodeOf,
  retryAfterSecondsOf,
  useLanguage,
  useTranslations,
} from '../../i18n/index.js';
import { rememberedLoginIdentifier, rememberLoginIdentifier } from '../../lib/login-identifier.js';
import { loginCallbackUrl, loginPathWithReturnTo, safeReturnTo, PLATFORM_SIGN_IN_CLIENTS_PATH, START_PATH } from '../../lib/auth-return.js';
import { isConfiguredBaseDomainHost, usesPlatformAuthSurface } from '../../lib/tenant.js';
import { DemoValue, FinePrint, VisuallyHidden } from '../../theme.js';
import {
  AuthAccentLink,
  AuthNotice,
  AuthDivider,
  AuthHelp,
  AuthIdentityAvatar,
  AuthIdentityChip,
  AuthIdentityEmail,
  AuthInput,
  AuthLead,
  AuthMethodBody,
  AuthMethodButton,
  AuthMethodCard,
  AuthMethodChevron,
  AuthMethodHead,
  AuthMethodIcon,
  AuthMethodList,
  AuthMethodPanel,
  AuthMethodTitle,
  AuthPasskeyLink,
  AuthTitle,
} from './auth-chrome.js';
import { isEmailAddress } from './auth-fields.js';
import { useRedirectSignedInWithTenant } from './auth-redirect.js';
import { PasskeyOutlineIcon } from './auth-icons.js';
import { AuthShell } from './AuthShell.js';

const IDENTITY_ID = 'login-identity';
const EMAIL_ERROR_ID = 'login-email-error';
const EMAIL_HELPER_ID = 'login-email-helper';
const PASSWORD_ERROR_ID = 'login-password-error';
const TWO_FACTOR_ERROR_ID = 'two-factor-error';
const INVALID_TWO_FACTOR_CODES: readonly string[] = ['INVALID_CODE', 'INVALID_BACKUP_CODE'];
const PASSKEY_CANCELLED_CODES: readonly string[] = [
  'AUTH_CANCELLED',
  'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
  'ERROR_CEREMONY_ABORTED',
];
const RESEND_COOLDOWN_SECONDS = 30;
const SECURITY_TAB_PATH = '/account?tab=security';
const MAGIC_LINK_VALID_MINUTES = Math.round(MAGIC_LINK_TOKEN_EXPIRES_IN_SECONDS / 60);

type TwoFactorMode = 'app' | 'backup';

const MailIcon = () => (
  <SvgIcon aria-hidden>
    <path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm0 2v.4l8 5 8-5V7H4Zm16 10V9.7l-8 5-8-5V17h16Z" />
  </SvgIcon>
);

const LockIcon = () => (
  <SvgIcon aria-hidden>
    <path d="M12 2a5 5 0 0 1 5 5v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1V7a5 5 0 0 1 5-5Zm3 8V7a3 3 0 1 0-6 0v3h6Z" />
  </SvgIcon>
);

const PasskeyIcon = () => (
  <SvgIcon aria-hidden>
    <path d="M10 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c.7 0 1.37.07 2 .2A5.5 5.5 0 0 0 11.2 21H3a1 1 0 0 1-1-1v-1c0-3.31 3.58-6 8-6Zm7.5 1a3.5 3.5 0 0 1 1.5 6.66V22l-1.5 1-1.5-1v-2.34A3.5 3.5 0 0 1 17.5 14Zm0 2a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z" />
  </SvgIcon>
);

const ChevronIcon = () => (
  <SvgIcon aria-hidden fontSize="small">
    <path d="M9.29 6.71a1 1 0 0 0 0 1.41L13.17 12l-3.88 3.88a1 1 0 1 0 1.42 1.41l4.58-4.58a1 1 0 0 0 0-1.42L10.71 6.71a1 1 0 0 0-1.42 0Z" />
  </SvgIcon>
);

const isInvalidTwoFactorCode = (error: unknown): boolean => {
  const providerCode = providerCodeOf(error);
  return providerCode !== null && INVALID_TWO_FACTOR_CODES.includes(providerCode);
};

// Hidden tabs throttle timers, so the remaining time is read from the clock, never counted down.
const useRetryCountdown = (error: unknown): number => {
  const [countdown, setCountdown] = useState<{ error: unknown; seconds: number }>({ error: null, seconds: 0 });
  if (countdown.error !== error) setCountdown({ error, seconds: retryAfterSecondsOf(error) ?? 0 });
  useEffect(() => {
    const initial = retryAfterSecondsOf(error) ?? 0;
    if (initial === 0) return undefined;
    const endsAt = Date.now() + initial * 1000;
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      const left = Math.max(0, endsAt - Date.now());
      const seconds = Math.ceil(left / 1000);
      setCountdown({ error, seconds });
      if (seconds > 0) timer = window.setTimeout(tick, left % 1000 || 1000);
    };
    timer = window.setTimeout(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [error]);
  return countdown.error === error ? countdown.seconds : retryAfterSecondsOf(error) ?? 0;
};

// Announcing every tick would flood assistive technology.
const RateLimitMessage = ({ error, remaining, lead = false }: { error: unknown; remaining: number; lead?: boolean }) => {
  const t = useTranslations();
  const initial = retryAfterSecondsOf(error);
  if (initial === null) return <>{lead ? t.auth.signInRateLimitedLeadWait : t.errors.messageRateLimited}</>;
  if (remaining === 0) return <>{t.auth.signInRateLimitedRetryNow}</>;
  const retryIn = lead ? t.auth.signInRateLimitedLeadRetryIn : t.auth.signInRateLimitedRetryIn;
  return (
    <>
      <span aria-hidden data-testid="rate-limit-countdown">{retryIn({ delay: formatRetryDelay(remaining) })}</span>
      <VisuallyHidden>{retryIn({ delay: formatRetryDelay(initial) })}</VisuallyHidden>
    </>
  );
};

const isPasskeyCancelled = (error: unknown): boolean => {
  const providerCode = providerCodeOf(error);
  return providerCode !== null && PASSKEY_CANCELLED_CODES.includes(providerCode);
};

const initialsOf = (email: string): string =>
  (email.match(/[a-z0-9]/giu)?.slice(0, 2).join('') ?? '?').toUpperCase();

const MethodCard = ({
  featured = false,
  icon,
  title,
  body,
  testId,
  disabled = false,
  onClick,
  panel,
}: {
  featured?: boolean;
  icon: ReactNode;
  title: string;
  body: string;
  testId: string;
  disabled?: boolean;
  onClick?: () => void;
  panel?: ReactNode;
}) => {
  const label = (
    <>
      <AuthMethodIcon>{icon}</AuthMethodIcon>
      <span>
        <AuthMethodTitle>{title}</AuthMethodTitle>
        <AuthMethodBody>{body}</AuthMethodBody>
      </span>
    </>
  );
  const action = onClick === undefined ? (
    <AuthMethodHead data-testid={testId}>{label}</AuthMethodHead>
  ) : (
    <AuthMethodButton
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
      <AuthMethodChevron>
        <ChevronIcon />
      </AuthMethodChevron>
    </AuthMethodButton>
  );
  return (
    <AuthMethodCard featured={featured}>
      {action}
      {panel === undefined ? null : <AuthMethodPanel>{panel}</AuthMethodPanel>}
    </AuthMethodCard>
  );
};

export const LoginPage = ({ hostname = window.location.hostname }: { hostname?: string } = {}) => {
  const t = useTranslations();
  const { explicitLanguage } = useLanguage();
  const search = useSearch({ strict: false });
  const rawReturnTo = typeof search.returnTo === 'string' ? search.returnTo : null;
  const postVerification = search.verification === 'verified';
  const returnTo = safeReturnTo(
    postVerification && rawReturnTo !== null && !rawReturnTo.includes('#') && window.location.hash !== ''
      ? `${rawReturnTo}${window.location.hash}`
      : rawReturnTo,
  );
  const postLoginTarget =
    returnTo ?? (postVerification && !isConfiguredBaseDomainHost(hostname) ? START_PATH : '/');
  const postLoginUrl = new URL(postLoginTarget, window.location.origin).toString();
  const verificationOutcome = emailVerificationOutcome({
    error: typeof search.error === 'string' ? search.error : null,
    verification: postVerification ? 'verified' : null,
  });
  const returnPath = returnTo === null ? null : new URL(returnTo, window.location.origin).pathname;
  const [twoFactorRequired, setTwoFactorRequired] = useState(
    () => new URLSearchParams(window.location.search).get('twoFactor') === 'required',
  );
  const requiresExplicitSignIn = returnPath === OAUTH2_CONSENT_PATH || returnPath === PLATFORM_SIGN_IN_CLIENTS_PATH;
  const verifiedExplicitSignIn = requiresExplicitSignIn && verificationOutcome === 'verified'
    && search.twoFactor !== 'required' && !twoFactorRequired;
  const me = useRedirectSignedInWithTenant(postLoginTarget, {
    enabled: verifiedExplicitSignIn || (!requiresExplicitSignIn && !isFailedEmailVerification(verificationOutcome)),
    includeTenantless: verifiedExplicitSignIn,
  });
  const magicLinkExpired = search.error === 'INVALID_TOKEN' && !postVerification;
  const [email, setEmail] = useState(rememberedLoginIdentifier);
  const [identifierInvalid, setIdentifierInvalid] = useState(false);
  const [method, setMethod] = useState<SignInMethod | null>(null);
  const [passwordKnownFor, setPasswordKnownFor] = useState<string | null>(null);
  const [resolveFailure, setResolveFailure] = useState<Error | null>(null);
  const [password, setPassword] = useState('');
  const [requestedMagicEmail, setRequestedMagicEmail] = useState('');
  const [magicLinkResent, setMagicLinkResent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorMode, setTwoFactorMode] = useState<TwoFactorMode>('app');
  const passwordRef = useRef<HTMLInputElement>(null);
  const twoFactorCodeRef = useRef<HTMLInputElement>(null);
  const magicLinkSentTitleRef = useRef<HTMLHeadingElement>(null);
  const rateLimitedTitleRef = useRef<HTMLHeadingElement>(null);
  const methodTitleRef = useRef<HTMLHeadingElement>(null);
  const magicLinkRequestGeneration = useRef(0);
  const lookupGeneration = useRef(0);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const authConfig = useQuery(actions.authConfig);
  const resolveRetryIn = useRetryCountdown(resolveFailure);
  const resolveTenantOffer = !isConfiguredBaseDomainHost(hostname);
  const publicOffer = useQuery({ ...actions.publicOffer, enabled: resolveTenantOffer });
  const platformSurface = usesPlatformAuthSurface(hostname);
  const tenantName = publicOffer.data?.tenant.name ?? null;
  const tenantNamePending = resolveTenantOffer && publicOffer.isPending;

  useEffect(() => {
    if (requestedMagicEmail !== '') magicLinkSentTitleRef.current?.focus();
  }, [requestedMagicEmail]);

  useEffect(() => {
    if (resolveFailure !== null) rateLimitedTitleRef.current?.focus();
  }, [resolveFailure]);

  const methodChosen = method !== null;
  useEffect(() => {
    if (methodChosen) methodTitleRef.current?.focus();
  }, [methodChosen]);

  useEffect(() => {
    if (resendCooldown === 0) return undefined;
    const timer = window.setTimeout(() => setResendCooldown((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  const resolveSignInMethods = useMutation(actions.resolveSignInMethods);

  const lookUpSignInMethods = (identifier: string) => {
    lookupGeneration.current += 1;
    const generation = lookupGeneration.current;
    resolveSignInMethods.mutate(
      { email: identifier },
      {
        onSuccess: (_, variables) => {
          if (generation !== lookupGeneration.current) return;
          setPasswordKnownFor(variables.email);
          setResolveFailure(null);
          setMethod('magic-link');
        },
        onError: (error, variables) => {
          if (generation !== lookupGeneration.current) return;
          if (errorCodeOf(error) !== 'rate_limited' || (passwordKnownFor === variables.email && !magicLinkExpired)) {
            setResolveFailure(null);
            setMethod('magic-link');
            return;
          }
          setResolveFailure(error);
        },
      },
    );
  };

  const signIn = useMutation({
    ...actions.signIn,
    onSuccess: async (result) => {
      if (result.twoFactorRedirect) {
        setTwoFactorRequired(true);
        return;
      }
      await queryClient.invalidateQueries();
      await navigate({ href: postLoginTarget });
    },
    onError: () => {
      passwordRef.current?.focus();
      passwordRef.current?.select();
    },
  });

  const signInWithPasskey = useMutation({
    ...actions.signInWithPasskey,
    onSuccess: async (result) => {
      if (result.twoFactorRedirect) {
        setTwoFactorRequired(true);
        return;
      }
      queryClient.clear();
      await navigate({ href: postLoginTarget });
    },
  });

  const { mutate: signInWithDiscoverablePasskey } = signInWithPasskey;
  useEffect(() => {
    if (method !== null || requestedMagicEmail !== '' || twoFactorRequired || resolveFailure !== null) return;
    if (typeof PublicKeyCredential === 'undefined' || !PublicKeyCredential.isConditionalMediationAvailable) return;
    let active = true;
    void PublicKeyCredential.isConditionalMediationAvailable().then((available) => {
      if (active && available) signInWithDiscoverablePasskey({ autoFill: true });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [method, requestedMagicEmail, twoFactorRequired, resolveFailure, signInWithDiscoverablePasskey]);

  const signInWithGoogle = useMutation(actions.signInWithGoogle);
  const { mutate: promptGoogleOneTap } = useMutation(actions.promptGoogleOneTap);

  useEffect(() => {
    const clientId = authConfig.data?.googleClientId;
    if (clientId === null || clientId === undefined || me.isPending || me.data !== undefined) return;
    promptGoogleOneTap({ clientId, callbackURL: postLoginUrl });
  }, [authConfig.data?.googleClientId, me.data, me.isPending, postLoginUrl, promptGoogleOneTap]);

  const completeTwoFactor = async () => {
    setTwoFactorRequired(false);
    queryClient.clear();
    await navigate({ href: postLoginTarget });
  };
  const selectTwoFactorCode = () => {
    twoFactorCodeRef.current?.focus();
    twoFactorCodeRef.current?.select();
  };
  const verifyTotp = useMutation({
    ...actions.verifyTotp,
    onSuccess: completeTwoFactor,
    onError: selectTwoFactorCode,
  });
  const verifyBackupCode = useMutation({
    ...actions.verifyBackupCode,
    onSuccess: completeTwoFactor,
    onError: selectTwoFactorCode,
  });

  const requestMagicLink = useMutation(actions.requestMagicLink);

  const confirmMagicLinkSent = (recipient: string) => {
    setRequestedMagicEmail(recipient);
    if (magicLinkExpired) {
      void navigate({
        to: '.',
        search: (previous) => {
          const next = { ...previous };
          delete next.error;
          return next;
        },
        replace: true,
      });
    }
  };

  const signInRetryIn = useRetryCountdown(signIn.error);
  const magicLinkRetryIn = useRetryCountdown(requestMagicLink.error);
  const magicLinkErrorMessage = errorCodeOf(requestMagicLink.error) === 'rate_limited'
    ? <RateLimitMessage error={requestMagicLink.error} remaining={magicLinkRetryIn} />
    : localizeError(requestMagicLink.error, t);
  const resendWait = Math.max(resendCooldown, magicLinkRetryIn);

  const devMagicLink = useQuery({
    ...actions.devMagicLink(requestedMagicEmail),
    enabled: authConfig.data?.exposeMagicLinks === true && requestedMagicEmail.length > 0,
  });

  const submitIdentifier = (event: FormEvent) => {
    event.preventDefault();
    if (resolveSignInMethods.isPending) return;
    const identifier = email.trim();
    if (!isEmailAddress(identifier)) {
      setIdentifierInvalid(true);
      return;
    }
    setIdentifierInvalid(false);
    setEmail(identifier);
    rememberLoginIdentifier(identifier);
    lookUpSignInMethods(identifier);
  };

  const editIdentifier = () => {
    magicLinkRequestGeneration.current += 1;
    lookupGeneration.current += 1;
    setMethod(null);
    setResolveFailure(null);
    setPassword('');
    setRequestedMagicEmail('');
    setMagicLinkResent(false);
    setResendCooldown(0);
    resolveSignInMethods.reset();
    signIn.reset();
    requestMagicLink.reset();
  };

  const switchMethod = (next: SignInMethod) => {
    signIn.reset();
    if (errorCodeOf(requestMagicLink.error) !== 'rate_limited') requestMagicLink.reset();
    setResolveFailure(null);
    setPassword('');
    setMethod(next);
  };

  const leaveRateLimit = () => {
    lookupGeneration.current += 1;
    switchMethod('magic-link');
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    signIn.mutate({ email, password });
  };

  const mutateMagicLink = (recipient: string, onSent: (confirmed: string) => void) => {
    magicLinkRequestGeneration.current += 1;
    const generation = magicLinkRequestGeneration.current;
    requestMagicLink.mutate(
      {
        email: recipient,
        callbackURL: loginCallbackUrl(returnTo),
        ...(explicitLanguage === undefined ? {} : { language: explicitLanguage }),
      },
      {
        onSuccess: (_data, variables) => {
          if (generation === magicLinkRequestGeneration.current) onSent(variables.email);
        },
      },
    );
  };

  const sendMagicLink = () => {
    setRequestedMagicEmail('');
    setMagicLinkResent(false);
    mutateMagicLink(email, confirmMagicLinkSent);
  };

  const resendMagicLink = () => {
    setMagicLinkResent(false);
    setResendCooldown(RESEND_COOLDOWN_SECONDS);
    mutateMagicLink(requestedMagicEmail, () => setMagicLinkResent(true));
  };

  const submitTwoFactor = (event: FormEvent) => {
    event.preventDefault();
    const code = twoFactorCode.trim();
    if (code.length === 0 || verifyTotp.isPending || verifyBackupCode.isPending) return;
    if (twoFactorMode === 'app') {
      verifyBackupCode.reset();
      verifyTotp.mutate({ code });
    } else {
      verifyTotp.reset();
      verifyBackupCode.mutate({ code });
    }
  };

  const switchTwoFactorMode = (next: TwoFactorMode) => {
    verifyTotp.reset();
    verifyBackupCode.reset();
    setTwoFactorCode('');
    setTwoFactorMode(next);
  };

  const cancelTwoFactor = () => {
    setTwoFactorRequired(false);
    setTwoFactorCode('');
    setTwoFactorMode('app');
    verifyTotp.reset();
    verifyBackupCode.reset();
    editIdentifier();
    window.history.replaceState(null, '', '/login');
  };

  const changeIdentifierLink = (label: string) => (
    <AuthAccentLink
      standalone
      component="button"
      type="button"
      data-testid="login-change-email"
      onClick={editIdentifier}
      sx={{ flexShrink: 0 }}
    >
      {label}{' '}
      <VisuallyHidden>{t.auth.changeIdentifierSuffix}</VisuallyHidden>
    </AuthAccentLink>
  );

  const identityChipFor = (identity: string) => (
    <AuthIdentityChip
      data-testid={IDENTITY_ID}
      role="group"
      aria-label={t.auth.signingInAs({ email: identity })}
    >
      <AuthIdentityAvatar aria-hidden>{initialsOf(identity)}</AuthIdentityAvatar>
      <AuthIdentityEmail>{identity}</AuthIdentityEmail>
      {changeIdentifierLink(t.auth.changeIdentifierShort)}
    </AuthIdentityChip>
  );
  const identityChip = identityChipFor(email);

  const signInErrorCode = errorCodeOf(signIn.error);
  const credentialsRejected = signInErrorCode === 'unauthorized' || signInErrorCode === 'invalid_credentials';
  const signInErrorMessage = signInErrorCode === 'rate_limited'
    ? <RateLimitMessage error={signIn.error} remaining={signInRetryIn} />
    : credentialsRejected
      ? t.auth.invalidCredentials
      : localizeError(signIn.error, t);

  const passkeyErrorMessage = isPasskeyCancelled(signInWithPasskey.error)
    ? t.auth.passkeyCancelled
    : localizeError(signInWithPasskey.error, t);

  const showDemoAccount =
    authConfig.data?.exposeMagicLinks === true &&
    platformSurface &&
    method === null &&
    !twoFactorRequired &&
    requestedMagicEmail === '';

  const accessPrompt = platformSurface ? (
    <AuthHelp key="access" component="p" data-testid="login-register-prompt">
      {t.auth.registerPrompt}{' '}
      <AuthAccentLink
        standalone
        component={Link}
        to={returnTo === null ? '/register' : `/register?returnTo=${encodeURIComponent(returnTo)}`}
        data-testid="register-link"
      >
        {t.auth.registerLink}
      </AuthAccentLink>
    </AuthHelp>
  ) : null;

  const notices =
    authConfig.isError || publicOffer.isError ? (
      <Stack useFlexGap spacing="0.75rem" sx={{ mb: '1.25rem' }}>
        {authConfig.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(authConfig.error, t), retry: { label: t.common.retry, onRetry: () => void authConfig.refetch() } }} /> : null}
        {publicOffer.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(publicOffer.error, t), retry: { label: t.common.retry, onRetry: () => void publicOffer.refetch() } }} /> : null}
      </Stack>
    ) : null;

  const footerItems = [
    showDemoAccount ? (
      <FinePrint key="demo" variant="caption" component="p">
        {t.auth.demoAccount} <DemoValue>creator@together.dev</DemoValue> /{' '}
        <DemoValue>demo-password-15</DemoValue>
      </FinePrint>
    ) : null,
    accessPrompt,
  ].filter((item) => item !== null);

  const footer =
    footerItems.length === 0 ? null : (
      <Stack useFlexGap spacing="0.6rem" sx={{ mt: '1.75rem' }}>
        {footerItems}
      </Stack>
    );

  const shell = (children: ReactNode, pageFooter: ReactNode = footer) => (
    <AuthShell
      title={t.auth.signInTitle}
      hostname={hostname}
      footer={pageFooter}
      colophon={platformSurface && pageFooter !== null ? (
        <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}>
          <BuildStamp />
        </Box>
      ) : null}
    >
      {notices}
      <Box data-testid="sign-in-notice-slot">
        {publicOffer.data?.tenant.signInNotice?.enabled && publicOffer.data.tenant.signInNotice.text.trim() ? (
          <AuthNotice severity="info" role="note" aria-label={t.auth.signInNoticeLabel} data-testid="sign-in-notice" sx={{ mb: '1.5rem' }}>
            {publicOffer.data.tenant.signInNotice.text}
          </AuthNotice>
        ) : null}
      </Box>
      <Box data-testid="sign-in-content">{children}</Box>
    </AuthShell>
  );

  if (requestedMagicEmail) {
    return shell(
      <Stack useFlexGap spacing="1rem" data-testid="magic-link-sent">
        <Box>
          {identityChipFor(requestedMagicEmail)}
          <AuthTitle variant="h1" ref={magicLinkSentTitleRef} tabIndex={-1}>
            {t.auth.checkInboxTitle}
          </AuthTitle>
          <AuthLead component="p">
            {t.auth.magicLinkRequestedBody({ email: requestedMagicEmail })}
          </AuthLead>
          <AuthHelp component="p" sx={{ mt: '0.5rem' }} data-testid="magic-link-sent-hint">
            {t.auth.magicLinkSentHint({ minutes: MAGIC_LINK_VALID_MINUTES })}
          </AuthHelp>
        </Box>
        {magicLinkResent ? (
          <FinePrint variant="caption" component="p" role="status">
            {t.auth.magicLinkResent}
          </FinePrint>
        ) : null}
        <Button
          type="button"
          variant="outlined"
          fullWidth
          data-testid="resend-magic-link"
          disabled={resendWait > 0 || requestMagicLink.isPending}
          onClick={resendMagicLink}
        >
          {resendWait > 0
            ? t.auth.magicLinkResendCooldown({ delay: formatRetryDelay(resendWait) })
            : t.auth.magicLinkResend}
        </Button>
        {requestMagicLink.isError ? (
          <Alert severity="error" data-testid="magic-link-error">{magicLinkErrorMessage}</Alert>
        ) : null}
        {devMagicLink.isLoading ? (
          <FinePrint variant="caption" component="p">
            {t.auth.magicLinkFetching}
          </FinePrint>
        ) : null}
        {devMagicLink.data?.magicLink ? (
          <Button
            component="a"
            href={devMagicLink.data.magicLink.url}
            variant="outlined"
            size="small"
            data-testid="open-magic-link"
            sx={{ alignSelf: 'flex-start' }}
          >
            {t.auth.openMagicLink}
          </Button>
        ) : null}
      </Stack>,
    );
  }

  if (twoFactorRequired) {
    const backupMode = twoFactorMode === 'backup';
    const activeVerification = backupMode ? verifyBackupCode : verifyTotp;
    const twoFactorError = activeVerification.error;
    const twoFactorCodeInvalid = isInvalidTwoFactorCode(twoFactorError);
    const verifying = verifyTotp.isPending || verifyBackupCode.isPending;
    return shell(
      <Stack component="form" onSubmit={submitTwoFactor} useFlexGap spacing="1rem" data-testid="two-factor-challenge">
        <Box>
          <AuthTitle variant="h1">{t.auth.twoFactorTitle}</AuthTitle>
          <AuthLead component="p">{backupMode ? t.auth.twoFactorBackupIntro : t.auth.twoFactorIntro}</AuthLead>
        </Box>
        <FormControl fullWidth error={twoFactorCodeInvalid}>
          <FormLabel htmlFor="two-factor-code">
            {backupMode ? t.auth.twoFactorBackupCodeLabel : t.auth.twoFactorCodeLabel}
          </FormLabel>
          <AuthInput
            key={twoFactorMode}
            id="two-factor-code"
            value={twoFactorCode}
            onChange={(event) => setTwoFactorCode(event.target.value)}
            autoComplete={backupMode ? 'off' : 'one-time-code'}
            autoFocus
            inputRef={twoFactorCodeRef}
            {...(twoFactorError === null ? {} : { 'aria-describedby': TWO_FACTOR_ERROR_ID })}
            inputProps={{
              'data-testid': 'two-factor-code',
              inputMode: backupMode ? 'text' : 'numeric',
              autoCapitalize: 'off',
              spellCheck: false,
            }}
            required
          />
        </FormControl>
        {twoFactorError === null ? null : (
          <Alert severity="error" id={TWO_FACTOR_ERROR_ID} data-testid="two-factor-error">
            {twoFactorCodeInvalid ? t.auth.twoFactorInvalidCode : localizeError(twoFactorError, t)}
          </Alert>
        )}
        <Button
          type="submit"
          variant="contained"
          fullWidth
          disabled={verifying || twoFactorCode.trim().length === 0}
          data-testid={backupMode ? 'verify-login-backup-code' : 'verify-login-totp'}
        >
          {verifying
            ? t.auth.twoFactorVerifying
            : backupMode ? t.auth.twoFactorVerifyBackupCode : t.auth.twoFactorVerifyTotp}
        </Button>
        <Button
          type="button"
          variant="text"
          size="small"
          sx={{ px: 0, alignSelf: 'flex-start', minHeight: 44 }}
          disabled={verifying}
          data-testid={backupMode ? 'two-factor-use-app' : 'two-factor-use-backup'}
          onClick={() => switchTwoFactorMode(backupMode ? 'app' : 'backup')}
        >
          {backupMode ? t.auth.twoFactorUseAppCode : t.auth.twoFactorUseBackupCode}
        </Button>
        <AuthHelp component="p">
          <AuthAccentLink
            standalone
            component="button"
            type="button"
            data-testid="two-factor-cancel"
            onClick={cancelTwoFactor}
          >
            {t.auth.twoFactorBackToLogin}
          </AuthAccentLink>
        </AuthHelp>
      </Stack>,
      null,
    );
  }

  if (method === null && resolveFailure !== null) {
    return shell(
      <Box data-testid="sign-in-rate-limited">
        {identityChip}
        <Box sx={{ mb: '1.5rem' }}>
          <AuthTitle variant="h1" ref={rateLimitedTitleRef} tabIndex={-1}>
            {t.auth.signInRateLimitedTitle}
          </AuthTitle>
          <AuthLead component="p" data-testid="sign-in-rate-limited-message">
            <RateLimitMessage error={resolveFailure} remaining={resolveRetryIn} lead />
          </AuthLead>
        </Box>
        <Button
          variant="contained"
          fullWidth
          data-testid="sign-in-methods-retry"
          disabled={resolveSignInMethods.isPending || resolveRetryIn > 0}
          onClick={() => lookUpSignInMethods(email)}
        >
          {t.common.retry}
        </Button>
        <Button
          type="button"
          variant="text"
          size="small"
          sx={{ px: 0, mt: '0.5rem', minHeight: 44 }}
          data-testid="sign-in-rate-limited-choose-method"
          onClick={leaveRateLimit}
        >
          {t.auth.signInRateLimitedChooseMethod}
        </Button>
      </Box>,
      null,
    );
  }

  if (method === null) {
    return shell(
      <>
        {magicLinkExpired ? (
          <Alert severity="error" sx={{ mb: '1rem' }}>
            {t.auth.magicLinkExpired}
          </Alert>
        ) : (
          <EmailVerificationResult
            outcome={verificationOutcome}
            resendAction={(
              <MuiLink
                component={Link}
                to={me.data === undefined ? loginPathWithReturnTo(SECURITY_TAB_PATH) : SECURITY_TAB_PATH}
                color="inherit"
                underline="always"
                data-testid="email-verification-resend-link"
              >
                {me.data === undefined ? t.emailVerification.resendSignedOut : t.emailVerification.resendSignedIn}
              </MuiLink>
            )}
          />
        )}
        <Box sx={{ mb: '1.5rem' }}>
          {tenantNamePending ? (
            <AuthTitle aria-hidden sx={{ visibility: 'hidden' }}>
              {t.auth.signInTitle}
            </AuthTitle>
          ) : (
            <AuthTitle variant="h1">
              {tenantName === null
                ? t.auth.signInTitle
                : t.auth.signInToTenant({ tenant: tenantName })}
            </AuthTitle>
          )}
          <AuthLead component="p">{t.auth.signInLead}</AuthLead>
        </Box>
        <Stack component="form" noValidate onSubmit={submitIdentifier} useFlexGap spacing="1rem">
          <FormControl fullWidth error={identifierInvalid}>
            <FormLabel htmlFor="login-email">{t.auth.emailLabel}</FormLabel>
            <AuthInput
              id="login-email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setIdentifierInvalid(false);
              }}
              placeholder={t.auth.emailPlaceholder}
              autoComplete="username webauthn"
              autoFocus
              readOnly={resolveSignInMethods.isPending}
              aria-busy={resolveSignInMethods.isPending}
              aria-invalid={identifierInvalid}
              aria-describedby={identifierInvalid ? EMAIL_ERROR_ID : EMAIL_HELPER_ID}
              inputProps={{ 'data-testid': 'login-email', inputMode: 'email' }}
              required
            />
            {identifierInvalid ? (
              <FormHelperText id={EMAIL_ERROR_ID}>{t.auth.emailInvalid}</FormHelperText>
            ) : null}
          </FormControl>
          <Button
            type="submit"
            variant="contained"
            fullWidth
            aria-busy={resolveSignInMethods.isPending}
            data-testid="login-continue"
          >
            {resolveSignInMethods.isPending ? t.auth.identifierPending : t.auth.identifierContinue}
          </Button>
          <AuthHelp component="p" id={EMAIL_HELPER_ID} data-testid="login-email-helper">
            {t.auth.emailHelper}
          </AuthHelp>
          <VisuallyHidden role="status" aria-live="polite">
            {resolveSignInMethods.isPending ? t.auth.identifierPending : ''}
          </VisuallyHidden>
        </Stack>
        <AuthDivider aria-hidden>{t.auth.orSeparator}</AuthDivider>
        <Stack useFlexGap spacing="0.6rem">
          {authConfig.data?.googleEnabled ? (
            <Button
              data-testid="continue-google"
              variant="outlined"
              fullWidth
              disabled={signInWithGoogle.isPending}
              onClick={() => signInWithGoogle.mutate({ callbackURL: postLoginUrl })}
            >
              {t.auth.continueWithGoogle}
            </Button>
          ) : null}
          <AuthPasskeyLink
            variant="text"
            fullWidth
            data-testid="signin-passkey"
            disabled={signInWithPasskey.isPending && !signInWithPasskey.variables?.autoFill}
            onClick={() => signInWithPasskey.mutate(undefined)}
          >
            <PasskeyOutlineIcon />
            {signInWithPasskey.isPending && !signInWithPasskey.variables?.autoFill ? t.auth.passkeyPending : t.auth.passkeyLink}
          </AuthPasskeyLink>
          {signInWithGoogle.isError ? <Alert severity="error">{localizeError(signInWithGoogle.error, t)}</Alert> : null}
          {signInWithPasskey.isError && !signInWithPasskey.variables?.autoFill ? (
            <Alert severity="error" data-testid="passkey-error">{passkeyErrorMessage}</Alert>
          ) : null}
        </Stack>
      </>,
    );
  }

  return shell(
    <>
      {identityChip}
      <Box sx={{ mb: '1.5rem' }}>
        <AuthTitle variant="h1" ref={methodTitleRef} tabIndex={-1}>
          {t.auth.methodTitle}
        </AuthTitle>
        <AuthLead component="p">{t.auth.methodLead}</AuthLead>
      </Box>
      {magicLinkExpired ? (
        <Alert severity="info" sx={{ mb: '1rem' }} data-testid="magic-link-expired-step">
          {t.auth.magicLinkExpiredOnStep}
        </Alert>
      ) : null}
      {requestMagicLink.isError ? (
        <Alert severity="error" role="alert" sx={{ mb: '1rem' }} data-testid="magic-link-error">
          {magicLinkErrorMessage}
        </Alert>
      ) : null}
      <AuthMethodList>
        <MethodCard
          featured
          icon={<MailIcon />}
          title={t.auth.methodMagicLinkTitle}
          body={requestMagicLink.isPending ? t.auth.magicLinkPending : t.auth.methodMagicLinkBody}
          testId="send-magic-link"
          disabled={requestMagicLink.isPending || magicLinkRetryIn > 0}
          onClick={sendMagicLink}
        />
        <MethodCard
          icon={<LockIcon />}
          title={t.auth.methodPasswordTitle}
          body={t.auth.methodPasswordBody}
          testId="use-password"
          {...(method === 'password'
            ? {}
            : { onClick: () => switchMethod('password') })}
          {...(method === 'password'
            ? {
                panel: (
                  <>
                    <Stack component="form" onSubmit={submitPassword} useFlexGap spacing="1rem">
                      <VisuallyHidden aria-hidden>
                        <input
                          type="email"
                          name="username"
                          autoComplete="username"
                          value={email}
                          readOnly
                          tabIndex={-1}
                          data-testid="login-identity-email"
                        />
                      </VisuallyHidden>
                      <FormControl fullWidth error={credentialsRejected}>
                        <FormLabel htmlFor="login-password">{t.auth.passwordLabel}</FormLabel>
                        <AuthInput
                          id="login-password"
                          type="password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          autoComplete="current-password"
                          autoFocus
                          inputRef={passwordRef}
                          {...(signIn.isError ? { 'aria-describedby': PASSWORD_ERROR_ID } : {})}
                          inputProps={{ 'data-testid': 'login-password' }}
                          required
                        />
                      </FormControl>
                      {signIn.isError ? (
                        <Alert severity="error" role="alert" id={PASSWORD_ERROR_ID} data-testid="signin-error">
                          {signInErrorMessage}
                        </Alert>
                      ) : null}
                      <Button
                        type="submit"
                        variant="contained"
                        fullWidth
                        disabled={signIn.isPending || signInRetryIn > 0}
                        data-testid="signin-submit"
                      >
                        {signIn.isPending ? t.auth.signInPending : t.auth.signInIdle}
                      </Button>
                    </Stack>
                    <AuthHelp component="p" sx={{ mt: '0.5rem' }}>
                      <AuthAccentLink
                        standalone
                        component={Link}
                        to={`/forgot-password?email=${encodeURIComponent(email)}${returnTo === null ? '' : `&returnTo=${encodeURIComponent(returnTo)}`}`}
                        data-testid="forgot-password"
                      >
                        {t.auth.forgotPassword}
                      </AuthAccentLink>
                    </AuthHelp>
                  </>
                ),
              }
            : {})}
        />
        <MethodCard
          icon={<PasskeyIcon />}
          title={t.auth.methodPasskeyTitle}
          body={signInWithPasskey.isPending && !signInWithPasskey.variables?.autoFill ? t.auth.passkeyPending : t.auth.methodPasskeyBody}
          testId="signin-passkey"
          disabled={signInWithPasskey.isPending && !signInWithPasskey.variables?.autoFill}
          onClick={() => signInWithPasskey.mutate(undefined)}
        />
        {authConfig.data?.googleEnabled ? (
          <AuthMethodCard>
            <Button
              data-testid="continue-google"
              variant="text"
              fullWidth
              disabled={signInWithGoogle.isPending}
              onClick={() => signInWithGoogle.mutate({ callbackURL: postLoginUrl })}
              sx={{ minHeight: 64 }}
            >
              {t.auth.continueWithGoogle}
            </Button>
          </AuthMethodCard>
        ) : null}
      </AuthMethodList>
      {signInWithPasskey.isError && !signInWithPasskey.variables?.autoFill ? (
        <Alert severity="error" sx={{ mt: '1rem' }} data-testid="passkey-error">{passkeyErrorMessage}</Alert>
      ) : null}
      {signInWithGoogle.isError ? (
        <Alert severity="error" sx={{ mt: '1rem' }}>{localizeError(signInWithGoogle.error, t)}</Alert>
      ) : null}
    </>,
  );
};
