/**
 * Tool definitions and call shapes a recipe hands the harness. Pi sends them on DeepSeek's Chat Completions API.
 * A loop never packs past turns into one user message.
 */

export type AgentSchema = { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties?: false };
/**
 * A client tool. A strict tool's arguments always match its schema, so every object in it is closed. A tool taking a
 * whole document is left open: the document grammar is larger than a strict schema may be, and the harness checks it.
 */
export type AgentClientTool = { name: string; description: string; strict?: true; input_schema: AgentSchema };

/** Tool calls one reply may make that the harness runs; the rest are answered "not run". */
export const CALLS_PER_TURN = 4;
