import { z } from 'zod';

export const storyInteractionWaitMs = 20_000;

export const storyPlayOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('finished') }),
  z.object({ status: z.literal('failed'), name: z.string(), message: z.string() }),
]);

export type StoryPlayOutcome = z.infer<typeof storyPlayOutcomeSchema>;
