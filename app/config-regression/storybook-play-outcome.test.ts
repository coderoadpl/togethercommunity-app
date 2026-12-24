import { EventEmitter } from 'node:events';
import { PLAY_FUNCTION_THREW_EXCEPTION, STORY_FINISHED } from 'storybook/internal/core-events';
import { describe, expect, it } from 'vitest';

import { recordStoryPlayOutcome } from '../.storybook/story-play.js';
import { storyPlayOutcomeSchema } from '../scripts/story-play-outcome.js';

const finishedStory = { storyId: 'panel-storage-wizard-connection--shadcn--desktop', status: 'success', reporters: [] };

const recordedOutcome = (emitEvents: (events: EventEmitter) => void) => {
  const events = new EventEmitter();
  const dataset: Record<string, string | undefined> = {};
  recordStoryPlayOutcome(events, dataset);
  emitEvents(events);
  const recorded = dataset['storyPlay'];
  return recorded === undefined ? undefined : storyPlayOutcomeSchema.parse(JSON.parse(recorded));
};

describe('Storybook play outcome recording', () => {
  it('records nothing before the story ends', () => {
    expect(recordedOutcome(() => undefined)).toBeUndefined();
  });

  it('records a story that finished without a play error', () => {
    expect(recordedOutcome((events) => events.emit(STORY_FINISHED, finishedStory))).toEqual({ status: 'finished' });
  });

  it('keeps the play error when Storybook reports the story as finished afterwards', () => {
    const outcome = recordedOutcome((events) => {
      events.emit(PLAY_FUNCTION_THREW_EXCEPTION, { name: 'TestingLibraryElementError', message: 'Unable to find an element' });
      events.emit(STORY_FINISHED, finishedStory);
    });

    expect(outcome).toEqual({ status: 'failed', name: 'TestingLibraryElementError', message: 'Unable to find an element' });
  });
});
