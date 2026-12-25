CREATE TABLE "project_version" (
	"project_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "project_version_project_id_id_pk" PRIMARY KEY("project_id","id")
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "is_upload" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_version" ADD CONSTRAINT "project_version_project_id_state_project_file_project_id_hash_fk" FOREIGN KEY ("project_id","state") REFERENCES "public"."project_file"("project_id","hash") ON DELETE cascade ON UPDATE no action;