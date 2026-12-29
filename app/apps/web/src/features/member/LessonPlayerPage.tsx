import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Link as MuiLink,
  Paper,
  Skeleton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import {
  groupLessonBlocks,
  headingIds,
  lessonEditionNumberSchema,
  resolveVideoAutoplay,
  resolveSellableOneTimePrice,
  withVideoAutoplay,
  type LessonContentGroup,
  type RenderableLessonBlock,
} from '#core/domain/index.js';

import { actions } from '../../api.js';
import { SectionCard, StatusView } from '../../components/layout/index.js';
import { CompletionMark } from '../../components/ui/CompletionMark.js';
import { LessonLinkList, LessonSandboxEmbed } from '../../components/ui/LessonLinks.js';
import { CollapsibleEmbed, LessonMediaEmbed, LessonMediaError } from '../../components/ui/LessonMedia.js';
import { LESSON_READING_COLUMN_SX, LESSON_TEXT_REVEAL_EVENT, LessonReadingContent } from './LessonReadingContent.js';
import { lessonHeadingDocument } from '../../components/ui/lesson-heading-document.js';
import { localizeError, useLanguage, useTranslations, type Messages } from '../../i18n/index.js';
import { useCheckoutLink } from './checkout-link.js';
import { useRedirectToLogin } from './use-login-redirect.js';
import { formatOfferPriceTerms } from '../../lib/format.js';
import {
  Eyebrow,
  LessonActionLabel,
  LessonAlertDetail,
  LessonCompletionStatus,
  LessonDestinationLabel,
  LessonFooterBar,
  LessonMediaFrame,
  LessonNavLabel,
  LessonPlaceholder,
  LESSON_CARD_BLEED_X,
  LESSON_CARD_OUTDENT_X,
  LESSON_CARD_PADDING_X,
  LESSON_DOCUMENT_FRAME_SX,
  LESSON_VIDEO_FRAME_SX,
  LockedLeadText,
  LockedScopeText,
  VisuallyHidden,
} from '../../theme.js';
import { LessonEditionControls, LessonEditionNotice } from './LessonEditions.js';
import { DiscussionSection } from './DiscussionSection.js';
import { LinkIcon, LockedLeadIcon, LockedLessonIcon, MarkCompleteIcon, NextLessonIcon, PreviousLessonIcon } from './lesson-icons.js';
import { lessonNeighbours, lessonPath, linearizeCourse, locateLesson, type LessonNeighbours } from './lesson-nav.js';
import { CourseLoading, CourseLoadingContent } from './CourseLoading.js';
import { MemberSurface } from './MemberSurface.js';
import { EmptyLessonIcon } from './overview-icons.js';
import { CloseIcon } from './shell/shell-icons.js';
import { resolveSupportContact, SupportContactButton } from './SupportContactButton.js';

const isUnauthorized = (error: Error | null) =>
  error instanceof ApiError && error.appError.code === 'unauthorized';

const isForbidden = (error: Error | null) =>
  error instanceof ApiError && error.appError.code === 'forbidden';

const VIDEO_ALLOW = 'accelerometer;gyroscope;autoplay;encrypted-media;picture-in-picture;';

const blockLabel = (t: Messages, type: RenderableLessonBlock['type']): string => {
  switch (type) {
    case 'video':
      return t.lesson.labelVideo;
    case 'pdf':
      return t.lesson.labelDocument;
    case 'embed':
      return t.lesson.labelEmbed;
    case 'html':
      return t.lesson.labelReading;
  }
};

const groupLabel = (t: Messages, group: LessonContentGroup): string => {
  switch (group.kind) {
    case 'block':
      return blockLabel(t, group.block.type);
    case 'sandbox':
      return t.lesson.labelSandbox({ provider: group.providerName });
    case 'links':
      return t.lesson.linksHeading;
  }
};

const UnavailableVideoMessage = () => {
  const t = useTranslations();
  const settings = useQuery({ ...actions.memberSettings });
  const contact = settings.data === undefined
    ? null
    : resolveSupportContact(settings.data.settings.supportUrl, settings.data.settings.supportConfigured === true);
  return contact === null
    ? <LessonMediaError message={t.lesson.videoUnavailableNoContact} />
    : <LessonMediaError message={t.lesson.videoUnavailable} action={<SupportContactButton contact={contact} testId="lesson-video-contact" />} />;
};

