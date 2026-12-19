import type { McpHub, McpServerSpec, SessionMcpServer } from '@unagent/contracts';
import type { Scope } from '@unagent/kernel';
import { createMcpHub, SETTINGS_OWNER, syncMcpTools, type McpHubOptions } from '@unagent/plugin-mcp-client';
import { applyEnvOverrides, loadSettings } from './settings.ts';

/** Owner tag for ephemeral MCP servers attached directly to one session via RPC. */
export const SESSION_MCP_OWNER = 'session';

/**
 * Connects per-session host-supplied MCP servers in a dedicated hub bound to
 * `scope`, syncs their tools into the session's private tool registry, and
 * tears down both tool registrations and server connections when the session
 * scope disposes. Never touches `settings.toml` or other sessions.
 */
export const attachSessionMcpServers = async (
  scope: Scope,
  home: string,
  servers: readonly SessionMcpServer[],
  hubOptions?: Omit<McpHubOptions, 'home'>,
): Promise<void> => {
  if (servers.length === 0) return;
  const hub = createMcpHub({ home, ...hubOptions });
  const sync = syncMcpTools(hub, scope.get('tools'));
  scope.defer(async () => {
    sync.dispose();
    await hub.close();
  });
  const specs: McpServerSpec[] = servers.map(({ name, config }) => ({
    name,
    owner: SESSION_MCP_OWNER,
    config,
  }));
  await hub.setServers(SESSION_MCP_OWNER, specs);
};

/**
 * Builds the per-session MCP hook for the daemon.
 *
 * Connections stay daemon-shared: the root mcp-client hub owns one connection
 * (stdio subprocess / HTTP client) per server, so identical settings across
 * sessions do not spawn duplicate processes. What is per-session is the tool
 * catalog: `syncMcpTools` registers `<server>.<tool>` into the session's
 * private tool layer and is disposed with the scope, so one session's tool
 * registrations never mutate another's table.
 *
 * Each new session re-reads settings.toml and reconciles the shared hub's
 * `settings` owner, which is how a newly installed MCP server reaches a fresh
 * session without a daemon restart. Reconciliation is serialized and skipped
 * when the spec set is unchanged.
 */
export const createSessionMcpHook = (settingsFile: string) => {
  let chain: Promise<void> = Promise.resolve();
  let lastFingerprint: string | undefined;

  const reconcile = (hub: McpHub): Promise<void> => {
    const run = chain.then(async () => {
      const loaded = await loadSettings(settingsFile);
      if (loaded.status === 'created') return;
      const settings = applyEnvOverrides(loaded.settings, process.env);
      const specs: McpServerSpec[] = (settings.mcp ?? []).map((entry) => ({
        name: entry.name,
        owner: SETTINGS_OWNER,
        config: entry.config,
      }));
      const fingerprint = JSON.stringify(specs);
      if (fingerprint === lastFingerprint) return;
      // setServers validates the whole set before mutating, so a bad edit here
      // leaves the previous connections intact.
      await hub.setServers(SETTINGS_OWNER, specs);
      lastFingerprint = fingerprint;
    });
    // A failed reconcile must not break the chain for later sessions.
    chain = run.catch((error: unknown) => {
      console.warn(`unagent-daemon: MCP settings refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return run.catch(() => undefined);
  };

  return async (scope: Scope): Promise<void> => {
    const hub = scope.tryGet('mcp');
    if (hub === undefined) return;
    // Reconcile in the background: a slow/hanging stdio server must never hold
    // up session creation (the root plugin uses the same fire-and-forget rule).
    // The session's tool sync subscribes to hub changes and picks tools up as
    // servers connect.
    void reconcile(hub);
    const sync = syncMcpTools(hub, scope.get('tools'));
    scope.defer(() => sync.dispose());
  };
};
