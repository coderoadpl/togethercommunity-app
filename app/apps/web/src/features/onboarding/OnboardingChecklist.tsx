import { Alert, Button, IconButton } from '@mui/material';
import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import type { OnboardingStepId } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { StatusView } from '../../components/layout/index.js';
import { localizeError, useTranslations, type Messages } from '../../i18n/index.js';
import { ChecklistDoneLabel, DashboardCard, GettingStartedProgress, GettingStartedSteps, VisuallyHidden } from '../../theme.js';

const CHECK_ICON_PATH = 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z';
const CLOSE_ICON_PATH =
  'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z';

const stepLabel = (steps: Messages['onboarding']['steps'], id: OnboardingStepId): string => {
  switch (id) {
    case 'course_with_lesson':
      return steps.courseWithLesson;
    case 'product_with_price':
      return steps.productWithPrice;
    case 'published_product':
      return steps.publishedProduct;
    case 'first_member':
      return steps.firstMember;
    case 'payments_configured':
      return steps.paymentsConfigured;
  }
};

export const OnboardingChecklist = () => {
  const t = useTranslations();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);
  const onboarding = useQuery(actions.onboarding);
  const dismiss = useMutation({
    ...actions.dismissOnboarding,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.onboardingInvalidates());
    },
  });

  if (onboarding.isPending) return <StatusView state={{ kind: 'loading', label: t.common.loading }} />;
  if (onboarding.isError) {
    return <StatusView state={{ kind: 'error', message: localizeError(onboarding.error, t), retry: { label: t.common.retry, onRetry: () => void onboarding.refetch() } }} />;
  }
  if (onboarding.data.onboarding.dismissed) return null;

  const steps = onboarding.data.onboarding.steps;
  const done = steps.filter((step) => step.done).length;
  const complete = done === steps.length;
  const stepsVisible = !complete || expanded;

  return (
    <DashboardCard component="section" aria-labelledby={titleId} data-testid="onboarding-checklist">
      <div className="DashboardCard-header">
        <h2 id={titleId}>
          {t.onboarding.title}
          <span className="DashboardCard-count">{t.onboarding.count({ done, total: steps.length })}</span>
        </h2>
        <IconButton
          size="small"
          aria-label={t.onboarding.dismiss}
          onClick={() => dismiss.mutate(undefined)}
          disabled={dismiss.isPending}
          data-testid="onboarding-dismiss"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden>
            <path d={CLOSE_ICON_PATH} />
          </svg>
        </IconButton>
      </div>
      <div className="DashboardCard-body">
        <GettingStartedProgress
          variant="determinate"
          value={steps.length === 0 ? 0 : (done / steps.length) * 100}
          aria-label={t.onboarding.progress({ done, total: steps.length })}
        />
        {complete ? (
          <Button
            variant="text"
            size="small"
            aria-expanded={stepsVisible}
            onClick={() => setExpanded((current) => !current)}
            data-testid="onboarding-toggle"
            sx={{ alignSelf: 'flex-start' }}
          >
            {stepsVisible ? t.onboarding.hideSteps : t.onboarding.showSteps}
          </Button>
        ) : null}
        {stepsVisible ? (
          <GettingStartedSteps>
            {steps.map((step) => {
              const label = stepLabel(t.onboarding.steps, step.id);
              return (
                <li key={step.id} data-testid={`onboarding-step-${step.id}`}>
                  <button type="button" className="GettingStarted-step" onClick={() => void navigate({ to: step.target })}>
                    <span className="GettingStarted-mark" data-done={step.done}>
                      {step.done ? (
                        <svg viewBox="0 0 24 24" aria-hidden>
                          <path d={CHECK_ICON_PATH} />
                        </svg>
                      ) : null}
                    </span>
                    <VisuallyHidden>{step.done ? t.onboarding.stepDone : t.onboarding.stepOpen}</VisuallyHidden>
                    {step.done ? <ChecklistDoneLabel>{label}</ChecklistDoneLabel> : <span>{label}</span>}
                  </button>
                </li>
              );
            })}
          </GettingStartedSteps>
        ) : null}
        {dismiss.isError ? <Alert severity="error">{localizeError(dismiss.error, t)}</Alert> : null}
      </div>
    </DashboardCard>
  );
};
