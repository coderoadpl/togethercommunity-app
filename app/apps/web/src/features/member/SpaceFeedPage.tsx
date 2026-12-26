import { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, Link as MuiLink, Stack } from '@mui/material';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { ApiError } from '#core/client/index.js';
import type { ReactionEmoji, ReactionSummary, SpaceFeedItem } from '#core/domain/index.js';

import { translateDeletedContent } from '../../i18n/deleted-content.js';
import { actions } from '../../api.js';
import { SectionCard, StatusView } from '../../components/layout/index.js';
import { localizeError, useLanguage, useTranslations } from '../../i18n/index.js';
import { LiveAnnouncer } from '../../components/ui/LiveAnnouncer.js';
import { PostContent } from '../../components/ui/PostContent.js';
import { formatRelativeTime } from '../../lib/format.js';
import { useRedirectToLogin } from './use-login-redirect.js';
import {
  AuthorChip,
  DeletedPostText,
  DiscussionThread,
  PostAuthorName,
  PostBody,
  PostMetaButton,
  PostMetaText,
} from '../../theme.js';
import { EmptyFeedIcon } from './community-icons.js';
import { LiveNowBanner } from './events/LiveNowBanner.js';
import { SpaceEventsSection } from './events/SpaceEventsSection.js';
import { UserAvatar } from '../../components/ui/UserAvatar.js';
import { MemberSurface } from './MemberSurface.js';
import { PublicSpaceFeedPage } from './PublicSpaceFeedPage.js';
import { feedPostDomId, keepFirstFeedPage, mergeSpaceFeedPages, type SpaceFeedPages } from './space-feed-pages.js';
import { LockedSpaceCard, SpaceVisibilityChip } from './SpaceCards.js';
import { PostComposer } from './ThreadDiscussion.js';
import { DeletePostDialog } from './DeletePostDialog.js';
import { usePostMutations } from './usePostMutations.js';
import { TombstonePostMenu } from './TombstonePostMenu.js';
import { FeedPostMenu } from './FeedPostMenu.js';
import { ReactionBar } from './ReactionBar.js';
import { useImpersonation, useViewerKind } from './viewer.js';

const isUnauthorized = (error: Error | null) =>
  error instanceof ApiError && error.appError.code === 'unauthorized';

