CREATE TABLE "service_heartbeats" (
	"name" text PRIMARY KEY NOT NULL,
	"beat_at" timestamp with time zone NOT NULL,
	"build_sha" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
