import type { McpServerConfig } from './mcp.ts';

/** Ephemeral system-prompt customization supplied by an embedding host for one session launch. */
export interface SessionSystemPrompt {
  /** Replace the base system prompt (plugin prompt sections still append). */
  replace?: string;
  /** Additional sections appended after the base or replaced prompt, in order. */
  append?: readonly string[];
}

/** One session-scoped MCP server supplied by an embedding host (never persisted in session logs). */
export interface SessionMcpServer {
  name: string;
  config: McpServerConfig;
}

/**
 * Ephemeral host-supplied options applied when creating or cold-resuming a session.
 *
 * These options are intentionally not persisted into `session/created` so
 * transient host instructions and per-launch MCP credentials stay out of
 * session logs; embedding hosts re-supply them on resume.
 */
export interface SessionHostOptions {
  systemPrompt?: SessionSystemPrompt;
  mcpServers?: readonly SessionMcpServer[];
  /** Extra absolute skill root directories exposed only to this session. */
  skillDirs?: readonly string[];
}
