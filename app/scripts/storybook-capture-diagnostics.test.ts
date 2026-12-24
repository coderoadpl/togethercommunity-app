import { EventEmitter } from 'node:events';
import { PLAY_FUNCTION_THREW_EXCEPTION, STORY_FINISHED } from 'storybook/internal/core-events';
import { describe, expect, it, vi } from 'vitest';

import { recordStoryPlayOutcome } from '../.storybook/story-play.js';
import { captureDiagnosticFields, requireSuccessfulPlay } from './storybook-capture-diagnostics.js';

describe('Storybook capture diagnostics', () => {
  it('keeps successful captures quiet and records empty fields', () => {
    expect(captureDiagnosticFields({ fixtureErrors: '[]', text: 'Course', pageErrors: [] })).toEqual({
      missingFixtureCalls: [],
      fixtureExpectationIssues: [],
      unreadableFixtureDiagnostics: null,
      errorBoundaryRendered: false,
      pageErrors: [],
      failsGate: false,
      logSuffix: '',
    });
  });

  it('names every silent gate condition in the capture log', () => {
    const result = captureDiagnosticFields({
      fixtureErrors: '["Missing fixture call studentProgress:[\\"course-js\\"] in course"]',
      text: 'Something went wrong!',
      pageErrors: ['First error', 'Second error'],
    });

    expect(result).toEqual({
      missingFixtureCalls: ['Missing fixture call studentProgress:["course-js"] in course'],
      fixtureExpectationIssues: [],
      unreadableFixtureDiagnostics: null,
      errorBoundaryRendered: true,
      pageErrors: ['First error', 'Second error'],
      failsGate: true,
      logSuffix: '; missing fixture calls: ["Missing fixture call studentProgress:[\\"course-js\\"] in course"]; error boundary rendered; page errors: First error; Second error',
    });
  });

  it('separates unexercised fixture expectations from calls the fixture does not hold', () => {
    const result = captureDiagnosticFields({
      fixtureErrors: '["Missing fixture call me:[] in course","Unused fixture expectation studentProgress:[\\"course-js\\"]","No fixture selected"]',
      text: 'Course',
      pageErrors: [],
    });

    expect(result.missingFixtureCalls).toEqual(['Missing fixture call me:[] in course']);
    expect(result.fixtureExpectationIssues).toEqual(['Unused fixture expectation studentProgress:["course-js"]', 'No fixture selected']);
    expect(result.logSuffix).toBe('; missing fixture calls: ["Missing fixture call me:[] in course"]; fixture expectation issues: ["Unused fixture expectation studentProgress:[\\"course-js\\"]","No fixture selected"]');
  });

  it('reports an unreadable dataset value instead of aborting the remaining captures', () => {
    const result = captureDiagnosticFields({ fixtureErrors: '{oops', text: 'Course', pageErrors: [] });

    expect(result.unreadableFixtureDiagnostics).toBe('{oops');
    expect(result.failsGate).toBe(true);
    expect(result.logSuffix).toBe('; unreadable fixture diagnostics: {oops');
  });

  it('handles captures without fixture diagnostics', () => {
    expect(captureDiagnosticFields({ fixtureErrors: undefined, text: 'Component story', pageErrors: [] }).missingFixtureCalls).toEqual([]);
  });
});

describe('Storybook play outcome', () => {
  const storyId = 'panel-storage-wizard-connection--shadcn--desktop';

  const recordedPage = (emitEvents: (events: EventEmitter) => void) => {
    const events = new EventEmitter();
    const dataset: Record<string, string | undefined> = {};
    recordStoryPlayOutcome(events, dataset);
    emitEvents(events);
    const waitForFunction = vi.fn().mockResolvedValue({ jsonValue: () => Promise.resolve(dataset['storyPlay']) });
    return { waitForFunction };
  };

  it('accepts a story that finished without a play error', async () => {
    const page = recordedPage((events) => events.emit(STORY_FINISHED, { storyId, status: 'success', reporters: [] }));

    await expect(requireSuccessfulPlay(page, storyId)).resolves.toBeUndefined();
  });

  it('names the story and the error when play threw, even though the story finished afterwards', async () => {
    const page = recordedPage((events) => {
      events.emit(PLAY_FUNCTION_THREW_EXCEPTION, {
        name: 'TestingLibraryElementError',
        message: 'Unable to find an element by: [data-testid="storage-provider-minio"]\n\nIgnored nodes: comments, script, style\n<body>\n  <div />\n</body>',
      });
      events.emit(STORY_FINISHED, { storyId, status: 'success', reporters: [] });
    });

    await expect(requireSuccessfulPlay(page, storyId)).rejects.toThrow(new Error(
      `Story ${storyId} play function failed: TestingLibraryElementError: Unable to find an element by: [data-testid="storage-provider-minio"]`,
    ));
  });

  it('logs a multi-line assertion error as one bounded line without terminal colours', async () => {
    const page = recordedPage((events) => events.emit(PLAY_FUNCTION_THREW_EXCEPTION, {
      name: 'Error',
      message: `\u001b[2mexpect(\u001b[22melement\u001b[2m).toBeVisible()\u001b[22m\n\nReceived element is not visible:\n  ${'x'.repeat(1000)}`,
    }));

    const failure = await requireSuccessfulPlay(page, storyId).catch((error: unknown) => String(error));

    expect(failure).toContain('Error: expect(element).toBeVisible() Received element is not visible: xxx');
    expect(failure).not.toContain('\n');
    expect(failure?.length).toBeLessThan(700);
  });

  it('fails a story that never finishes instead of capturing it', async () => {
    const page = { waitForFunction: vi.fn().mockRejectedValue(new Error('Timeout 40000ms exceeded.')) };

    await expect(requireSuccessfulPlay(page, storyId)).rejects.toThrow(
      `Story ${storyId} did not finish rendering and playing: Error: Timeout 40000ms exceeded.`,
    );
    expect(page.waitForFunction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), undefined, { timeout: 40_000 });
  });
});
