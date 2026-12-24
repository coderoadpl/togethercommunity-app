import { PLAY_FUNCTION_THREW_EXCEPTION, STORY_FINISHED } from 'storybook/internal/core-events';
import { z } from 'zod';

export const storyInteractionWaitMs = 20_000;

export const storyPlayOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('finished') }),
  z.object({ status: z.literal('failed'), name: z.string(), message: z.string() }),
]);

type StoryPlayOutcome = z.infer<typeof storyPlayOutcomeSchema>;

interface StoryEventSource {
  on: (event: string, listener: (payload: { name: string; message: string }) => void) => unknown;
}

export const recordStoryPlayOutcome = (events: StoryEventSource, dataset: Record<string, string | undefined>): void => {
  const record = (outcome: StoryPlayOutcome): void => { dataset['storyPlay'] = JSON.stringify(outcome); };
  events.on(PLAY_FUNCTION_THREW_EXCEPTION, ({ name, message }) => record({ status: 'failed', name, message }));
  events.on(STORY_FINISHED, () => {
    if (dataset['storyPlay'] === undefined) record({ status: 'finished' });
  });
};
