import { z } from 'zod';

export const uuid = z.string().uuid();
export const agentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
// Display data never becomes shell or AppleScript source. Reject terminal controls and bidi overrides.
export const label = (max: number) => z.string().min(1).max(max).refine(
  s => !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s), 'Control characters are not allowed',
);
export const direction = z.enum(['auto', 'horizontal', 'vertical']);
export const finalStatus = z.enum(['completed', 'failed', 'cancelled']);
export const schemas = {
  openWorkspace: z.strictObject({ workspaceName: label(120).optional(), reuseWorkspaceId: uuid.optional() }),
  openAgent: z.strictObject({
    workspaceId: uuid, agentId, agentName: label(120), taskDescription: label(500).optional(),
    splitDirection: direction.default('auto'), parentAgentId: agentId.optional(),
  }),
  closeAgent: z.strictObject({
    workspaceId: uuid, agentId, exitCode: z.number().int().min(-2147483648).max(2147483647).optional(),
    status: finalStatus, delayMs: z.number().int().min(0).max(30000).default(0),
  }),
  list: z.strictObject({}),
  closeWorkspace: z.strictObject({ workspaceId: uuid }),
};
export type OpenAgent = z.infer<typeof schemas.openAgent>;
export type CloseAgent = z.infer<typeof schemas.closeAgent>;
export type Direction = 'horizontal' | 'vertical';
