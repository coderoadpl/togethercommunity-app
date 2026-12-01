import { Box, Stack } from '@mui/material';

import {
  lessonContentReview,
  type ChangeProposalOwnerView,
  type CourseSalesAddress,
  type LessonContentEntryView,
  type LessonContentReview,
  type StoredLessonBlockView,
} from '#core/domain/index.js';

import { useTranslations } from '../../../i18n/index.js';
import { Eyebrow, PreWrapText, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffList } from '../FieldDiff.js';
import { lessonContentSentenceText } from './lesson-content-message.js';
import { Isolated } from './proposal-text.js';

export const lessonContentReviewOf = (
  proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'operation'>>,
): LessonContentReview | null =>
  proposal.operation === undefined ? null : lessonContentReview({ operation: proposal.operation, input: proposal.input, effect: proposal.effect });

const Address = ({ address }: { address: CourseSalesAddress }) => {
  const t = useTranslations().changeProposals;
  return (
    <WrapAnywhereText component="p" variant="body2" data-testid="proposal-lesson-content-address">
      <Isolated sentence={(slot) => t.courseContentAddress({ address: slot, site: address.site, written: address.writtenHost })} value={address.address} />
    </WrapAnywhereText>
  );
};

const StoredBlockLine = ({ block, line }: { block: StoredLessonBlockView; line: (kind: string) => string }) => {
  const t = useTranslations().changeProposals;
  return (
    <WrapAnywhereText component="p" variant="body2">
      {line(t.courseContentKind[block.kind])}
      {block.detail === null ? null : <>{': '}<bdi>{block.detail}</bdi></>}
    </WrapAnywhereText>
  );
};

const Entry = ({ entry, position }: { entry: LessonContentEntryView; position: number }) => {
  const t = useTranslations().changeProposals;
  if (entry.kept) {
    return <StoredBlockLine block={entry} line={(kind) => t.courseContentKept({ position, block: entry.position, kind })} />;
  }
  const { block } = entry;
  return (
    <Stack useFlexGap spacing="0.25rem">
      <WrapAnywhereText component="p" variant="body2">{t.courseContentNew({ position, kind: t.courseContentKind[block.kind] })}</WrapAnywhereText>
      {block.kind === 'html' ? (
        <>
          <Box component="pre" sx={{ m: 0, p: '0.5rem', fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', bgcolor: 'action.hover' }} data-testid="proposal-lesson-content-source">
            {block.lines.join('\n')}
          </Box>
          {block.hrefs.length === 0 ? null : (
            <>
              <WrapAnywhereText component="p" variant="body2">{t.courseContentLinks}</WrapAnywhereText>
              {block.hrefs.map((href, index) => <Address key={index} address={href} />)}
            </>
          )}
        </>
      ) : <Address address={block.address} />}
      {block.kind === 'link' && block.description !== null ? (
        <PreWrapText component="p" variant="body2"><Isolated sentence={(description) => t.courseContentDescription({ description })} value={block.description} /></PreWrapText>
      ) : null}
      {block.kind === 'embed' && block.collapsed ? <WrapAnywhereText component="p" variant="body2">{t.courseContentCollapsed}</WrapAnywhereText> : null}
    </Stack>
  );
};

export const ProposedLessonContent = ({ review, labelComponent = null, pending }: {
  review: LessonContentReview;
  labelComponent?: 'h3' | 'h4' | null;
  pending: boolean;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.5rem" data-testid="proposal-lesson-content">
      {labelComponent === null ? null : <Eyebrow variant="overline" component={labelComponent}>{pending ? t.courseReachOnceApproved : t.courseReachStated}</Eyebrow>}
      <FieldDiffList
        items={review.sentences.map((sentence) => ({
          key: sentence.kind,
          content: <WrapAnywhereText component="span" variant="body2" data-testid={`proposal-lesson-content-${sentence.kind}`}>{lessonContentSentenceText(t, sentence)}</WrapAnywhereText>,
        }))}
      />
      <Stack useFlexGap spacing="0.5rem" data-testid="proposal-lesson-content-entries">
        {review.entries.map((entry, index) => <Entry key={index} entry={entry} position={index + 1} />)}
      </Stack>
      {review.leftOut.length === 0 ? null : (
        <Stack useFlexGap spacing="0.25rem" data-testid="proposal-lesson-content-left-out">
          <WrapAnywhereText component="p" variant="body2">{t.courseContentLeftOutHeading}</WrapAnywhereText>
          {review.leftOut.map((block) => <StoredBlockLine key={block.position} block={block} line={(kind) => t.courseContentLeftOut({ block: block.position, kind })} />)}
        </Stack>
      )}
    </Stack>
  );
};
