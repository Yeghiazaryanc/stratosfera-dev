import { z } from 'zod';
import type { LlmToolDefinition, LlmToolResult, LlmToolset } from '../ai/llm-provider';
import type { BookingToolset } from '../bookings/booking-tools';

export const HANDOFF_TOOL_NAME = 'request_human_handoff';

export const HANDOFF_TOOL_DEFINITION: LlmToolDefinition = {
  name: HANDOFF_TOOL_NAME,
  description:
    'Hand the conversation over to a human team member. Call it ONLY when the customer explicitly asks for a human / manager / administrator / operator, or is clearly upset and wants to complain. After calling it, tell the customer a team member will reply here shortly.',
  parameters: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        description: 'Short reason, e.g. "customer asked for a manager".',
        maxLength: 200,
      },
    },
    required: ['reason'],
    additionalProperties: false,
  },
};

const HandoffArgsSchema = z.object({ reason: z.string().trim().min(1).max(200) });

/** Records the AI's handoff request; the caller flips the conversation to HUMAN after the turn. */
export interface HandoffToolset extends LlmToolset {
  requested(): { reason: string } | null;
}

export function createHandoffToolset(): HandoffToolset {
  let request: { reason: string } | null = null;
  return {
    definitions: [HANDOFF_TOOL_DEFINITION],
    execute(name, rawArgs): Promise<LlmToolResult> {
      if (name !== HANDOFF_TOOL_NAME) {
        return Promise.resolve({
          ok: false,
          code: 'UNKNOWN_TOOL',
          message: `Unknown tool ${name}`,
        });
      }
      const parsed = HandoffArgsSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return Promise.resolve({
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message: 'reason: required short text',
        });
      }
      request = { reason: parsed.data.reason };
      return Promise.resolve({ ok: true, data: { status: 'handoff_requested' } });
    },
    requested: () => request,
  };
}

/** Booking tools + the handoff tool as one toolset (booking telemetry preserved). */
export function combineToolsets(booking: BookingToolset, handoff: HandoffToolset): BookingToolset {
  const handoffNames = new Set(handoff.definitions.map((d) => d.name));
  return {
    definitions: [...booking.definitions, ...handoff.definitions],
    execute: (name, rawArgs) =>
      handoffNames.has(name) ? handoff.execute(name, rawArgs) : booking.execute(name, rawArgs),
    lastAction: () => booking.lastAction(),
  };
}
