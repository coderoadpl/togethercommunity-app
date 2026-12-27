-- Review: additive-safe. Nullable metadata only; no default, backfill, constraint or index changes.
ALTER TABLE "email_outbox" ADD COLUMN "had_ambiguous_send" boolean;
