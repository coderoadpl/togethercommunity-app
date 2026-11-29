ALTER TABLE "tenants" ADD COLUMN "shipx_locker_sending_method" text DEFAULT 'parcel_locker' NOT NULL
  CONSTRAINT "tenants_shipx_locker_sending_method_check" CHECK ("shipx_locker_sending_method" IN ('parcel_locker', 'pop', 'dispatch_order'));
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "shipx_courier_sending_method" text DEFAULT 'pop' NOT NULL
  CONSTRAINT "tenants_shipx_courier_sending_method_check" CHECK ("shipx_courier_sending_method" IN ('pop', 'dispatch_order'));
