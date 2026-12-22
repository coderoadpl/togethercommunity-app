import { err, ok, type AppError, type SesSendFailure } from '#core/domain/index.js';
import type { EmailPort, SesMarketingSender } from '#core/server/index.js';

const devFailure = (error: AppError): SesSendFailure => {
  if (error.code === 'rate_limited') return { kind: 'throttled', scope: 'rate', detail: error.message };
  if (error.code === 'validation') return { kind: 'rejected', detail: error.message };
  return { kind: 'ambiguous', cause: 'unknown', detail: error.message };
};

export const createDevMarketingSender = (email: EmailPort): SesMarketingSender => ({
  send: async (input) => {
    const messageId = `dev-${crypto.randomUUID()}`;
    const sent = await email.send({
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
      headers: { ...input.headers, 'Reply-To': input.replyTo ?? input.from.address },
      messageId,
    });
    return sent.ok ? ok({ messageId }) : err(devFailure(sent.error));
  },
});
