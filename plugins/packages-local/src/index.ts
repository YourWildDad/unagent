import { resolve } from 'node:path';
import { configObject, configString, definePlugin, type McpServerSpec, type SessionId } from '@unagent/contracts';
import { skillCommandDefinition, syncCommands } from './commands.ts';
import { createSkillCommand } from './create-skill.ts';
import { registerGlobalSkills } from './global-skills.ts';
import { PackageManager } from './manager.ts';
import { createPluginCommand } from './menus.ts';
import { registerProjectSkills, registerSkills } from './project-skills.ts';
import { createSkillTool, discoverExtraSkills, readExtraSkillDirs, skillsSection } from './skills.ts';

export { PackageManager, type CatalogEntry } from './manager.ts';
export { parseFrontmatter } from './frontmatter.ts';
export { scanPackage, type Components, type PackageCommand, type Skill } from './scan.ts';
export { readMcpFile, readPackageMcp, type PackageServer, type PackageServers, type ParseIssue } from './mcp.ts';
export { fillTemplate } from './commands.ts';
export { createSkillCommand, parseCreateSkillArgs, renderSkillTemplate, isValidSkillName } from './create-skill.ts';
export { discoverGlobalSkills, globalSkillsRoot, registerGlobalSkills } from './global-skills.ts';

export interface PackagesLocalConfig {
  /** unAgent's home (~/.unAgent): installed.json, marketplaces/ and packages/ live under it. */
  home: string;
}

/**
 * Plugin packages from marketplaces, in Claude Code's format: `/plugin`
 * installs them at runtime; their skills reach the model through the skill
 * tool and a prompt section, their commands become /<package>:<command>.
 */
export const packagesLocal = definePlugin<PackagesLocalConfig>({
  name: 'packages-local',
  description: 'Installs plugin packages (skills, commands) from marketplaces at runtime.',
  inject: ['tools', 'commands'],
  resolveConfig(raw) {
    const config = configObject('packages-local', raw);
    return { home: resolve(configString('packages-local', config, 'home')) };
  },
  async apply(ctx, config) {
    const manager = new PackageManager(config.home);
    const sessionSkillDirs = new Map<SessionId, readonly string[]>();
    const commands = ctx.get('commands');
    const packageCommands = syncCommands(manager, commands);
    ctx.effect(() => () => sessionSkillDirs.clear());
    ctx.effect(() => ctx.get('tools').register(createSkillTool(manager, config.home, (sessionId) => sessionSkillDirs.get(sessionId))));
    ctx.effect(() => commands.register(createPluginCommand(manager)));
    ctx.effect(() => commands.register(createSkillCommand(config.home)));
    ctx.section((input) => skillsSection(manager, input.cwd, config.home, readExtraSkillDirs(input.session?.settings)));
    ctx.on('session/event', (event) => {
      if (event.type === 'session/closed') sessionSkillDirs.delete(event.sessionId);
    });
    ctx.hook('session/ready', async (input, next) => {
      const extraDirs = readExtraSkillDirs(input.pluginSettings);
      if (extraDirs.length > 0) {
        sessionSkillDirs.set(input.sessionId, extraDirs);
        const extraSkills = await discoverExtraSkills(extraDirs).catch(() => []);
        registerSkills(input.commands, extraSkills, skillCommandDefinition);
      }
      await registerProjectSkills(input.commands, input.cwd, skillCommandDefinition).catch(() => undefined);
      await registerGlobalSkills(input.commands, config.home, skillCommandDefinition).catch(() => undefined);
      await next(input);
    });
    await packageCommands.sync();
    ctx.effect(() => manager.onChange(() => packageCommands.sync()));
    ctx.effect(() => packageCommands.dispose);

    // A package's `.mcp.json` servers belong to that package: enabling it adds them,
    // disabling or removing it takes them away again, and no other owner is touched.
    const owners = new Set<string>();
    let queue: Promise<void> = Promise.resolve();
    const syncServers = (): void => {
      queue = queue.then(async () => {
        const mcp = ctx.tryGet('mcp');
        if (mcp === undefined) return;
        const next = new Set<string>();
        for (const record of await manager.packages()) {
          if (!record.enabled) continue;
          const owner = `package:${record.id}`;
          next.add(owner);
          let specs: McpServerSpec[] = [];
          try {
            const components = await manager.components(record);
            // The hub rejects a whole owner set when one name belongs to someone else,
            // so a name another owner already declared is dropped here and reported;
            // the rest of this package's servers still load.
            const taken = new Map(mcp.servers().map((server) => [server.name, server.owner]));
            for (const server of components.mcpServers) {
              const holder = taken.get(server.name);
              if (holder !== undefined && holder !== owner) {
                manager.report(record.id, `MCP server "${server.name}" is already declared by ${holder}`);
                continue;
              }
              specs.push({ ...server, owner });
            }
          } catch (error) {
            specs = [];
            manager.report(record.id, error);
          }
          await mcp.setServers(owner, specs).catch((error: unknown) => manager.report(record.id, error));
        }
        for (const owner of [...owners]) {
          if (next.has(owner)) continue;
          await mcp.setServers(owner, []).catch(() => undefined);
        }
        owners.clear();
        for (const owner of next) owners.add(owner);
      }).catch(() => undefined);
    };
    syncServers();
    ctx.effect(() => manager.onChange(syncServers));
  },
});
