import { z } from "zod";

// Opt-in beta. Keep disabled until the upload flow is ready for wider use.
export const attachmentBetaEnabled = () => process.env.BENNY_ATTACHMENTS_BETA === "true";
export const isAttachmentTool = (name: string) => ["list_attachment_actions", "prepare_attachment_action"].includes(name);
export const ATTACHMENT_BETA_DISABLED_MESSAGE = "Benny file attachments are temporarily disabled while in beta. Use the destination's regular upload page instead.";

export const attachmentManifestSchema = z.array(z.object({
  id: z.string().uuid(), name: z.string().min(1).max(255),
  size: z.number().int().min(1).max(100_000_000), type: z.string().max(150),
}).strict()).max(5).refine(files => new Set(files.map(f => f.id)).size === files.length, "Duplicate attachment IDs");
export type AgentAttachment = z.infer<typeof attachmentManifestSchema>[number];

export interface AttachmentAction {
  id: string; label: string; description: string; parameters: z.ZodType<Record<string, string>>;
  fileField: string;
  destination: (parameters: Record<string, string>) => { label: string; href: string };
}
// Register the matching authenticated transport in api.js. No destination-specific
// logic belongs in the picker, conversation, or model message payload.
export const ATTACHMENT_ACTIONS: AttachmentAction[] = [{
  id: "project_assets", label: "Upload to Assets",
  description: "Attach files to a project's root Assets folder with team access. Requires permission to add files to that project.",
  parameters: z.object({ projectID: z.string().regex(/^[a-zA-Z0-9_-]{10}$/) }).strict(),
  fileField: "files",
  destination: params => ({ label: `Project ${params.projectID} · root Assets · team access`, href: `/projects/${params.projectID}` }),
}];
export function listAttachmentActions() {
  return ATTACHMENT_ACTIONS.map(action => ({ actionId: action.id, label: action.label,
    description: action.description, parameters: z.toJSONSchema(action.parameters) }));
}
export function resolveAttachmentAction(actionId: string, parameters: unknown) {
  const action = ATTACHMENT_ACTIONS.find(action => action.id === actionId);
  if (!action) throw new Error("No connected file action supports that destination. Do not substitute another destination.");
  return { action, parameters: action.parameters.parse(parameters) };
}
export const prepareAttachmentActionSchema = z.object({
  actionId: z.string().min(1).max(100), parameters: z.record(z.string(), z.string()),
  attachmentIDs: z.array(z.string().uuid()).min(1).max(5),
}).strict();
export interface AttachmentActionRequest {
  actionId: string; parameters: Record<string, string>; label: string;
  destination: { label: string; href: string }; fileField: string; attachments: AgentAttachment[];
}
export function prepareAttachmentAction(input: z.infer<typeof prepareAttachmentActionSchema>, manifest: AgentAttachment[]): AttachmentActionRequest {
  prepareAttachmentActionSchema.parse(input);
  attachmentManifestSchema.parse(manifest);
  const { action, parameters } = resolveAttachmentAction(input.actionId, input.parameters);
  const attachments = [...new Set(input.attachmentIDs)].map(id => {
    const file = manifest.find(f => f.id === id);
    if (!file) throw new Error("That file is not attached to this request. Ask the user to select it again.");
    return file;
  });
  // Labels, links, form fields and transport come from trusted adapters, not the model.
  return { actionId: action.id, parameters, label: action.label,
    destination: action.destination(parameters), fileField: action.fileField, attachments };
}
