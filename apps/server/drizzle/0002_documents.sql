CREATE TYPE "public"."document_kind" AS ENUM('source');--> statement-breakpoint
CREATE TABLE "document" (
	"project_id" uuid NOT NULL,
	"kind" "document_kind" NOT NULL,
	"seq" bigint NOT NULL,
	"state" "bytea",
	CONSTRAINT "document_project_id_kind_pk" PRIMARY KEY("project_id","kind")
);
--> statement-breakpoint
CREATE TABLE "document_update" (
	"project_id" uuid NOT NULL,
	"kind" "document_kind" NOT NULL,
	"seq" bigint NOT NULL,
	"update" "bytea" NOT NULL,
	CONSTRAINT "document_update_project_id_kind_seq_pk" PRIMARY KEY("project_id","kind","seq")
);
--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_update" ADD CONSTRAINT "document_update_project_id_kind_document_project_id_kind_fk" FOREIGN KEY ("project_id","kind") REFERENCES "public"."document"("project_id","kind") ON DELETE cascade ON UPDATE no action;