const UnavailableVideo = ({ lessonId, storageKey, autoplay, authenticated, editionNumber }: { lessonId: string; storageKey: string; autoplay: boolean; authenticated: boolean; editionNumber?: string | undefined }) => {
  const t = useTranslations();
  const playback = useQuery({ ...actions.studentLessonPlayback(lessonId, editionNumber), enabled: authenticated });
  if (!authenticated) return <LessonPlaceholder data-testid="lesson-video-placeholder">{t.lesson.videoPlaceholder}</LessonPlaceholder>;
  const video = playback.data?.videos.find((video) => video.kind !== 'external' && video.storageKey === storageKey);
  if (video?.kind === 'bunny') {
    return <LessonMediaEmbed frameSx={LESSON_VIDEO_FRAME_SX} data-testid="lesson-video" src={withVideoAutoplay(video.embedUrl, autoplay)} title={t.lesson.videoTitle} failureMessage={t.lesson.videoFailedTitle} allow={VIDEO_ALLOW} allowFullScreen />;
  }
  if (video?.kind === 'unavailable' || playback.isError) {
    return (
      <LessonMediaFrame sx={{ ...LESSON_VIDEO_FRAME_SX, display: 'grid' }}>
        {video?.kind === 'unavailable'
          ? <UnavailableVideoMessage />
          : <LessonMediaError message={t.lesson.videoFailedTitle} onRetry={() => void playback.refetch()} />}
      </LessonMediaFrame>
    );
  }
  if (playback.isPending) return <LessonMediaFrame sx={LESSON_VIDEO_FRAME_SX}><Skeleton variant="rectangular" data-testid="lesson-media-skeleton" sx={{ position: 'absolute', inset: 0, height: '100%' }} /></LessonMediaFrame>;
  return <LessonPlaceholder data-testid="lesson-video-placeholder">{t.lesson.videoPlaceholder}</LessonPlaceholder>;
};

const BlockBody = ({ block, autoplay, lessonId, authenticated, html, editionNumber, leading }: { block: RenderableLessonBlock; autoplay: boolean; lessonId: string; authenticated: boolean; html?: string | undefined; editionNumber?: string | undefined; leading: boolean }) => {
  const t = useTranslations();
  if (block.type === 'video') {
    if (block.embedUrl === undefined) {
      return <UnavailableVideo key={lessonId} lessonId={lessonId} storageKey={block.storageKey} autoplay={autoplay} authenticated={authenticated} editionNumber={editionNumber} />;
    }
    return (
      <LessonMediaEmbed
        frameSx={LESSON_VIDEO_FRAME_SX}
        data-testid="lesson-video"
        src={withVideoAutoplay(block.embedUrl, autoplay)}
        title={t.lesson.videoTitle}
        failureMessage={t.lesson.videoFailedTitle}
        allow={VIDEO_ALLOW}
        allowFullScreen
      />
    );
  }

  if (block.type === 'pdf') {
    return (
      <Stack useFlexGap spacing="0.75rem">
        <LessonMediaEmbed
          frameSx={LESSON_DOCUMENT_FRAME_SX}
          data-testid="lesson-pdf"
          src={block.pdfUrl}
          externalUrl={block.pdfUrl}
          loading="lazy"
          title={block.name ?? t.lesson.pdfTitle}
        />
        <Box>
          <Button
            component="a"
            href={block.pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            variant="outlined"
          >
            {t.lesson.openPdf}
          </Button>
        </Box>
      </Stack>
    );
  }

  if (block.type === 'embed') {
    const frame = (
      <LessonMediaEmbed
        frameSx={LESSON_VIDEO_FRAME_SX}
        data-testid="lesson-embed"
        externalUrl={block.embedUrl}
        src={withVideoAutoplay(block.embedUrl, autoplay)}
        title={t.lesson.embedTitle}
        failureMessage={t.lesson.videoFailedTitle}
        allow={VIDEO_ALLOW}
        allowFullScreen
      />
    );
    return block.collapsed === true ? <CollapsibleEmbed>{frame}</CollapsibleEmbed> : frame;
  }

  return <LessonReadingContent key={`${lessonId}:${editionNumber ?? ''}`} html={html ?? block.html} startExpanded={leading} />;
};

const GroupBody = ({ group, autoplay, lessonId, authenticated, html, editionNumber, leading }: { group: LessonContentGroup; autoplay: boolean; lessonId: string; authenticated: boolean; html?: string | undefined; editionNumber?: string | undefined; leading: boolean }) => {
  switch (group.kind) {
    case 'block':
      return <BlockBody block={group.block} autoplay={autoplay} lessonId={lessonId} authenticated={authenticated} html={html} editionNumber={editionNumber} leading={leading} />;
    case 'sandbox':
      return (
        <LessonSandboxEmbed
          embedUrl={group.embedUrl}
          canonicalUrl={group.canonicalUrl}
          providerName={group.providerName}
          caption={group.caption}
          collapsed={group.collapsed}
          outdentX={LESSON_CARD_BLEED_X}
        />
      );
    case 'links':
      return <LessonLinkList links={group.links} />;
  }
};

const TEXT_BLOCK_SELECTOR = 'address, article, blockquote, dd, div, dl, dt, figcaption, footer, h1, h2, h3, h4, h5, h6, header, li, ol, p, pre, section, table, td, th, tr, ul';
const TEXT_BREAK = '\u2029';
const ENDS_WITH_PUNCTUATION = /[.,;:!?…]$/u;

const plainText = (html: string): string => {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const block of template.content.querySelectorAll(TEXT_BLOCK_SELECTOR)) {
    block.before(TEXT_BREAK);
    block.after(TEXT_BREAK);
  }
  for (const lineBreak of template.content.querySelectorAll('br')) lineBreak.replaceWith(TEXT_BREAK);
  const segments = (template.content.textContent ?? '')
    .split(TEXT_BREAK)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter((segment) => segment !== '');
  return segments.reduce(
    (text, segment) => text === '' ? segment : `${text}${ENDS_WITH_PUNCTUATION.test(text) ? ' ' : ' · '}${segment}`,
    '',
  );
};

