CREATE TABLE "whatsapp_verification_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"receiver_session_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"ttl_seconds" integer DEFAULT 900 NOT NULL,
	"reply_on_unresolved" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"requested_phone_number" text,
	"verified_phone_number" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"receiver_session_id" uuid,
	"session_id" uuid,
	"consumed_message_id" bigint,
	"failure_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_verifications_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD CONSTRAINT "whatsapp_verification_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_verification_settings" ADD CONSTRAINT "whatsapp_verification_settings_receiver_session_id_sessions_id_fk" FOREIGN KEY ("receiver_session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD CONSTRAINT "whatsapp_verifications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD CONSTRAINT "whatsapp_verifications_receiver_session_id_sessions_id_fk" FOREIGN KEY ("receiver_session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_verifications" ADD CONSTRAINT "whatsapp_verifications_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_verifications_workspace_id_created_at_index" ON "whatsapp_verifications" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_verifications_workspace_id_status_expires_at_index" ON "whatsapp_verifications" USING btree ("workspace_id","status","expires_at");--> statement-breakpoint
CREATE INDEX "whatsapp_verifications_status_expires_at_index" ON "whatsapp_verifications" USING btree ("status","expires_at");