const FeedPost = ({
  spaceId,
  item,
  focusTargetId,
  reactions,
  onToggle,
  busy,
  canPin,
  writeDisabled,
  pinBusy,
  onPin,
}: {
  spaceId: string;
  item: SpaceFeedItem;
  focusTargetId?: string;
  reactions: ReactionSummary[];
  onToggle: (postId: string, emoji: ReactionEmoji, reacted: boolean) => void;
  busy: boolean;
  canPin: boolean;
  writeDisabled: boolean;
  pinBusy: boolean;
  onPin: (postId: string, pinned: boolean) => void;
}) => {
  const t = useTranslations();
  const { language } = useLanguage();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { update, remove } = usePostMutations();
  const mutationError = update.error ?? remove.error;
  const deleted = item.deletedAt !== null;
  const postPath = `/community/${encodeURIComponent(spaceId)}/posts/${encodeURIComponent(item.id)}`;
  return (
    <DiscussionThread
      sx={{ p: '1rem 1.25rem' }}
      data-testid={`feed-post-${item.id}`}
      {...(focusTargetId === undefined ? {} : { id: focusTargetId, tabIndex: -1 })}
    >
      <Stack useFlexGap sx={{ rowGap: '0.6rem' }}>
        <Box>
          <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: '0.6rem', flexWrap: 'wrap' }}>
            <UserAvatar name={translateDeletedContent(item.authorDisplay, t)} imageUrl={item.authorAvatarUrl} size="sm" />
            <PostAuthorName component="span">{translateDeletedContent(item.authorDisplay, t)}</PostAuthorName>
            {item.authorIsStaff && <AuthorChip data-testid={`author-chip-${item.id}`}>{t.discussion.authorChip}</AuthorChip>}
            {item.pinnedAt !== null ? (
              <Chip
                size="small"
                label={item.authorIsStaff ? t.community.announcementChip : t.community.pinnedChip}
              />
            ) : null}
            <PostMetaText component="time" dateTime={item.createdAt}>
              {formatRelativeTime(item.createdAt, language)}
            </PostMetaText>
          </Stack>

          {deleted ? (
            <DeletedPostText variant="body2" component="p" sx={{ mt: '0.75rem' }} data-testid={`deleted-post-${item.id}`}>
              {item.deletedBy === 'moderator' ? t.discussion.moderatorDeletedPost : t.discussion.deletedPost}
            </DeletedPostText>
          ) : editing ? (
            <Box sx={{ mt: '0.75rem' }}>
              <PostComposer
                label={t.discussion.editLabel}
                submitLabel={t.common.save}
                pendingLabel={t.discussion.saving}
                initialValue={item.body}
                initialFormat={item.bodyFormat}
                focusOnMount
                busy={update.isPending}
                disabled={writeDisabled}
                onSubmit={(body, bodyFormat) => update.mutate({ id: item.id, body, bodyFormat }, { onSuccess: () => setEditing(false) })}
                onCancel={() => setEditing(false)}
                testId={`edit-composer-${item.id}`}
              />
            </Box>
          ) : (
            <PostContent html={item.bodyHtml} format={item.bodyFormat} sx={{ mt: '0.75rem' }} data-testid={`post-body-${item.id}`} />
          )}
        </Box>

        {!deleted && (
          <ReactionBar
            postId={item.id}
            reactions={reactions}
            testIdPrefix="reaction"
            busy={busy}
            onToggle={(emoji, reacted) => onToggle(item.id, emoji, reacted)}
          />
        )}

        <Stack
          direction="row"
          useFlexGap
          sx={{
            alignItems: 'baseline',
            columnGap: '0.75rem',
            rowGap: '0.25rem',
            flexWrap: 'wrap',
          }}
        >
          <PostMetaText component="span" data-testid={`reply-count-${item.id}`}>
            {t.discussion.replyCount({ count: item.replyCount })}
          </PostMetaText>
          <MuiLink component={Link} to={postPath} data-testid={`open-thread-${item.id}`}>
            {t.community.openThread}
          </MuiLink>
          {canPin && !deleted ? (
            <PostMetaButton
              size="small"
              variant="text"
              disabled={pinBusy}
              onClick={() => onPin(item.id, item.pinnedAt === null)}
            >
              {item.pinnedAt === null ? t.community.pin : t.community.unpin}
            </PostMetaButton>
          ) : null}
          {deleted ? (canPin ? <TombstonePostMenu postId={item.id} writeDisabled={writeDisabled} /> : null) : <FeedPostMenu
            postId={item.id}
            postPath={postPath}
            canContactAuthor={!item.isOwn && !deleted}
            canEdit={item.isOwn && !deleted}
            canDelete={(item.isOwn || canPin) && !deleted}
            writeDisabled={writeDisabled}
            onEdit={() => setEditing(true)}
            onDelete={() => setDeleting(true)}
          />}
        </Stack>
        {mutationError !== null ? <Alert severity="error">{localizeError(mutationError, t)}</Alert> : null}
      </Stack>
      {deleting ? (
        <DeletePostDialog
          pending={remove.isPending}
          onClose={() => setDeleting(false)}
          onConfirm={() => remove.mutate({ id: item.id }, { onSuccess: () => setDeleting(false) })}
        />
      ) : null}
    </DiscussionThread>
  );
};

