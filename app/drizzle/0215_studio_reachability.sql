ALTER TABLE "surface_assignments" ADD COLUMN "reachable" boolean;
--> statement-breakpoint
ALTER TABLE "surface_assignments" ADD COLUMN "reachability_checked_at" timestamptz;
