CREATE TABLE "document_part" (
	"project_id" uuid NOT NULL,
	"kind" "document_kind" NOT NULL,
	"seq" bigint NOT NULL,
	"index" integer NOT NULL,
	"first" bigint NOT NULL,
	"start_at" timestamp (3) with time zone NOT NULL,
	"end_at" timestamp (3) with time zone NOT NULL,
	"user_id" uuid,
	"update" "bytea" NOT NULL,
	CONSTRAINT "document_part_project_id_kind_seq_index_pk" PRIMARY KEY("project_id","kind","seq","index")
);
--> statement-breakpoint
CREATE TABLE "document_version" (
	"project_id" uuid NOT NULL,
	"kind" "document_kind" NOT NULL,
	"id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"created_by" uuid,
	CONSTRAINT "document_version_project_id_kind_id_pk" PRIMARY KEY("project_id","kind","id")
);
--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "complete_since" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_update" ADD COLUMN "at" timestamp (3) with time zone;--> statement-breakpoint
-- Nobody knows when the edits from before were made, but none is newer than this.
UPDATE "document_update" SET "at" = "project"."updated_at" FROM "project" WHERE "project"."id" = "document_update"."project_id";--> statement-breakpoint
ALTER TABLE "document_update" ALTER COLUMN "at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "document_update" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "left_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "left_seq" bigint;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "last_visit_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "project_member" ADD COLUMN "last_visit_seq" bigint;--> statement-breakpoint
ALTER TABLE "document_part" ADD CONSTRAINT "document_part_project_id_kind_document_project_id_kind_fk" FOREIGN KEY ("project_id","kind") REFERENCES "public"."document"("project_id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_version" ADD CONSTRAINT "document_version_project_id_kind_document_project_id_kind_fk" FOREIGN KEY ("project_id","kind") REFERENCES "public"."document"("project_id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- The history of a project from before begins with what is merged already. The
-- updates after that are still in "document_update".
INSERT INTO "document_part" ("project_id", "kind", "seq", "index", "first", "start_at", "end_at", "user_id", "update")
SELECT "document"."project_id", "document"."kind", "merged"."seq", 0, 1, "project"."created_at", greatest("project"."created_at", "project"."updated_at"), null, "document"."state"
FROM "document"
JOIN "project" ON "project"."id" = "document"."project_id"
CROSS JOIN LATERAL (
	SELECT coalesce(min("document_update"."seq") - 1, "document"."seq") AS "seq"
	FROM "document_update"
	WHERE "document_update"."project_id" = "document"."project_id" AND "document_update"."kind" = "document"."kind"
) AS "merged"
WHERE "document"."state" IS NOT NULL;--> statement-breakpoint
-- Nothing is known about what came before the history.
UPDATE "document" SET "complete_since" = "seq";