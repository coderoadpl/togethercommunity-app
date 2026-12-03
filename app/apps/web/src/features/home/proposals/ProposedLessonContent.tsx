import { Stack } from '@mui/material';

import {
  lessonContentReview,
  lessonHtmlAddressMark,
  lessonHtmlAddressNumber,
  lessonHtmlTextLine,
  visibleUntrustedText,
  type ChangeProposalOwnerView,
  type CourseSalesAddress,
  type LessonContentEntryView,
  type LessonContentReview,
  type LessonHtmlTextLine,
  type StoredLessonBlockView,
} from '#core/domain/index.js';

import { useTranslations } from '../../../i18n/index.js';
import { Eyebrow, PreWrapText, ProposedSourceText, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffList } from '../FieldDiff.js';
import { lessonContentSentenceText } from './lesson-content-message.js';
import { Isolated, Sentence } from './proposal-text.js';

export const lessonContentReviewOf = (
  proposal: Pick<ChangeProposalOwnerView, 'effect' | 'input'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'lessonHtmlTexts'>>,
): LessonContentReview | null =>
  proposal.operation === undefined || proposal.target === undefined
    ? null
    : lessonContentReview({
      operation: proposal.operation,
      target: proposal.target,
      input: proposal.input,
      effect: proposal.effect,
      lessonHtmlTexts: proposal.lessonHtmlTexts,
    });

const Address = ({ address, mark = null }: { address: CourseSalesAddress; mark?: string | null }) => {
  const t = useTranslations().changeProposals;
  return (
    <WrapAnywhereText component="p" variant="body2" data-testid="proposal-lesson-content-address">
      {mark === null ? null : `${mark} `}
      <Sentence
        text={(stored = '', site = '', written = '') => t.courseContentAddress({
          address: stored,
          site: address.site === null ? null : site,
          written: address.writtenHost === null ? null : written,
        })}
        parts={[<bdi key="address">{address.address}</bdi>, <bdi key="site">{address.site ?? ''}</bdi>, <bdi key="written">{address.writtenHost ?? ''}</bdi>]}
      />
    </WrapAnywhereText>
  );
};

const StoredBlockLine = ({ block, line }: { block: StoredLessonBlockView; line: (kind: string) => string }) => {
  const t = useTranslations().changeProposals;
  return (
    <PreWrapText component="p" variant="body2">
      {line(t.courseContentKind[block.kind])}
      {block.detail === null ? null : <>{': '}<bdi>{block.detail}</bdi></>}
    </PreWrapText>
  );
};

const HtmlText = ({ text }: { text: LessonHtmlTextLine[] | null }) => {
  const t = useTranslations().changeProposals;
  if (text === null) {
    return <WrapAnywhereText component="p" variant="body2" data-testid="proposal-lesson-content-text-unavailable">{t.courseContentTextUnavailable}</WrapAnywhereText>;
  }
  return (
    <>
      <WrapAnywhereText component="p" variant="body2">{t.courseContentTextIntro}</WrapAnywhereText>
      {text.length === 0 ? (
        <WrapAnywhereText component="p" variant="body2" data-testid="proposal-lesson-content-text-empty">{t.courseContentTextEmpty}</WrapAnywhereText>
      ) : (
        <PreWrapText component="pre" variant="body2" data-testid="proposal-lesson-content-text">
          {text.map((line) => visibleUntrustedText(lessonHtmlTextLine(line, t.courseContentTextMarker))).join('\n')}
        </PreWrapText>
      )}
    </>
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
          <HtmlText text={block.text} />
          <ProposedSourceText component="pre" data-testid="proposal-lesson-content-source">
            {block.lines.join('\n')}
          </ProposedSourceText>
          {block.hrefs.length === 0 ? null : (
            <>
              <WrapAnywhereText component="p" variant="body2">{t.courseContentLinks}</WrapAnywhereText>
              {block.hrefs.map((href, index) => (
                <Address key={index} address={href} mark={block.text === null ? null : lessonHtmlAddressMark(lessonHtmlAddressNumber(index))} />
              ))}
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