export const SpaceFeedPage = ({ spaceId }: { spaceId: string }) => {
  const t = useTranslations();
  const viewer = useViewerKind();

  if (viewer === 'pending') {
    return (
      <MemberSurface
        title={t.community.heading}
        eyebrow={t.community.feedEyebrow}
        width="wide"
        state={{ kind: 'loading', label: t.community.loadingFeed }}
      />
    );
  }

  return viewer === 'anonymous' ? (
    <PublicSpaceFeedPage spaceId={spaceId} />
  ) : (
    <MemberSpaceFeedPage spaceId={spaceId} />
  );
};

const MemberSpaceFeedPage = ({ spaceId }: { spaceId: string }) => {
  const t = useTranslations();
  const redirectToLogin = useRedirectToLogin();
  const queryClient = useQueryClient();

  const spaces = useQuery(actions.spaces);
  const navigation = useQuery(actions.memberNavigation);
  const me = useQuery(actions.me);
  const feed = useInfiniteQuery(actions.spaceFeedPages(spaceId));
  useEffect(
    () => () => {
      queryClient.setQueryData<SpaceFeedPages>(actions.spaceFeedPages(spaceId).queryKey, keepFirstFeedPage);
    },
    [queryClient, spaceId],
  );
  const feedData = feed.data === undefined ? undefined : mergeSpaceFeedPages(feed.data.pages);
  const banned = me.data?.tenant?.banned === true;
  const impersonating = useImpersonation() !== null;
  const ownVisit = me.data !== undefined && me.data.impersonation === null;

  const [followOverride, setFollowOverride] = useState<boolean | null>(null);
  const [reactionOverrides, setReactionOverrides] = useState<Record<string, ReactionSummary[]>>({});
  const [loadedMore, setLoadedMore] = useState<{ count: number; firstPostId: string | undefined } | null>(null);
  useEffect(() => {
    if (loadedMore?.firstPostId === undefined) return;
    document.getElementById(feedPostDomId(loadedMore.firstPostId))?.focus();
  }, [loadedMore]);

  const { mutate: markSeen } = useMutation({
    ...actions.markSpaceSeen,
    onError: (error) => console.warn('Failed to mark space seen', error),
    onSettled: () => queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
  });
  const invalidateSpaces = async () => {
    await Promise.all([
      queryClient.invalidateQueries(actions.spacesInvalidates()),
      queryClient.invalidateQueries(actions.memberHomeFeedInvalidates()),
    ]);
    markSeen({ spaceId });
  };
  const settleFollow = async () => {
    await Promise.all([
      queryClient.invalidateQueries(actions.spacesInvalidates()),
      queryClient.invalidateQueries(actions.memberNavigationInvalidates()),
    ]);
  };
  const create = useMutation({ ...actions.createPost, onSettled: invalidateSpaces });
  const follow = useMutation({ ...actions.followSpace, onSettled: settleFollow });
  const unfollow = useMutation({ ...actions.unfollowSpace, onSettled: settleFollow });
  const react = useMutation(actions.reactToPost);
  const unreact = useMutation(actions.unreactToPost);
  const pin = useMutation({
    ...actions.pinPost,
    onSuccess: () => void feed.refetch(),
  });

  const unauthorized = isUnauthorized(spaces.error) || isUnauthorized(feed.error);
  useEffect(() => {
    if (unauthorized) void redirectToLogin();
  }, [redirectToLogin, unauthorized]);

  const feedReadable = feedData !== undefined;
  useEffect(() => {
    if (feedReadable && ownVisit) markSeen({ spaceId });
  }, [feedReadable, ownVisit, markSeen, spaceId]);

  if (spaces.isPending) {
    return (
      <MemberSurface
        title={t.community.heading}
        eyebrow={t.community.feedEyebrow}
        width="wide"
        state={{ kind: 'loading', label: t.community.loadingFeed }}
      />
    );
  }

  if (unauthorized) return null;

  if (spaces.isError) {
    return (
      <MemberSurface
        title={t.community.heading}
        eyebrow={t.community.feedEyebrow}
        width="wide"
        state={{ kind: 'error', message: localizeError(spaces.error, t), retry: { label: t.common.retry, onRetry: () => void spaces.refetch() } }}
      />
    );
  }

  const space = spaces.data.spaces.find((candidate) => candidate.id === spaceId);

  if (space === undefined && navigation.isPending) {
    return (
      <MemberSurface
        title={t.community.heading}
        eyebrow={t.community.feedEyebrow}
        width="wide"
        state={{ kind: 'loading', label: t.community.loadingFeed }}
      />
    );
  }

  const locked = navigation.data?.navigation.lockedSpaces.find((candidate) => candidate.id === spaceId);

  if (space === undefined && locked !== undefined) {
    return (
      <MemberSurface title={locked.name} eyebrow={t.community.feedEyebrow} width="wide">
        <Box data-testid="locked-space-view">
          <LockedSpaceCard space={locked} />
        </Box>
      </MemberSurface>
    );
  }

  if (space === undefined) {
    return (
      <MemberSurface
        title={t.community.heading}
        eyebrow={t.community.feedEyebrow}
        width="wide"
        state={{
          kind: 'not-found',
          title: t.community.spaceNotFoundTitle,
          body: t.community.spaceNotFoundBody,
          action: <MuiLink component={Link} to="/community">{t.community.backToSpaces}</MuiLink>,
        }}
      />
    );
  }

  const isFollowing = followOverride ?? space.isFollowing;
  const toggleFollow = () => {
    if (isFollowing) {
      setFollowOverride(false);
      unfollow.mutate({ spaceId }, { onError: () => setFollowOverride(null) });
    } else {
      setFollowOverride(true);
      follow.mutate({ spaceId }, { onError: () => setFollowOverride(null) });
    }
  };

  const reactionBusy = react.isPending || unreact.isPending;
  const toggleReaction = (postId: string, emoji: ReactionEmoji, reacted: boolean) => {
    const onSuccess = (data: { postId: string; reactions: ReactionSummary[] }) =>
      setReactionOverrides((previous) => ({ ...previous, [postId]: data.reactions }));
    if (reacted) unreact.mutate({ postId, emoji }, { onSuccess });
    else react.mutate({ postId, emoji }, { onSuccess });
  };

  const rail = (
    <>
      <SectionCard title={t.community.aboutHeading} data-testid="space-about">
        <PostBody variant="body2" component="p" color="text.secondary">
          {space.description ?? t.community.noDescription}
        </PostBody>
        <SpaceVisibilityChip space={space} />
        <Box>
          <Button
            variant={isFollowing ? 'outlined' : 'contained'}
            aria-pressed={isFollowing}
            data-testid="space-follow-toggle"
            onClick={toggleFollow}
          >
            {isFollowing ? t.community.unfollow : t.community.follow}
          </Button>
        </Box>
      </SectionCard>
      <SpaceEventsSection spaceId={spaceId} />
    </>
  );

  const items = feedData?.items ?? [];
  const pinned = feedData?.pinned ?? [];
  const loadingMore = feed.isFetchingNextPage;
  const loadMore = async () => {
    if (loadingMore) return;
    const shownPostIds = new Set(items.map((item) => item.id));
    setLoadedMore(null);
    const next = await feed.fetchNextPage();
    if (!next.isSuccess) return;
    const added = (mergeSpaceFeedPages(next.data.pages)?.items ?? []).filter((item) => !shownPostIds.has(item.id));
    setLoadedMore({ count: added.length, firstPostId: added[0]?.id });
  };
  const canPin =
    me.data !== undefined && me.data.tenant !== null && me.data.tenant.staffRole !== null;

  return (
    <MemberSurface
      title={space.name}
      eyebrow={t.community.feedEyebrow}
      width="wide"
      rail={rail}
      mobileRail="after"
    >
      <Stack useFlexGap sx={{ rowGap: '1.5rem' }}>
        <LiveNowBanner spaceId={spaceId} />
        <PostComposer
          label={t.community.composerLabel}
          placeholder={t.community.composerPlaceholder}
          submitLabel={t.community.post}
          pendingLabel={t.community.posting}
          busy={create.isPending}
          disabled={banned}
          surface
          onSubmit={(body, bodyFormat, reset) =>
            create.mutate({ contextKind: 'space', contextId: spaceId, body, bodyFormat }, { onSuccess: () => reset() })
          }
          testId="space-composer"
        />

        {create.isError ? <Alert severity="error">{create.error instanceof ApiError && create.error.appError.code === 'rate_limited' ? t.community.postTooFast : localizeError(create.error, t)}</Alert> : null}
        {pin.isError ? <Alert severity="error">{localizeError(pin.error, t)}</Alert> : null}
        {follow.isError || unfollow.isError ? <Alert severity="error">{localizeError(follow.error ?? unfollow.error, t)}</Alert> : null}
        {react.isError || unreact.isError ? <Alert severity="error">{localizeError(react.error ?? unreact.error, t)}</Alert> : null}
        {me.isError ? (
          <StatusView surface={false} state={{ kind: 'error', message: localizeError(me.error, t), retry: { label: t.common.retry, onRetry: () => void me.refetch() } }} />
        ) : null}

        {feedData === undefined ? (
          feed.isError ? (
            <StatusView
              surface={false}
              state={{
                kind: 'error',
                message: localizeError(feed.error, t),
                retry: { label: t.discussion.retry, onRetry: () => void feed.refetch() },
              }}
            />
          ) : (
            <StatusView surface={false} state={{ kind: 'loading', label: t.community.loadingFeed }} />
          )
        ) : items.length === 0 && pinned.length === 0 ? (
          <StatusView
            state={{
              kind: 'empty',
              icon: <EmptyFeedIcon />,
              title: impersonating ? t.community.emptyFeedReadOnly : t.community.emptyFeed,
            }}
            data-testid="feed-empty-state"
          />
        ) : (
          <Stack useFlexGap sx={{ rowGap: '1rem' }}>
            {pinned.length > 0 ? <Chip label={t.community.pinnedHeading} /> : null}
            {pinned.map((item) => (
              <FeedPost
                key={`pinned-${item.id}`}
                spaceId={spaceId}
                item={item}
                reactions={reactionOverrides[item.id] ?? item.reactions}
                onToggle={toggleReaction}
                busy={reactionBusy}
                canPin={canPin}
                writeDisabled={banned || impersonating}
                pinBusy={pin.isPending}
                onPin={(postId, nextPinned) => pin.mutate({ postId, pinned: nextPinned })}
              />
            ))}
            {items.map((item) => (
              <FeedPost
                key={item.id}
                spaceId={spaceId}
                item={item}
                focusTargetId={feedPostDomId(item.id)}
                reactions={reactionOverrides[item.id] ?? item.reactions}
                onToggle={toggleReaction}
                busy={reactionBusy}
                canPin={canPin}
                writeDisabled={banned || impersonating}
                pinBusy={pin.isPending}
                onPin={(postId, nextPinned) => pin.mutate({ postId, pinned: nextPinned })}
              />
            ))}
            {feed.isFetchNextPageError ? (
              <Alert severity="error" data-testid="space-feed-load-more-error">{t.discussion.loadMoreFailed}</Alert>
            ) : null}
            {feed.hasNextPage ? (
              <Box>
                <Button
                  variant="outlined"
                  data-testid="space-feed-load-more"
                  aria-busy={loadingMore}
                  aria-disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? t.discussion.loadingMore : t.discussion.loadMore}
                </Button>
              </Box>
            ) : null}
            <LiveAnnouncer
              message={loadedMore === null ? '' : t.discussion.loadedMorePosts({ count: loadedMore.count })}
              data-testid="space-feed-announcement"
            />
          </Stack>
        )}
      </Stack>
    </MemberSurface>
  );
};