const LockedLead = ({ children, heading = false }: { children: string; heading?: boolean }) => (
  <Stack direction="row" useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
    <LockedLeadIcon />
    <LockedLeadText variant={heading ? 'h2' : 'subtitle1'} component={heading ? 'h2' : 'p'} data-testid="locked-lesson-lead">
      {children}
    </LockedLeadText>
  </Stack>
);

const NextLessonLabel = ({ name }: { name: string }) => {
  const t = useTranslations();
  return (
    <>
      <LessonDestinationLabel>
        <Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>{t.lesson.next({ name })}</Box>
        <Box component="span" sx={{ display: { xs: 'inline', md: 'none' } }}>{name}</Box>
      </LessonDestinationLabel>
      <NextLessonIcon />
    </>
  );
};

const PreviousLessonLink = ({ courseId, lessonId }: { courseId: string; lessonId: string }) => {
  const t = useTranslations();
  return (
    <Button
      component={Link}
      to={lessonPath(courseId, lessonId)}
      variant="outlined"
      data-testid="prev-lesson"
      data-slot="compact"
    >
      <PreviousLessonIcon /><LessonNavLabel>{t.lesson.previousLesson}</LessonNavLabel>
    </Button>
  );
};

const LockedFooter = ({ courseId, neighbours }: { courseId: string; neighbours: LessonNeighbours }) => {
  const t = useTranslations();
  const { previous, nextUnlocked } = neighbours;
  if (previous === null && nextUnlocked === null) return null;
  return (
    <LessonFooterBar component="footer" sx={{ mt: '2.5rem' }} data-testid="locked-lesson-footer">
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', gap: { xs: '0.5rem', md: '0.75rem' } }}>
        {previous === null ? null : <PreviousLessonLink courseId={courseId} lessonId={previous.lessonId} />}
        <Box sx={{ flex: 1, display: { xs: 'none', md: 'block' } }} />
        {nextUnlocked === null ? null : (
          <Button
            component={Link}
            to={lessonPath(courseId, nextUnlocked.lessonId)}
            variant="outlined"
            data-testid="next-lesson"
            data-slot="primary"
            aria-label={t.lesson.next({ name: nextUnlocked.name })}
          >
            <NextLessonLabel name={nextUnlocked.name} />
          </Button>
        )}
      </Stack>
    </LessonFooterBar>
  );
};

const LockedCardSkeleton = () => {
  const t = useTranslations();
  return (
    <Stack role="status" aria-label={t.lesson.loading} aria-busy="true" useFlexGap spacing="1rem" data-testid="locked-lesson-skeleton">
      <Skeleton width="70%" />
      <Skeleton variant="text" width="40%" />
      <Skeleton variant="rounded" height="3rem" />
    </Stack>
  );
};

const LockedView = ({
  courseId,
  lessonName,
  unlockProductId,
  pending,
  supportUrl,
  supportConfigured,
  neighbours,
}: {
  courseId: string;
  lessonName?: string | undefined;
  unlockProductId?: string;
  pending: boolean;
  supportUrl: string | null | undefined;
  supportConfigured: boolean;
  neighbours: LessonNeighbours | null;
}) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const offer = useQuery({ ...actions.publicOffer, enabled: unlockProductId !== undefined });
  const product = offer.data?.products.find((candidate) => candidate.id === unlockProductId);
  const unlock = useCheckoutLink()(unlockProductId);
  const scope = useMemo(() => {
    if (product === undefined) return null;
    const description = plainText(product.description);
    return description === '' ? t.salesLinks.lineTypes[product.type] : description;
  }, [product, t]);
  const resolution = resolveSellableOneTimePrice(product?.prices ?? [], undefined, product?.currency);
  const price = resolution.kind === 'selected' ? resolution.price
    : product?.prices.every((candidate) => candidate.kind === 'recurring') === true ? product.prices[0] ?? null : null;
  const priceTerms = price === null
    ? null
    : formatOfferPriceTerms(price, language, {
      free: t.common.free,
      oneTime: t.common.priceOneTime,
      monthly: t.common.priceMonthly,
      yearly: t.common.priceYearly,
    });
  const loading = pending || (unlockProductId === undefined ? supportUrl === undefined : offer.isPending);
  const supportContact = resolveSupportContact(supportUrl, supportConfigured);
  const courseHref = `/my/courses/${encodeURIComponent(courseId)}`;
  return (
    <MemberSurface
      title={lessonName ?? (pending
        ? <><VisuallyHidden>{t.lesson.loading}</VisuallyHidden><Skeleton width="min(24rem, 65vw)" aria-hidden /></>
        : t.lesson.contentLocked)}
      documentTitle={lessonName ?? (pending ? t.lesson.loading : t.lesson.contentLocked)}
      eyebrow={t.lesson.eyebrow}
      width="wide"
    >
      {offer.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(offer.error, t), retry: { label: t.common.retry, onRetry: () => void offer.refetch() } }} /> : null}
      <Stack useFlexGap spacing="1rem" sx={{ alignItems: 'center' }}>
        <Paper
          elevation={1}
          sx={{ p: '1.5rem', width: '100%', maxWidth: '28rem' }}
          data-testid="locked-lesson-upsell"
          data-state={loading ? 'loading' : unlockProductId === undefined ? 'not-for-sale' : 'for-sale'}
        >
          {loading ? <LockedCardSkeleton /> : unlockProductId === undefined ? (
            <Stack useFlexGap spacing="1rem" sx={{ alignItems: 'stretch' }}>
              <LockedLead heading>{t.lesson.notForSaleTitle}</LockedLead>
              <Typography variant="body2" color="text.secondary">
                {supportContact === null ? t.lesson.notForSaleBodyNoContact : t.lesson.notForSaleBody}
              </Typography>
              <Button component={Link} to={courseHref} variant="outlined" size="large" fullWidth data-testid="locked-back-to-course">
                {t.lesson.backToCourse}
              </Button>
              {supportContact === null ? null : (
                <SupportContactButton contact={supportContact} testId="locked-contact-creator" size="large" fullWidth />
              )}
            </Stack>
          ) : (
            <Stack useFlexGap spacing="1rem" sx={{ alignItems: 'stretch' }}>
              <LockedLead>{t.lesson.noAccess}</LockedLead>
              {product === undefined ? null : (
                <Stack useFlexGap spacing="0.25rem">
                  <Typography variant="overline" component="p" color="text.secondary">
                    {t.lesson.lockedInProduct}
                  </Typography>
                  <Typography variant="h2" component="h2">
                    {product.title}
                  </Typography>
                  {scope === null ? null : <LockedScopeText variant="body2" data-testid="locked-product-scope">{scope}</LockedScopeText>}
                </Stack>
              )}
              {unlock === null ? null : (
                <Button
                  component={Link}
                  to={unlock}
                  variant="contained"
                  size="large"
                  fullWidth
                  data-testid="unlock-lesson-cta"
                >
                  {priceTerms === null ? t.courseTree.unlockAccess : t.courseTree.unlockAccessWithPrice({ price: priceTerms })}
                </Button>
              )}
            </Stack>
          )}
        </Paper>
        {!loading && unlockProductId === undefined ? null : <MuiLink component={Link} to={courseHref}>{t.lesson.backToCourse}</MuiLink>}
      </Stack>
      {neighbours === null ? null : <LockedFooter courseId={courseId} neighbours={neighbours} />}
    </MemberSurface>
  );
};

