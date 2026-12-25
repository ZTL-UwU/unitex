ALTER TABLE "invitation" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ALTER COLUMN "role" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_project_and_role" CHECK (("invitation"."project_id" is null) = ("invitation"."role" is null));