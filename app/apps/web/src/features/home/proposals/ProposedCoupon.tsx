import { Fragment } from 'react';
import { Alert, Stack } from '@mui/material';

import {
  couponReviewSentences,
  isCouponWarning,
  type ChangeProposalOwnerView,
  type CouponReviewSentence,
  type CouponScopeProduct,
} from '#core/domain/index.js';

import { useLanguage, useTranslations } from '../../../i18n/index.js';
import { formatDateTimeWithUtc, formatHundredths, formatMinorUnitsPrice } from '../../../lib/format.js';
import { Eyebrow, PreWrapText, WrapAnywhereText } from '../../../theme.js';
import { FieldDiffList } from '../FieldDiff.js';
import { COUPON_PRODUCT_SEPARATOR, couponMessage, couponProductMessage, type CouponFormat } from './coupon-message.js';
import { Sentence } from './proposal-text.js';

type CouponFacts = Pick<ChangeProposalOwnerView, 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'operation' | 'scopeProducts'>>;

export const couponSentencesOf = (proposal: CouponFacts): CouponReviewSentence[] | null =>
  proposal.operation === undefined ? null : couponReviewSentences({ operation: proposal.operation, effect: proposal.effect }, proposal.scopeProducts);

const useCouponFormat = (): CouponFormat => {
  const { language } = useLanguage();
  return {
    instant: (value) => formatDateTimeWithUtc(value, language),
    amount: (amountMinor, currency) => formatMinorUnitsPrice(amountMinor, currency, language),
    example: (amountMinor) => formatHundredths(amountMinor, language),
  };
};

const ScopeProducts = ({ products }: { products: readonly CouponScopeProduct[] }) => {
  const t = useTranslations().changeProposals;
  return (
    <>
      {products.map((product, index) => {
        const message = couponProductMessage(t, product);
        return (
          <Fragment key={product.id}>
            {index === 0 ? null : COUPON_PRODUCT_SEPARATOR}
            <Sentence
              text={(title = '', id = '') => message.text(title, id)}
              parts={[<bdi key="title">{message.title}</bdi>, <bdi key="id">{product.id}</bdi>]}
            />
          </Fragment>
        );
      })}
    </>
  );
};

const CouponSentenceText = ({ sentence, format }: { sentence: CouponReviewSentence; format: CouponFormat }) => {
  const message = couponMessage(useTranslations().changeProposals, format, sentence);
  return (
    <Sentence
      text={message.text}
      parts={message.parts.map((part, index) =>
        part.kind === 'code'
          ? <PreWrapText key={index} component="bdi" variant="inherit">{part.value}</PreWrapText>
          : <ScopeProducts key={index} products={part.products} />)}
    />
  );
};

export const CouponSentenceList = ({ sentences, testIdPrefix }: { sentences: readonly CouponReviewSentence[]; testIdPrefix: string }) => {
  const format = useCouponFormat();
  const warnings = sentences.filter(isCouponWarning);
  return (
    <Stack useFlexGap spacing="0.35rem">
      {warnings.length === 0 ? null : (
        <Alert severity="warning" data-testid={`${testIdPrefix}-warnings`}>
          {warnings.map((sentence) => (
            <WrapAnywhereText key={sentence.kind} component="p" variant="body2" data-testid={`${testIdPrefix}-${sentence.kind}`}>
              <CouponSentenceText sentence={sentence} format={format} />
            </WrapAnywhereText>
          ))}
        </Alert>
      )}
      <FieldDiffList
        items={sentences.filter((sentence) => !isCouponWarning(sentence)).map((sentence) => ({
          key: sentence.kind,
          content: (
            <WrapAnywhereText component="span" variant="body2" data-testid={`${testIdPrefix}-${sentence.kind}`}>
              <CouponSentenceText sentence={sentence} format={format} />
            </WrapAnywhereText>
          ),
        }))}
      />
    </Stack>
  );
};

export const CouponRows = ({ sentences, labelComponent, pending }: {
  sentences: readonly CouponReviewSentence[];
  labelComponent: 'h3' | 'h4';
  pending: boolean;
}) => {
  const t = useTranslations().changeProposals;
  return (
    <Stack useFlexGap spacing="0.35rem" data-testid="proposal-coupon">
      <Eyebrow variant="overline" component={labelComponent}>{pending ? t.courseReachOnceApproved : t.courseReachStated}</Eyebrow>
      <CouponSentenceList sentences={sentences} testIdPrefix="proposal-coupon" />
    </Stack>
  );
};
