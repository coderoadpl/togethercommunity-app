ALTER TABLE "tenants" ADD COLUMN "shipx_locker_sending_method" text DEFAULT 'parcel_locker' NOT NULL
  CONSTRAINT "tenants_shipx_locker_sending_method_check" CHECK ("shipx_locker_sending_method" IN ('parcel_locker', 'dispatch_order', 'pop'));
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "shipx_courier_sending_method" text
  CONSTRAINT "tenants_shipx_courier_sending_method_check" CHECK ("shipx_courier_sending_method" IN ('dispatch_order', 'pop'));
