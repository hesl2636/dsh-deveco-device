/**
 * Shared slash-command helpers used by both `register-commands.ts` and `register-drvport.ts`:
 * - Clean user-bubble + collapsed-context `wakeAgent()`
 * - Abort-safe receipt wrapper (`wrapCommandWithReceipt`)
 * - Quote-aware inline comment stripping & batch tokenization (`stripInlineComment`,
 *   `tokenizeCommandLine`, `parseSubcommandBatch`)
 */
import crypto from 'node:crypto';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { CommandResult, CommandRuntime } from '@deepseek-ai/dsh-commands';

export type AgentUserMessage = Parameters<Agent['followup']>[0];

export function createUserMessage(text: string): AgentUserMessage {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  }) as unknown as AgentUserMessage;
}

export function createContextMessage(text: string, summary: string): AgentUserMessage {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({
      kind: 'dsh-deveco-device',
      form: 'notice',
      summary,
    }),
  }) as unknown as AgentUserMessage;
}

export function wakeAgent(
  agent: Agent | undefined,
  opts: {
    displayLine: string;
    instructions: string;
    contextSummary: string;
    receiptText?: string;
  },
): CommandResult {
  if (!agent || typeof agent.followup !== 'function') {
    return { kind: 'error', text: '当前 DSH 会话不支持自动继续对话，请直接把指令发给 Agent。' };
  }
  const agentWithInject = agent as Agent & {
    inject?: (msg: AgentUserMessage) => void;
    status?: string;
  };
  const canInjectSeparately =
    typeof agentWithInject.inject === 'function' &&
    (agentWithInject.status === undefined || agentWithInject.status === 'idle');

  if (canInjectSeparately) {
    agentWithInject.inject!(createContextMessage(opts.instructions, opts.contextSummary));
    agent.followup(createUserMessage(opts.displayLine));
  } else {
    agent.followup(createUserMessage(`${opts.displayLine}\n\n${opts.instructions}`));
  }
  return opts.receiptText ? { kind: 'success', text: opts.receiptText } : { kind: 'success' };
}

/**
 * Wrap a command definition so its result is pushed to `onCommandResult` unless
 * the invocation was cancelled (`invocation.signal?.aborted`).
 */
export function wrapCommandWithReceipt(
  def: Parameters<CommandRuntime['register']>[0],
  onCommandResult?: (sessionId: string, commandName: string, result: CommandResult) => void,
): Parameters<CommandRuntime['register']>[0] {
  if (!onCommandResult) return def;
  return {
    ...def,
    async handler(invocation) {
      if (invocation.signal?.aborted) {
        return { kind: 'error', text: '命令已取消。' };
      }
      const res = await def.handler(invocation);
      if (!invocation.signal?.aborted) {
        try {
          const sid = invocation.agent?.id ? String(invocation.agent.id) : '';
          onCommandResult(sid, def.name, res);
        } catch {
          // ignore feedback dispatch errors
        }
      }
      return res;
    },
  };
}

/**
 * Strip shell-style inline `# ...` comments outside single/double quotes and URLs (`://...#anchor`).
 */
export function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble && i + 1 < line.length) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i).trim();
      }
    }
  }
  return line.trim();
}

export type TokenizeResult =
  | { ok: true; tokens: string[] }
  | { ok: false; error: string };

/**
 * Quote-aware shell-style tokenizer preserving spaces inside single or double quotes
 * (e.g. `set Ubuntu "/home/a b"` -> `['set', 'Ubuntu', '/home/a b']`).
 * Rejects unclosed quotes instead of silently truncating arguments.
 */
export function tokenizeCommandLine(input: string): TokenizeResult {
  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < input.length && (input[i + 1] === '"' || input[i + 1] === '\\')) {
        cur += input[i + 1];
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      inToken = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }

  if (inSingle || inDouble) {
    return { ok: false, error: '命令参数中存在未闭合的引号，请检查后重试。' };
  }
  if (inToken) {
    tokens.push(cur);
  }
  return { ok: true, tokens };
}

export interface SubcommandBatchEntry {
  tokens: string[];
  error?: string;
}

/**
 * Parse single- or multi-line input for zero-LLM subcommand handlers (e.g. when a user
 * pastes an entire README code block containing multiple `/hm2b-wsl ... # comment` lines),
 * preserving quoted arguments containing spaces.
 */
export function parseSubcommandBatch(commandName: string, rawInput: string): string[][] {
  return parseSubcommandBatchStrict(commandName, rawInput).map((entry) => entry.tokens);
}

export function parseSubcommandBatchStrict(commandName: string, rawInput: string): SubcommandBatchEntry[] {
  const prefixRe = new RegExp(`^/${commandName}(?:\\s+|$)`, 'i');
  const lines = rawInput.split(/\r?\n/);
  const batch: SubcommandBatchEntry[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const cleaned = stripInlineComment(lines[i]);
    if (!cleaned) continue;
    let body = cleaned;
    if (i > 0) {
      if (prefixRe.test(cleaned)) {
        body = cleaned.replace(prefixRe, '').trim();
      } else if (cleaned.startsWith('/')) {
        continue;
      }
    } else if (prefixRe.test(cleaned)) {
      body = cleaned.replace(prefixRe, '').trim();
    }
    const parsed = tokenizeCommandLine(body);
    if (!parsed.ok) {
      batch.push({ tokens: [], error: parsed.error });
    } else {
      batch.push({ tokens: parsed.tokens });
    }
  }

  return batch.length > 0 ? batch : [{ tokens: [] }];
}
