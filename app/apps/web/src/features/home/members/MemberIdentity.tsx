import type { MemberWithProductIds } from '#core/domain/index.js';

import { useTranslations, type Messages } from '../../../i18n/index.js';
import { InitialsAvatar, StatusPill, type StatusTone } from '../../../theme.js';

type MemberName = Pick<MemberWithProductIds, 'id' | 'displayName' | 'email'>;

const initials = (member: MemberName): string => {
  const words = (member.displayName ?? '').trim().split(/\s+/).filter((word) => word.length > 0);
  const letters = words.length > 0 ? words.slice(0, 2).map((word) => word.charAt(0)) : [member.email.charAt(0)];
  return letters.join('').toLocaleUpperCase();
};

const hue = (memberId: string): number => [...memberId].reduce((sum, char) => sum + char.charCodeAt(0), 0);

export const MemberAvatar = ({ member, large = false }: { member: MemberName; large?: boolean }) => (
  <InitialsAvatar hue={hue(member.id)} large={large} aria-hidden>{initials(member)}</InitialsAvatar>
);

const memberStatus = (t: Messages, member: MemberWithProductIds): { label: string; tone: StatusTone; testId?: string } => {
  if (member.deletedAt !== null) return { label: t.members.deletedBadge, tone: 'neutral', testId: 'member-deleted-badge' };
  if (member.bannedAt !== null) return { label: t.members.bannedBadge, tone: 'negative', testId: 'member-banned-badge' };
  if (member.activeProductIds.length > 0) return { label: t.members.active, tone: 'positive' };
  if (member.productIds.length > 0) return { label: t.members.expired, tone: 'warning' };
  return { label: t.members.noAccess, tone: 'neutral' };
};

export const MemberStatusPill = ({ member }: { member: MemberWithProductIds }) => {
  const t = useTranslations();
  const status = memberStatus(t, member);
  return <StatusPill tone={status.tone} data-testid={status.testId}>{status.label}</StatusPill>;
};
