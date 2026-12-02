ALTER TABLE "sales_links"
  ADD COLUMN "variant_group" text,
  ADD COLUMN "variant_label" text,
  ADD COLUMN "cover_url" text,
  ADD CONSTRAINT "sales_links_variant_pair_check" CHECK (("variant_group" IS NULL) = ("variant_label" IS NULL));
