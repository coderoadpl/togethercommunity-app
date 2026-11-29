const { setTimeout: delay } = process.getBuiltinModule('node:timers/promises');

export const waitForTestCondition = async (
  signal: AbortSignal,
  condition: () => boolean | Promise<boolean>,
): Promise<void> => {
  for (;;) {
    signal.throwIfAborted();
    const ready = await condition();
    signal.throwIfAborted();
    if (ready) return;
    await delay(25, undefined, { signal });
  }
};
