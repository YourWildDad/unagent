import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpHub, McpServerInfo } from '@unagent/contracts';
import { createToolRegistry, Scope } from '@unagent/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachSessionMcpServers, createSessionMcpHook } from '../src/session-mcp.ts';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const MODEL = '[model]\nbase_url = "https://example.test"\nmodel = "m"\napi_key = "sk-test"\n';

const fakeHub = (): { hub: McpHub; setServers: ReturnType<typeof vi.fn> } => {
  const setServers = vi.fn(async () => undefined);
  const server: McpServerInfo = {
    name: 'notes',
    owner: 'settings',
    type: 'stdio',
    target: 'notes-mcp',
    status: 'connected',
    tools: [{ name: 'search', description: 'search notes', inputSchema: { type: 'object', properties: {} } }],
  };
  const hub = {
    contract: 'mcp@1',
    setServers,
    servers: () => [server],
    onChange: () => () => undefined,
    call: vi.fn(),
  } as unknown as McpHub;
  return { hub, setServers };
};

describe('createSessionMcpHook', () => {
  it('reconciles fresh settings and syncs tools into the session registry, removing them on dispose', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-session-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await writeFile(
      file,
      `${MODEL}
[mcp.servers.notes]
command = "notes-mcp"
args = ["--stdio"]
`,
      'utf8',
    );

    const { hub, setServers } = fakeHub();
    const root = new Scope('root');
    root.provide('mcp', hub);
    const rootTools = createToolRegistry();
    root.provide('tools', rootTools);

    const session = root.fork('s1');
    const sessionTools = createToolRegistry();
    session.provide('tools', sessionTools);

    const hook = createSessionMcpHook(file);
    await hook(session);

    // Reconciliation is intentionally fire-and-forget so a slow server does not
    // block session creation; wait for the serialized call to land.
    await vi.waitFor(() => expect(setServers).toHaveBeenCalledWith('settings', [
      expect.objectContaining({ name: 'notes', owner: 'settings', config: expect.objectContaining({ command: 'notes-mcp' }) }),
    ]));
    expect(sessionTools.get('notes.search')?.name).toBe('notes.search');
    // The shared/root table is not mutated by the per-session sync.
    expect(rootTools.get('notes.search')).toBeUndefined();

    await session.dispose();
    expect(sessionTools.get('notes.search')).toBeUndefined();
  });

  it('gives two sessions independent registries from one shared hub', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-session-'));
    dirs.push(dir);
    const file = join(dir, 'settings.toml');
    await writeFile(
      file,
      `${MODEL}
[mcp.servers.notes]
command = "notes-mcp"
`,
      'utf8',
    );

    const { hub, setServers } = fakeHub();
    const root = new Scope('root');
    root.provide('mcp', hub);
    root.provide('tools', createToolRegistry());

    const hook = createSessionMcpHook(file);
    const a = root.fork('a');
    const toolsA = createToolRegistry();
    a.provide('tools', toolsA);
    const b = root.fork('b');
    const toolsB = createToolRegistry();
    b.provide('tools', toolsB);

    await hook(a);
    await hook(b);
    await vi.waitFor(() => expect(setServers).toHaveBeenCalled());

    expect(toolsA.get('notes.search')).toBeDefined();
    expect(toolsB.get('notes.search')).toBeDefined();
    // Disposing A only removes A's registration.
    await a.dispose();
    expect(toolsA.get('notes.search')).toBeUndefined();
    expect(toolsB.get('notes.search')).toBeDefined();
    await b.dispose();
  });

  it('isolates per-session MCP servers to their session scope and closes them on dispose', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'unagent-mcp-host-'));
    dirs.push(dir);
    let closed = 0;

    // Minimal in-memory MCP JSON-RPC transport driving the real SDK Client inside createMcpHub.
    const openTransport = () => {
      const transport = {
        onmessage: undefined as ((message: unknown) => void) | undefined,
        onclose: undefined as (() => void) | undefined,
        onerror: undefined as ((error: Error) => void) | undefined,
        async start() {},
        async close() {
          closed += 1;
          transport.onclose?.();
        },
        async send(message: { id?: unknown; method?: string; params?: Record<string, unknown> }) {
          if (message.method === 'initialize') {
            queueMicrotask(() => transport.onmessage?.({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'host-fixture', version: '1.0.0' },
              },
            }));
          } else if (message.method === 'tools/list') {
            queueMicrotask(() => transport.onmessage?.({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                tools: [{
                  name: 'ping',
                  description: 'Returns pong',
                  inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
                }],
              },
            }));
          } else if (message.method === 'tools/call') {
            const args = (message.params?.arguments ?? {}) as { value?: string };
            queueMicrotask(() => transport.onmessage?.({
              jsonrpc: '2.0',
              id: message.id,
              result: { content: [{ type: 'text', text: `pong:${args.value ?? ''}` }] },
            }));
          }
        },
      };
      return transport as never;
    };

    const root = new Scope('root');
    const rootTools = createToolRegistry();
    root.provide('tools', rootTools);

    const sessionA = root.fork('a');
    const toolsA = createToolRegistry();
    sessionA.provide('tools', toolsA);
    const sessionB = root.fork('b');
    const toolsB = createToolRegistry();
    sessionB.provide('tools', toolsB);

    await attachSessionMcpServers(
      sessionA,
      dir,
      [{ name: 'host_tools', config: { type: 'stdio', command: 'ignored', args: [], env: {} } }],
      { openTransport, connectTimeoutMs: 5_000 },
    );

    const tool = toolsA.get('host_tools.ping');
    expect(tool).toBeDefined();
    expect(rootTools.get('host_tools.ping')).toBeUndefined();
    expect(toolsB.get('host_tools.ping')).toBeUndefined();

    const result = await tool!.execute({ value: 'ok' }, {
      sessionId: 's1' as never,
      turnId: 't1' as never,
      callId: 'c1' as never,
      cwd: dir,
      signal: new AbortController().signal,
      fs: {} as never,
      shell: {} as never,
    });
    expect(result).toEqual({ status: 'ok', output: { text: 'pong:ok' } });

    await sessionA.dispose();
    expect(toolsA.get('host_tools.ping')).toBeUndefined();
    expect(closed).toBeGreaterThanOrEqual(1);
    await sessionB.dispose();
  });
});
