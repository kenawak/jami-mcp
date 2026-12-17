import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { fail } from './format.js';

export const Confirm = z
	.boolean()
	.optional()
	.describe(
		"Set to true only after the user has approved this exact action. Needed when the client can't show a confirmation prompt (always the case over HTTP); clients that can show one still ask the user."
	);

/**
 * Get the user's OK before an action that can't be taken back. Clients that
 * support elicitation ask the user directly, and `confirm` doesn't skip that.
 * Every other client must call again with `confirm: true` once the user has
 * approved. That includes all of them over stateless HTTP: each request gets a
 * fresh server that never saw the client's capabilities, with no session to
 * ask over.
 *
 * Returns the result to send back when the action must not run yet, or
 * `undefined` to go ahead.
 */
export async function confirmWithUser(
	server: McpServer,
	ask: { tool: string; confirmed: boolean | undefined; question: string; label: string; declined: string }
): Promise<CallToolResult | undefined> {
	if (server.server.getClientCapabilities()?.elicitation) {
		const answer = await server.server.elicitInput({
			message: ask.question,
			requestedSchema: {
				type: 'object',
				properties: {
					confirm: { type: 'boolean', title: ask.label, default: false }
				},
				required: ['confirm']
			}
		});
		return answer.action === 'accept' && answer.content?.confirm === true ? undefined : fail(ask.declined);
	}
	if (ask.confirmed === true) return undefined;
	return fail(
		`Not done yet: this needs the user's OK. ${ask.question} Ask the user, and once they approve, call ${ask.tool} again with the same arguments plus confirm: true.`
	);
}
