import { describe, expect, it } from 'vitest';
import { restartRequiredSettingsText } from '../src/settings-policy.ts';

const base = `
[model]
base_url = "https://example.test"
model = "m"
api_key = "sk-test"

[approval]
mode = "read-only"
allow_tools = ["read_file"]
deny_tools = ["shell"]

[agent]
max_steps = 12
`;

describe('restartRequiredSettingsText', () => {
  it('ignores keys reloaded for new sessions and TOML comments/order-insensitive values', () => {
    const changed = `# comment
[agent]
script_hint_after = 2
max_script_calls = 4
max_steps = 12

[approval]
mode = "read-only"
allow_tools = ["read_file"]
deny_tools = ["shell"]

[model]
api_key = "sk-test"
model = "m"
base_url = "https://example.test"
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('ignores max_steps changes because they apply to new sessions', () => {
    const changed = base.replace('max_steps = 12', 'max_steps = 13');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('ignores default_presentation changes because they apply to new sessions', () => {
    const withDefault = base.replace('[agent]\nmax_steps = 12', '[agent]\nmax_steps = 12\ndefault_presentation = "native"');
    const changed = base.replace('[agent]\nmax_steps = 12', '[agent]\nmax_steps = 12\ndefault_presentation = "code"');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withDefault));
  });

  it('ignores every approval change (mode and lists) because the baseline is per session', () => {
    const changed = base
      .replace('mode = "read-only"', 'mode = "allow-all"')
      .replace('allow_tools = ["read_file"]', 'allow_tools = ["read_file", "grep"]')
      .replace('deny_tools = ["shell"]', 'deny_tools = ["shell", "rm"]');
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(base));
  });

  it('keeps the global memory scheduler restart-required while its per-session knobs reload', () => {
    const withMemory = `${base}
[memory]
mode = "manual"

[memory.extraction]
enabled = false
`;
    const changed = `${base}
[memory]
mode = "auto"

[memory.extraction]
enabled = true
`;
    // The whole [memory] table stays in the restart hash because the background
    // extraction/consolidation scheduler is a process singleton.
    expect(restartRequiredSettingsText(changed)).not.toBe(restartRequiredSettingsText(withMemory));
  });

  it('ignores model/provider/selected_model changes because models resolve per session', () => {
    const withProviders = `${base}
[providers.deepseek]
base_url = "https://api.deepseek.com"
api_key_env = "DSK"
discover = true

[selected_model]
name = "default"
`;
    const changed = `${base}
[providers.deepseek]
base_url = "https://api.deepseek.com/v2"
api_key_env = "DSK2"
discover = true

[selected_model]
name = "other"
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withProviders));
  });

  it('ignores mcp server changes because the shared hub reconciles them per new session', () => {
    const withMcp = `${base}
[mcp.servers.notes]
command = "notes-mcp"
`;
    const changed = `${base}
[mcp.servers.notes]
command = "notes-mcp-v2"

[mcp.servers.web]
url = "https://mcp.example.test"
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withMcp));
  });

  it('ignores presets/capabilities because the catalog is resolved per session', () => {
    const withCatalog = `${base}
[presets.reviewer]
description = "Review"

[capabilities.shell]
description = "Shell"
plugins = ["tools-shell"]
`;
    const changed = `${base}
[presets.reviewer]
description = "Review again"

[presets.writer]
description = "Write"

[capabilities.shell]
description = "Shell"
plugins = ["tools-shell"]
`;
    expect(restartRequiredSettingsText(changed)).toBe(restartRequiredSettingsText(withCatalog));
  });
});
