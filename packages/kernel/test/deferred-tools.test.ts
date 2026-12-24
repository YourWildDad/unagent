import type { ToolDefinition } from '@unagent/contracts';
import { FakeModel, callTool, echoTool, eventsOfType, say, testProfile } from '@unagent/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { createKernel, type Kernel } from '../src/index.ts';
import { rankTools } from '../src/tools/tool-search-rank.ts';

let kernel: Kernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const fetchTool: ToolDefinition = { ...echoTool, name: 'web_fetch', description: 'Fetches a URL and returns its text.' };
const searchTool: ToolDefinition = { ...echoTool, name: 'grep_tool_registry', description: 'Lists the tools of a project.' };
const coreTool: ToolDefinition = { ...echoTool, name: 'grep' };
const toolNames = (model: FakeModel, index = 0): string[] => (model.requests[index]?.tools ?? []).map((tool) => tool.name);

const boot = async (model: FakeModel, store = testProfile({ model }).store): Promise<Kernel> => {
  const { plugins } = testProfile({ model, tools: [fetchTool, searchTool, coreTool], store });
  kernel = await createKernel({ plugins, session: () => ({ toolDeferral: {} }) });
  return kernel;
};

describe('deferred tool loading', () => {
  it('withholds schemas, refuses a call until tool_search loads the tool, then sends it', async () => {
    const model = new FakeModel([
      callTool('web_fetch', { text: 'x' }, 'c1'),
      callTool('tool_search', { query: 'fetch a url' }, 'c2'),
      callTool('web_fetch', { text: 'y' }, 'c3'),
      say('done'),
    ]);
    const session = await (await boot(model)).sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    // The core set and tool_search are the only schemas; the deferred ones are named without descriptions.
    expect(toolNames(model, 0)).toEqual(['grep', 'tool_search']);
    expect(model.requests[0]?.system).toContain('Deferred tools: web_fetch, grep_tool_registry');
    expect(model.requests[0]?.system).not.toContain('Fetches a URL');

    const results = eventsOfType(session.log.events, 'tool/result').map((event) => event.result);
    expect(results[0]).toMatchObject({ status: 'error', code: 'unknown_tool' });
    expect(results[0]?.status === 'error' ? results[0].message : results[0]).toContain('"web_fetch" is not loaded; call tool_search');
    expect(eventsOfType(session.log.events, 'tool/started')).toHaveLength(2);

    // The search loads what it matched and says so; a request before that still lacks the schema.
    expect(toolNames(model, 1)).toEqual(['grep', 'tool_search']);
    expect(results[1]).toMatchObject({ status: 'ok' });
    expect(JSON.stringify(results[1])).toContain('Loaded 1 tool');
    expect(JSON.stringify(results[1])).toContain('- web_fetch: Fetches a URL and returns its text.');
    expect(eventsOfType(session.log.events, 'tool/loaded')).toMatchObject([{ callId: 'c2', names: ['web_fetch'] }]);

    // Loaded tools follow tool_search in the request, and the note drops them.
    expect(toolNames(model, 2)).toEqual(['grep', 'tool_search', 'web_fetch']);
    expect(model.requests[2]?.system).not.toContain('Deferred tools: web_fetch');
    expect(model.requests[2]?.system).toContain('Deferred tools: grep_tool_registry');
    expect(results[2]).toMatchObject({ status: 'ok' });
  });

  it('keeps what a session loaded across a restart', async () => {
    const first = new FakeModel([callTool('tool_search', { query: 'grep_tool_registry' }, 'c1'), say('done')]);
    const { plugins, store } = testProfile({ model: first, tools: [fetchTool, searchTool, coreTool] });
    kernel = await createKernel({ plugins, session: () => ({ toolDeferral: {} }) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();
    expect(eventsOfType(session.log.events, 'tool/loaded')[0]?.names).toEqual(['grep_tool_registry']);
    const id = session.id;
    await kernel.dispose();
    kernel = undefined;

    const second = new FakeModel([say('done')]);
    const { plugins: again } = testProfile({ model: second, tools: [fetchTool, searchTool, coreTool], store });
    kernel = await createKernel({ plugins: again, session: () => ({ toolDeferral: {} }) });
    const { session: resumed } = await kernel.sessions.resume(id);
    await resumed.submit('again', 'test');
    await resumed.whenIdle();
    expect(toolNames(second)).toEqual(['grep', 'tool_search', 'grep_tool_registry']);
  });

  it('keeps the tools named in alwaysLoaded in every request', async () => {
    const model = new FakeModel([callTool('web_fetch', { text: 'x' }, 'c1'), say('done')]);
    const { plugins } = testProfile({ model, tools: [fetchTool, searchTool, coreTool] });
    kernel = await createKernel({ plugins, session: () => ({ toolDeferral: { alwaysLoaded: ['web_fetch'] } }) });
    const session = await kernel.sessions.create({ cwd: '/w' });
    await session.submit('go', 'test');
    await session.whenIdle();

    expect(toolNames(model)).toEqual(['web_fetch', 'grep', 'tool_search']);
    expect(eventsOfType(session.log.events, 'tool/result')[0]?.result.status).toBe('ok');
    // The config is what the log keeps; what it loaded are the tool/loaded events.
    expect(eventsOfType(session.log.events, 'session/created')[0]?.runtimeConfig?.toolDeferral).toEqual({ alwaysLoaded: ['web_fetch'] });
  });
});

describe('tool search ranking', () => {
  it('ranks a name match over a description match and leaves out tools that match nothing', () => {
    expect(rankTools([fetchTool, searchTool, coreTool], 'grep').map((tool) => tool.name)).toEqual(['grep', 'grep_tool_registry']);
    expect(rankTools([fetchTool, searchTool, coreTool], 'url')).toEqual([fetchTool]);
    expect(rankTools([fetchTool, searchTool, coreTool], 'fetch url')).toEqual([fetchTool]);
    expect(rankTools([fetchTool, searchTool, coreTool], 'fetch a url')).toEqual([fetchTool]);
    expect(rankTools([fetchTool, searchTool, coreTool], 'calendar')).toEqual([]);
    expect(rankTools([fetchTool], 'text')).toEqual([fetchTool]);
    expect(rankTools([fetchTool], 'cp')).toEqual([]);
    // A tool matching one word of two is not loaded next to one matching both.
    const listDir: ToolDefinition = { ...echoTool, name: 'list_dir', description: 'List one directory level.' };
    const taskList: ToolDefinition = { ...echoTool, name: 'task_list', description: 'List tasks.' };
    expect(rankTools([taskList, listDir], 'list directory')).toEqual([listDir]);
    expect(rankTools([taskList, listDir], 'list').map((tool) => tool.name)).toEqual(['list_dir', 'task_list']);
  });
});
