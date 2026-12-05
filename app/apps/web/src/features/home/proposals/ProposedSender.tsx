import { Alert, Stack, Typography } from '@mui/material';

import {
  SHIPX_SENDER_EFFECT_FIELDS,
  shipxSenderReview,
  type ShipxSenderFieldChange,
  type ShipxSenderReview,
  type ShipxSenderReviewRow,
} from '#core/client/index.js';
import type { ChangeProposalOwnerView } from '#core/domain/index.js';

import { useTranslations } from '../../../i18n/index.js';
import { FinePrint, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffEmpty, FieldDiffRow, FieldDiffText } from '../FieldDiff.js';
import { Sentence } from './proposal-text.js';

type SenderFacts = Pick<ChangeProposalOwnerView, 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'operation'>>;

type SenderMark = ShipxSenderFieldChange | 'replaced';

export const senderReviewOf = (proposal: SenderFacts): ShipxSenderReview | null =>
  proposal.operation === undefined ? null : shipxSenderReview({ operation: proposal.operation, input: proposal.input, effect: proposal.effect });

export const isSenderEffectField = (field: string): boolean => SHIPX_SENDER_EFFECT_FIELDS.includes(field);

const markOf = (review: ShipxSenderReview, row: ShipxSenderReviewRow): SenderMark =>
  review.storedUnreadable ? 'replaced' : row.change;

const SenderValue = ({ row, side, unreadable }: { row: ShipxSenderReviewRow; side: 'before' | 'after'; unreadable: boolean }) => {
  const t = useTranslations().changeProposals;
  const value = side === 'before' ? row.before : row.after;
  if (value !== null) return <FieldDiffText breakAnywhere><bdi>{value}</bdi></FieldDiffText>;
  if (side === 'before' && unreadable) return <FieldDiffEmpty>{t.senderUnreadableValue}</FieldDiffEmpty>;
  return <FieldDiffEmpty>{row.field === 'company' ? t.senderNoCompany : t.emptyValue}</FieldDiffEmpty>;
};

export const SenderReviewRows = ({
  review,
  labelComponent,
  pending,
}: {
  review: ShipxSenderReview;
  labelComponent: 'h3' | 'h4';
  pending: boolean;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-sender-review">
      {review.storedUnreadable ? (
        <Alert severity="warning" data-testid="proposal-sender-unreadable">
          {pending ? t.senderUnreadablePending : t.senderUnreadableDecided}
        </Alert>
      ) : null}
      {review.rows.map((row) => {
        const mark = markOf(review, row);
        return (
          <FieldDiffRow
            key={row.field}
            label={t.senderFieldHeading({ field: t.senderField[row.field], change: t.senderChange[mark] })}
            labelComponent={labelComponent}
            changed={mark !== 'unchanged'}
            data-testid={`proposal-sender-${row.field}`}
            columns={[
              { label: t.columnNow, value: <SenderValue row={row} side="before" unreadable={review.storedUnreadable} /> },
              { label: t.columnAfter, value: <SenderValue row={row} side="after" unreadable={review.storedUnreadable} /> },
            ]}
          />
        );
      })}
      <FinePrint component="p">{t.senderSharedNote}</FinePrint>
    </Stack>
  );
};

export const SenderApprovalText = ({ review, conditional = false }: { review: ShipxSenderReview; conditional?: boolean }) => {
  const t = useTranslations().changeProposals;
  const sender = review.proposed;
  if (sender === null) return <>{conditional ? t.approveGroupSenderRemove : t.approveSenderRemove}</>;
  if (review.storedBefore !== 'readable') {
    const build = review.storedUnreadable ? t.approveSenderReplaceUnreadable : t.approveSenderSet;
    const hasCompany = sender.company !== null;
    return (
      <Sentence
        text={(name, company, email, phone, street, building, postCode, city) =>
          build({ name, company: hasCompany ? company : null, email, phone, street, building, postCode, city, conditional })}
        parts={[
          <bdi key="name">{sender.name}</bdi>,
          <bdi key="company">{sender.company}</bdi>,
          <bdi key="email">{sender.email}</bdi>,
          <bdi key="phone">{sender.phone}</bdi>,
          <bdi key="street">{sender.street}</bdi>,
          <bdi key="building">{sender.buildingNumber}</bdi>,
          <bdi key="postCode">{sender.postCode}</bdi>,
          <bdi key="city">{sender.city}</bdi>,
        ]}
      />
    );
  }
  const fields = review.rows.filter((row) => row.change !== 'unchanged').map((row) => t.senderField[row.field]);
  if (fields.length === 0) return <>{t.approveSenderNoVisibleChange}</>;
  return <>{t.approveSenderChange({ fields: fields.join(', '), conditional })}</>;
};

export const ApprovalSenderNote = ({ proposals, conditional = false }: { proposals: readonly SenderFacts[]; conditional?: boolean }) => {
  const t = useTranslations().changeProposals;
  const reviews = proposals.flatMap((proposal) => {
    const review = senderReviewOf(proposal);
    return review === null ? [] : [review];
  });
  if (reviews.length === 0) return null;
  const removal = reviews.every((review) => review.proposed === null);
  return (
    <Typography variant="body2" data-testid="proposal-approve-sender-note">
      {conditional ? t.approveGroupSenderCutover({ removal }) : removal ? t.approveSenderRemoveCutover : t.approveSenderCutover}
    </Typography>
  );
};

export const GroupSenderSentences = ({ items, conditional = false }: {
  items: readonly (SenderFacts & Pick<ChangeProposalOwnerView, 'id'>)[];
  conditional?: boolean;
}) => (
  <>
    {items.flatMap((item) => {
      const review = senderReviewOf(item);
      return review === null ? [] : [
        <WrapAnywhereText key={item.id} variant="body2" data-testid={`proposal-approve-sender-${item.id}`}>
          <SenderApprovalText review={review} conditional={conditional} />
        </WrapAnywhereText>,
      ];
    })}
    <ApprovalSenderNote proposals={items} conditional={conditional} />
  </>
);
