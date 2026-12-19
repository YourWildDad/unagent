import { PROMPT_CONTRACTS, type PromptBuilder, type SessionSystemPrompt } from '@unagent/contracts';
import { requireContract } from '../host/contracts.ts';

/** Appends a subagent's role instructions to the system prompt it would otherwise get. */
export const withRole = (base: PromptBuilder | undefined, role: string): PromptBuilder => ({
  contract: 'prompt@1',
  build: async (cwd) => {
    const prompt = base === undefined ? '' : await requireContract('prompt', base, PROMPT_CONTRACTS, ['build'], '').build(cwd);
    return prompt === '' ? role : `${prompt}\n\n# Your role\n\n${role}`;
  },
});

/** Applies an embedding host's ephemeral system prompt replacement or appended sections. */
export const withSystemPrompt = (base: PromptBuilder | undefined, override: SessionSystemPrompt): PromptBuilder => ({
  contract: 'prompt@1',
  build: async (cwd) => {
    let prompt = override.replace !== undefined
      ? override.replace
      : base === undefined
        ? ''
        : await requireContract('prompt', base, PROMPT_CONTRACTS, ['build'], '').build(cwd);
    for (const extra of override.append ?? []) {
      if (extra === '') continue;
      prompt = prompt === '' ? extra : `${prompt}\n\n${extra}`;
    }
    return prompt;
  },
});