export const LessonPlayerPage = ({
  courseId,
  lessonId,
  threadRootPostId = null,
  editionNumber,
}: {
  courseId: string;
  lessonId: string;
  threadRootPostId?: string | null;
  editionNumber?: string | undefined;
}) => {
  const t = useTranslations();
  const invalidEdition = editionNumber !== undefined && !lessonEditionNumberSchema.safeParse(editionNumber).success;
  const currentLesson = useQuery({
    ...actions.studentLesson(lessonId),
    enabled: editionNumber === undefined,
    placeholderData: (previous) => previous,
  });
  const edition = useQuery({
    ...actions.studentLessonEdition(lessonId, editionNumber ?? ''),
    enabled: editionNumber !== undefined && !invalidEdition,
  });
  const lesson = editionNumber === undefined ? currentLesson : edition;
  const queryClient = useQueryClient();
  const cachedMe = queryClient.getQueryData(actions.me.queryKey);
  const authenticated =
    lesson.data?.authenticated === true ||
    isForbidden(lesson.error) ||
    (!invalidEdition && lesson.isPending && cachedMe !== undefined);
  const me = useQuery({ ...actions.me, enabled: authenticated });
  const tenantSettings = useQuery({ ...actions.memberSettings, enabled: authenticated });
  const ownProgress = me.data !== undefined && me.data.impersonation === null;
  const structure = useQuery({ ...actions.courseStructure(courseId), enabled: authenticated });
  const progress = useQuery({ ...actions.studentProgress(courseId), enabled: authenticated, meta: { background: true } });
  const attachments = useQuery({
    ...actions.studentLessonAttachments(lessonId),
    enabled: authenticated && lesson.isSuccess,
  });
  const navigate = useNavigate();
  const redirectToLogin = useRedirectToLogin();

  const unauthorized = isUnauthorized(lesson.error);

  const location = useMemo(() => {
    const tree = structure.data?.structure;
    return tree === undefined ? null : locateLesson(tree, lessonId);
  }, [structure.data, lessonId]);
  const neighbours = useMemo(() => {
    const tree = structure.data?.structure;
    return tree === undefined ? null : lessonNeighbours(linearizeCourse(tree), lessonId);
  }, [structure.data, lessonId]);
  const transitioning = lesson.isPlaceholderData;

  const lastViewed = useMutation({
    ...actions.updateLastViewed,
    onSettled: (_data, _error, input) => Promise.all([
      queryClient.invalidateQueries(actions.studentProgressInvalidates(input.courseId)),
      queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
    ]),
    meta: { background: true },
  });
  const lastViewedRef = useRef<string | null>(null);
  useEffect(() => {
    const sent = `${courseId}/${lessonId}`;
    if (
      !authenticated ||
      !ownProgress ||
      lastViewedRef.current === sent ||
      !lesson.isSuccess ||
      lesson.isPlaceholderData ||
      structure.isPending ||
      location === null ||
      location.module === null ||
      location.chapter === null ||
      location.row?.accessStatus !== 'fully-accessible'
    ) return;
    lastViewedRef.current = sent;
    lastViewed.mutate({
      courseId,
      lessonId,
      moduleId: location.module.id,
      chapterId: location.chapter.id,
    });
  }, [authenticated, ownProgress, lesson.isSuccess, lesson.isPlaceholderData, structure.isPending, location, courseId, lessonId, lastViewed]);

  const discussionScope = editionNumber === undefined ? lessonId : `${lessonId}/${editionNumber}`;
  const [discussionSearch, setDiscussionSearch] = useState({ scope: discussionScope, term: '' });
  if (discussionSearch.scope !== discussionScope) setDiscussionSearch({ scope: discussionScope, term: '' });
  const discussionSearchTerm = discussionSearch.scope === discussionScope ? discussionSearch.term : '';

  const [continuing, setContinuing] = useState(false);
  const [completionIntent, setCompletionIntent] = useState<'mark' | 'continue' | 'unmark'>('mark');
  const footerBarRef = useRef<HTMLElement | null>(null);

  const [optimisticDone, setOptimisticDone] = useState<{
    lessonId: string;
    done: boolean;
  } | null>(null);
  const [recordedIn, setRecordedIn] = useState<{ lessonId: string; courseId: string } | null>(null);
  const recordedElsewhere = recordedIn !== null && recordedIn.lessonId === lessonId && recordedIn.courseId !== courseId;
  const recordedProgress = useQuery({
    ...actions.studentProgress(recordedIn?.courseId ?? courseId),
    enabled: authenticated && recordedElsewhere,
    meta: { background: true },
  });
  const completedFromServer =
    (progress.data?.progress.completedLessonIds.includes(lessonId) ?? false) ||
    (recordedElsewhere && (recordedProgress.data?.progress.completedLessonIds.includes(lessonId) ?? false));
  const completed = optimisticDone?.lessonId === lessonId
    ? optimisticDone.done
    : completedFromServer;

  const settleCompletion = async (
    written: { courseId: string } | undefined,
    settledLessonId: string,
  ) => {
    await Promise.all([
      queryClient.invalidateQueries(actions.studentCourseInvalidates()),
      queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
      written === undefined || written.courseId === courseId
        ? undefined
        : queryClient.prefetchQuery(actions.studentProgress(written.courseId)),
    ]);
    if (written !== undefined) setRecordedIn({ lessonId: settledLessonId, courseId: written.courseId });
    setOptimisticDone(null);
  };

  const complete = useMutation({
    ...actions.completeLesson,
    onMutate: ({ lessonId: completedLessonId }) =>
      setOptimisticDone({ lessonId: completedLessonId, done: true }),
    onError: () => setOptimisticDone(null),
    onSettled: (data, _error, input) => settleCompletion(data?.progress, input.lessonId),
  });

  const uncomplete = useMutation({
    ...actions.uncompleteLesson,
    onMutate: ({ lessonId: uncompletedLessonId }) =>
      setOptimisticDone({ lessonId: uncompletedLessonId, done: false }),
    onError: () => setOptimisticDone(null),
    onSettled: (data, _error, input) => settleCompletion(data?.progress, input.lessonId),
  });

  const { reset: resetComplete } = complete;
  const { reset: resetUncomplete } = uncomplete;
  useEffect(() => {
    setContinuing(false);
    resetComplete();
    resetUncomplete();
  }, [lessonId, resetComplete, resetUncomplete]);

  useEffect(() => {
    if (unauthorized) void redirectToLogin();
  }, [redirectToLogin, unauthorized]);

  const groups = useMemo(
    () => lesson.data === undefined ? [] : groupLessonBlocks(lesson.data.lesson.contents),
    [lesson.data],
  );
  const headingDocument = useMemo(
    () => lessonHeadingDocument(
      groups.flatMap((group) => group.kind === 'block' && group.block.type === 'html'
        ? [group.block.html]
        : []),
      headingIds,
    ),
    [groups],
  );
  const headingIdKey = headingDocument.headings.map((heading) => heading.id).join('\n');
  const contentMounted = lesson.data !== undefined && !lesson.isPlaceholderData && !(authenticated && tenantSettings.isPending);
  useEffect(() => {
    if (!contentMounted) return;
    let frame: number | undefined;
    const scrollToHash = () => {
      const hash = window.location.hash.slice(1);
      if (!/^[a-z0-9-]{1,80}$/.test(hash)) return;
      const heading = document.getElementById(hash);
      if (heading === null) return;
      heading.dispatchEvent(new Event(LESSON_TEXT_REVEAL_EVENT, { bubbles: true }));
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        heading.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
      });
    };
    scrollToHash();
    window.addEventListener('hashchange', scrollToHash);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener('hashchange', scrollToHash);
    };
  }, [lessonId, editionNumber, headingIdKey, contentMounted]);

  const nextLesson = neighbours?.nextUnlocked ?? null;
  useEffect(() => {
    if (nextLesson !== null) {
      void queryClient.prefetchQuery(actions.studentLesson(nextLesson.lessonId));
    }
  }, [queryClient, nextLesson]);

  if (invalidEdition || lesson.error instanceof ApiError && lesson.error.appError.code === 'not_found') {
    return (
      <MemberSurface
        title={t.lesson.unavailable}
        eyebrow={t.lesson.eyebrow}
        width="wide"
        state={{ kind: 'not-found', title: t.errors.headingNotFound, body: t.errors.messageNotFound }}
      />
    );
  }

  if (lesson.isPending) {
    return <CourseLoading />;
  }

  if (unauthorized) return null;

  if (lesson.isError) {
    if (isForbidden(lesson.error)) {
      if (structure.isError) {
        return (
          <MemberSurface
            title={t.lesson.unavailable}
            eyebrow={t.lesson.eyebrow}
            width="wide"
            state={{ kind: 'error', message: localizeError(structure.error, t), retry: { label: t.common.retry, onRetry: () => void structure.refetch() } }}
          />
        );
      }
      const lockedRow = structure.data?.structure.modules
        .flatMap((module) => module.chapters.flatMap((chapter) => chapter.lessons))
        .find((entry) => entry.lessonId === lessonId);
      return (
        <LockedView
          courseId={courseId}
          lessonName={lockedRow?.name}
          pending={structure.isPending}
          supportUrl={tenantSettings.isPending ? undefined : tenantSettings.data?.settings.supportUrl ?? null}
          supportConfigured={tenantSettings.data?.settings.supportConfigured === true}
          neighbours={neighbours}
          {...(lockedRow?.unlockProductId === undefined
            ? {}
            : { unlockProductId: lockedRow.unlockProductId })}
        />
      );
    }
    return (
      <MemberSurface
          title={t.lesson.unavailable}
        eyebrow={t.lesson.eyebrow}
        width="wide"
        state={{
          kind: 'error',
          message: localizeError(lesson.error, t),
          retry: { label: t.common.retry, onRetry: () => void lesson.refetch() },
        }}
      />
    );
  }

  if (authenticated && tenantSettings.isPending) {
    return <CourseLoading />;
  }

  const videoAutoplay = tenantSettings.data === undefined
    ? false
    : resolveVideoAutoplay(
        tenantSettings.data.settings,
        me.data?.tenant?.videoAutoplay ?? null,
      );
  const hasSideErrors = [tenantSettings, structure, attachments].some((query) => query.isError);
  const completionError = complete.error ?? uncomplete.error;
  const nextHref = nextLesson === null ? null : lessonPath(courseId, nextLesson.lessonId);
  const previousLesson = neighbours?.previous ?? null;
  const nextLockedLesson = nextLesson === null ? neighbours?.next ?? null : null;
  const firstSkipped = neighbours !== null && neighbours.lockedSkipped > 0 ? neighbours.firstUnlockableSkipped ?? neighbours.next : null;
  const completionSlot = nextHref !== null ? 'compact' : nextLockedLesson !== null ? 'wide' : 'fill';
  const atCourseEnd = neighbours !== null && neighbours.next === null;
  const lessonName = transitioning
    ? location?.row?.name ?? lesson.data.lesson.name
    : lesson.data.lesson.name;
  const htmlByGroupIndex = new Map(
    groups
      .flatMap((group, index) => group.kind === 'block' && group.block.type === 'html' ? [index] : [])
      .map((groupIndex, htmlIndex) => [groupIndex, headingDocument.htmlBlocks[htmlIndex]] as const),
  );

  const followRecordedCourse = (recordedCourseId: string) => {
    if (recordedCourseId === courseId) return;
    const search = threadRootPostId === null ? {} : { thread: threadRootPostId };
    void navigate(editionNumber === undefined ? {
      to: '/my/courses/$courseId/lessons/$lessonId',
      params: { courseId: recordedCourseId, lessonId },
      search,
      hash: true,
      replace: true,
    } : {
      to: '/my/courses/$courseId/lessons/$lessonId/editions/$number',
      params: { courseId: recordedCourseId, lessonId, number: editionNumber },
      search,
      hash: true,
      replace: true,
    });
  };

  const markComplete = () => {
    setCompletionIntent('mark');
    uncomplete.reset();
    complete.mutate({ lessonId, courseId }, { onSuccess: (data) => followRecordedCourse(data.progress.courseId) });
  };

  const unmarkComplete = () => {
    setCompletionIntent('unmark');
    complete.reset();
    uncomplete.mutate({ lessonId, courseId });
  };

  const continueToNext = () => {
    setCompletionIntent('continue');
    uncomplete.reset();
    setContinuing(true);
    complete.mutate(
      { lessonId, courseId },
      {
        onSuccess: () => {
          if (nextHref === null) setContinuing(false);
          else void navigate({ to: nextHref });
        },
        onError: () => setContinuing(false),
      },
    );
  };

  const retryCompletion = () => {
    footerBarRef.current?.focus();
    if (completionIntent === 'continue') continueToNext();
    else if (completionIntent === 'unmark') unmarkComplete();
    else markComplete();
  };

  const goToCurrentLesson = () => void navigate({
    to: '/my/courses/$courseId/lessons/$lessonId',
    params: { courseId, lessonId },
    search: threadRootPostId === null ? {} : { thread: threadRootPostId },
  });

  const dismissCompletionError = () => {
    footerBarRef.current?.focus();
    resetComplete();
    resetUncomplete();
  };

  return (
    <MemberSurface
      title={lessonName}
      eyebrow={t.lesson.eyebrow}
      width="wide"
      dense
      actions={<LessonEditionControls lessonId={lessonId} editionNumber={editionNumber} enabled={lesson.isSuccess && !transitioning} onCurrent={goToCurrentLesson} onSelect={(number) => void navigate({
        to: '/my/courses/$courseId/lessons/$lessonId/editions/$number',
        params: { courseId, lessonId, number },
        search: threadRootPostId === null ? {} : { thread: threadRootPostId },
      })} />}
    >
      <Box sx={{ minWidth: 0 }}>
        {transitioning ? (
          <CourseLoadingContent
            label={t.lesson.loading}
            data-testid="lesson-transition-loading"
          />
        ) : (
          <>
        <LessonEditionNotice lessonId={lessonId} editionNumber={editionNumber} enabled={lesson.isSuccess} onCurrent={goToCurrentLesson} />
        {hasSideErrors ? (
          <Stack useFlexGap spacing="0.75rem" sx={{ mb: '1rem' }}>
            {tenantSettings.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(tenantSettings.error, t), retry: { label: t.common.retry, onRetry: () => void tenantSettings.refetch() } }} /> : null}
            {structure.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(structure.error, t), retry: { label: t.common.retry, onRetry: () => void structure.refetch() } }} /> : null}
            {attachments.isError ? <StatusView surface={false} state={{ kind: 'error', message: localizeError(attachments.error, t), retry: { label: t.common.retry, onRetry: () => void attachments.refetch() } }} /> : null}
          </Stack>
        ) : null}
        <Stack component="section" useFlexGap spacing="1.5rem">
          {groups.length === 0 ? (
            <StatusView
              state={{
                kind: 'empty',
                icon: <EmptyLessonIcon />,
                title: t.lesson.noContentTitle,
                body: t.lesson.noContent,
              }}
              data-testid="lesson-empty-state"
            />
          ) : (
            groups.map((group, index) => {
              const html = htmlByGroupIndex.get(index);
              return (
              <Paper
                key={index}
                elevation={1}
                sx={{
                  px: LESSON_CARD_PADDING_X,
                  py: { xs: '1rem', sm: '1.5rem' },
                  mx: LESSON_CARD_OUTDENT_X,
                }}
                data-testid={`lesson-block-${index}`}
                data-block-type={group.kind === 'block' ? group.block.type : group.kind}
              >
                <Eyebrow
                  variant="overline"
                  component="p"
                  sx={group.kind === 'block' && group.block.type === 'html' ? { mb: '0.75rem', ...LESSON_READING_COLUMN_SX } : { mb: '0.75rem' }}
                >
                  {groupLabel(t, group)}
                </Eyebrow>
                <GroupBody group={group} autoplay={videoAutoplay} lessonId={lessonId} authenticated={authenticated} html={html} editionNumber={editionNumber} leading={index === 0} />
              </Paper>
              );
            })
          )}
        </Stack>

        {attachments.isSuccess && attachments.data.attachments.length > 0 ? (
          <SectionCard title={t.lesson.attachmentsHeading} data-testid="lesson-attachments">
            <Stack useFlexGap spacing="0.75rem" sx={{ alignItems: 'flex-start' }}>
              {attachments.data.attachments.map((attachment) => (
                <Button
                  key={attachment.id}
                  component="a"
                  href={attachment.downloadPath}
                  variant="outlined"
                  startIcon={<LinkIcon />}
                >
                  {t.lesson.downloadAttachment({ name: attachment.fileName })}
                </Button>
              ))}
            </Stack>
          </SectionCard>
        ) : null}

        {authenticated && <LessonFooterBar component="footer" ref={footerBarRef} tabIndex={-1} sx={{ mt: '2.5rem' }}>
          {completionError === null ? null : (
            <Alert
              severity="error"
              role="alert"
              data-testid="lesson-completion-error"
              sx={{ mb: '0.5rem' }}
              action={(
                <>
                  <Button
                    color="inherit"
                    size="small"
                    data-testid="lesson-completion-retry"
                    onClick={retryCompletion}
                  >
                    {t.common.retry}
                  </Button>
                  <IconButton
                    color="inherit"
                    size="small"
                    aria-label={t.common.close}
                    data-testid="lesson-completion-close"
                    onClick={dismissCompletionError}
                  >
                    <CloseIcon />
                  </IconButton>
                </>
              )}
            >
              <strong>{t.lesson.completionFailed}</strong>
              <LessonAlertDetail data-testid="lesson-completion-detail"> {localizeError(completionError, t)}</LessonAlertDetail>
            </Alert>
          )}
          {firstSkipped !== null && neighbours !== null ? (
            <MuiLink
              component={Link}
              to={lessonPath(courseId, firstSkipped.lessonId)}
              variant="body2"
              data-testid="locked-lessons-skipped"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', mb: '0.5rem' }}
            >
              <LockedLessonIcon />
              {firstSkipped.unlockable
                ? t.lesson.lockedSkipped({ count: neighbours.lockedSkipped })
                : t.lesson.lockedSkippedNotForSale({ count: neighbours.lockedSkipped })}
            </MuiLink>
          ) : null}
          <Stack
            direction="row"
            useFlexGap
            sx={{ flexWrap: 'wrap', alignItems: 'center', gap: { xs: '0.5rem', md: '0.75rem' }, '& > span > .MuiButton-root': { width: '100%' } }}
          >
            {neighbours !== null && (
              previousLesson === null || previousLesson.locked ? (
                <Tooltip title={previousLesson === null ? t.lesson.firstLesson : t.courseTree.lockedTooltip}>
                  <Box component="span" data-slot="compact">
                    <Button variant="outlined" data-testid="prev-lesson" disabled>
                      <PreviousLessonIcon /><LessonNavLabel>{t.lesson.previousLesson}</LessonNavLabel>
                    </Button>
                  </Box>
                </Tooltip>
              ) : (
                <PreviousLessonLink courseId={courseId} lessonId={previousLesson.lessonId} />
              )
            )}
            {!continuing && !completed && nextLesson !== null && (
              <Button
                component={Link}
                to={lessonPath(courseId, nextLesson.lessonId)}
                variant="outlined"
                data-testid="skip-to-next-lesson"
                data-slot="compact"
                sx={{ display: { xs: 'none', md: 'inline-flex' } }}
              >
                <NextLessonIcon /><LessonNavLabel>{t.lesson.nextLesson}</LessonNavLabel>
              </Button>
            )}
            <Box sx={{ flex: 1, display: { xs: 'none', md: 'block' } }} />
            {!continuing && progress.isSuccess && completed && (
              <>
                <LessonCompletionStatus data-testid="lesson-completed-status">
                  <CompletionMark label={t.lesson.completed} />
                  <LessonNavLabel aria-hidden>{t.lesson.completed}</LessonNavLabel>
                </LessonCompletionStatus>
                <Button
                  variant="text"
                  data-testid="unmark-complete"
                  onClick={unmarkComplete}
                  disabled={uncomplete.isPending}
                  aria-label={t.lesson.unmarkCompleted}
                  data-slot="undo"
                >
                  {t.lesson.undoCompletion}
                </Button>
              </>
            )}
            {!continuing && progress.isSuccess && !completed && (
              <Button
                variant={completionSlot === 'fill' ? 'contained' : 'outlined'}
                data-testid="mark-complete"
                data-slot={completionSlot}
                onClick={markComplete}
                disabled={complete.isPending}
              >
                {completionSlot === 'compact' ? <><MarkCompleteIcon /><LessonNavLabel>{t.lesson.markCompleted}</LessonNavLabel></> : <LessonActionLabel>{t.lesson.markCompleted}</LessonActionLabel>}
              </Button>
            )}
            {continuing ? (
              <Button variant="contained" data-testid="complete-continue" data-slot="primary" disabled>
                <LessonActionLabel>{t.lesson.completing}</LessonActionLabel>
              </Button>
            ) : !completed && nextHref !== null ? (
              <Button
                variant="contained"
                data-testid="complete-continue"
                data-slot="primary"
                onClick={continueToNext}
                disabled={complete.isPending}
              >
                <LessonActionLabel>{t.lesson.completeContinue}</LessonActionLabel>
              </Button>
            ) : null}
            {!continuing && completed && nextLesson !== null && (
              <Button
                component={Link}
                to={lessonPath(courseId, nextLesson.lessonId)}
                variant="contained"
                data-testid="next-lesson"
                data-slot="primary"
                aria-label={t.lesson.next({ name: nextLesson.name })}
              >
                <NextLessonLabel name={nextLesson.name} />
              </Button>
            )}
            {!continuing && nextLockedLesson !== null && (
              <Button
                component={Link}
                to={lessonPath(courseId, nextLockedLesson.lessonId)}
                variant="contained"
                data-testid="next-locked"
                data-slot="primary"
                startIcon={<LockedLessonIcon />}
              >
                <LessonDestinationLabel>{nextLockedLesson.unlockable ? t.lesson.unlockNextLesson : t.lesson.nextLocked}</LessonDestinationLabel>
              </Button>
            )}
            {atCourseEnd && (
              structure.data?.structure.completionStatus === 'fully-completed' ? (
                <Chip data-testid="course-completed" data-slot="status" label={t.lesson.courseCompleted} />
              ) : (
                <Chip variant="outlined" data-testid="course-end" data-slot="status" label={t.lesson.lastLesson} />
              )
            )}
          </Stack>
        </LessonFooterBar>}

        {authenticated && (
          <DiscussionSection
            courseId={courseId}
            lessonId={lessonId}
            editionNumber={editionNumber}
            searchTerm={discussionSearchTerm}
            onSearchTermChange={(term) => setDiscussionSearch({ scope: discussionScope, term })}
            {...(threadRootPostId === null
              ? {}
              : {
                  focusThread: {
                    rootPostId: threadRootPostId,
                    onExit: () =>
                      void navigate(editionNumber === undefined ? {
                        to: '/my/courses/$courseId/lessons/$lessonId',
                        params: { courseId, lessonId },
                        search: {},
                        resetScroll: false,
                      } : {
                        to: '/my/courses/$courseId/lessons/$lessonId/editions/$number',
                        params: { courseId, lessonId, number: editionNumber },
                        search: {},
                        resetScroll: false,
                      }),
                  },
                })}
          />
        )}
          </>
        )}
      </Box>
    </MemberSurface>
  );
};
