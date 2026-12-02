CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"plan_id" text NOT NULL,
	"months" integer NOT NULL,
	"subtotal_usd_cents" integer NOT NULL,
	"discount_usd_cents" integer NOT NULL,
	"subtotal_egp" integer,
	"discount_egp" integer,
	"final_egp" integer,
	"status" text DEFAULT 'reserved' NOT NULL,
	"payment_id" uuid,
	"plan_request_id" uuid,
	"expires_at" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_redemptions_status_check" CHECK ("coupon_redemptions"."status" in ('reserved', 'redeemed', 'released'))
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"description" text,
	"discount_type" text NOT NULL,
	"discount_basis" integer NOT NULL,
	"allowed_plans" text[] DEFAULT '{}'::text[] NOT NULL,
	"min_months" integer DEFAULT 1 NOT NULL,
	"max_redemptions" integer,
	"max_per_workspace" integer DEFAULT 1,
	"first_purchase_only" boolean DEFAULT false NOT NULL,
	"allow_on_sale" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_discount_type_check" CHECK ("coupons"."discount_type" in ('percent', 'fixed_usd')),
	CONSTRAINT "coupons_discount_basis_check" CHECK ("coupons"."discount_basis" > 0)
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "subtotal_cents" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "discount_cents" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "plan_requests" ADD COLUMN "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "plan_requests" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "plan_requests" ADD COLUMN "coupon_discount_usd_cents" integer;--> statement-breakpoint
ALTER TABLE "plan_requests" ADD COLUMN "coupon_discount_egp" integer;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_plan_request_id_plan_requests_id_fk" FOREIGN KEY ("plan_request_id") REFERENCES "public"."plan_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coupon_redemptions_coupon_id_status_index" ON "coupon_redemptions" USING btree ("coupon_id","status");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_workspace_id_coupon_id_index" ON "coupon_redemptions" USING btree ("workspace_id","coupon_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_payment_id_index" ON "coupon_redemptions" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_plan_request_id_index" ON "coupon_redemptions" USING btree ("plan_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_code_idx" ON "coupons" USING btree ("code");--> statement-breakpoint
CREATE INDEX "coupons_enabled_created_at_index" ON "coupons" USING btree ("enabled","created_at");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_requests" ADD CONSTRAINT "plan_requests_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;