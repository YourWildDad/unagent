import { HarnessError } from '@unagent/contracts';

/** `[agent]` numeric and presentation limits validated from settings.toml. */
export interface AgentLimitsSettings {
  /** `[agent] max_steps`: model requests per turn for every agent; absent means no limit. */
  maxSteps?: number;
  /** `[agent] max_script_calls`: calls one run_script may make; absent means no limit. */
  maxScriptCalls?: number;
  /** `[agent] script_hint_after`: direct read-only calls before a run_script hint; 0 turns it off. */
  scriptHintAfter?: number;
  /** `[agent] default_presentation`: presentation fresh sessions start with; absent means native. */
  defaultPresentation?: 'native' | 'code' | 'auto';
}

const fail = (file: string, message: string): never => {
  throw new HarnessError('config_invalid', `${file}: ${message}`);
};

const readTable = (file: string, value: unknown, path: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(file, `[${path}] must be a table`);
  return value as Record<string, unknown>;
};

const agentTable = (file: string, raw: unknown): Record<string, unknown> | undefined => {
  if (raw === undefined) return undefined;
  return readTable(file, raw, 'agent');
};

/** One optional positive integer of `[agent]`; absent means no limit. */
const readAgentLimit = (file: string, raw: unknown, key: 'max_steps' | 'max_script_calls'): number | undefined => {
  const value = agentTable(file, raw)?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) fail(file, `agent.${key} must be a positive integer`);
  return value as number;
};

/** `[agent] script_hint_after`: a non-negative integer; 0 turns the run_script hint off. */
const readHintAfter = (file: string, raw: unknown): number | undefined => {
  const value = agentTable(file, raw)?.script_hint_after;
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) fail(file, 'agent.script_hint_after must be 0 or a positive integer');
  return value as number;
};

/** `[agent] default_presentation`: the tool presentation fresh sessions start with. */
const readDefaultPresentation = (file: string, raw: unknown): AgentLimitsSettings['defaultPresentation'] => {
  const value = agentTable(file, raw)?.default_presentation;
  if (value === undefined) return undefined;
  if (value !== 'native' && value !== 'code' && value !== 'auto') {
    fail(file, 'agent.default_presentation must be one of native, code, auto');
  }
  return value as 'native' | 'code' | 'auto';
};

/** Reads every `[agent]` limit; absent keys stay absent so callers can distinguish unset. */
export const readAgentLimits = (file: string, raw: unknown): AgentLimitsSettings => {
  const maxSteps = readAgentLimit(file, raw, 'max_steps');
  const maxScriptCalls = readAgentLimit(file, raw, 'max_script_calls');
  const scriptHintAfter = readHintAfter(file, raw);
  const defaultPresentation = readDefaultPresentation(file, raw);
  return {
    ...(maxSteps === undefined ? {} : { maxSteps }),
    ...(maxScriptCalls === undefined ? {} : { maxScriptCalls }),
    ...(scriptHintAfter === undefined ? {} : { scriptHintAfter }),
    ...(defaultPresentation === undefined ? {} : { defaultPresentation }),
  };
};
