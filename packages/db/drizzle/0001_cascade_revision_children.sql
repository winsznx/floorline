ALTER TABLE "acknowledgements" DROP CONSTRAINT "acknowledgements_task_id_revision_task_revisions_task_id_revision_fk";
--> statement-breakpoint
ALTER TABLE "task_updates" DROP CONSTRAINT "task_updates_task_id_revision_task_revisions_task_id_revision_fk";
--> statement-breakpoint
ALTER TABLE "acknowledgements" ADD CONSTRAINT "acknowledgements_task_id_revision_task_revisions_task_id_revision_fk" FOREIGN KEY ("task_id","revision") REFERENCES "public"."task_revisions"("task_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_updates" ADD CONSTRAINT "task_updates_task_id_revision_task_revisions_task_id_revision_fk" FOREIGN KEY ("task_id","revision") REFERENCES "public"."task_revisions"("task_id","revision") ON DELETE cascade ON UPDATE no action;