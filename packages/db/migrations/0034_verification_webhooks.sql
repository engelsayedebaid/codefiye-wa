ALTER TABLE "whatsapp_verification_settings" ADD COLUMN "webhook_url" text;--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD COLUMN "webhook_secret" text;--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD COLUMN "webhook_last_status" integer;--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD COLUMN "webhook_last_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD COLUMN "webhook_last_error" text;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD COLUMN "webhook_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD COLUMN "webhook_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD COLUMN "webhook_delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD COLUMN "webhook_last_error" text;--> statement-breakpoint
CREATE INDEX "whatsapp_verifications_webhook_next_at_index" ON "whatsapp_verifications" USING btree ("webhook_next_at");