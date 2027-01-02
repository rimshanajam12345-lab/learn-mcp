import { z } from "zod";
import { Id, type TenantContext } from "./context.ts";

/**
 * What every queue message, Workflow run, task and event carries from step 12 on: whose work
 * it is, and which request started it.
 *
 * The role is left out on purpose. Background work can run long after the request, and the
 * person may have been removed or demoted since, so the handler looks the role up again right
 * before it changes anything. Strict, so nobody can slip a role in.
 */
export const TenantEnvelope = z.object({ orgId: Id, userId: Id, requestId: z.uuid() }).strict();
export type TenantEnvelope = z.infer<typeof TenantEnvelope>;

export function envelopeOf({ orgId, userId, requestId }: TenantContext): TenantEnvelope {
	return { orgId, userId, requestId };
}
