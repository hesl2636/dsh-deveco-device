/**
 * Adapter bridging internal tool factories `{ name, description, input, execute }`
 * to DeepSeek Harness `@deepseek-ai/dsh-tools` ToolDefinition contracts.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {
  ToolDefinition,
  ToolRunContext,
  JsonSchemaNode,
  ToolCallView,
  ToolResultView,
  ToolResult,
} from '@deepseek-ai/dsh-tools';
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory';
import { resolveWorkspaceRoot } from '../core/runtime-paths.js';
import type { V2ToolContext } from '../tools/shared/result.js';

export interface LegacyToolInstance {
  name: string;
  description: string;
  input: Record<string, unknown>;
  execute: (args: any, context: V2ToolContext) => Promise<{ content: string } | string>;
}

export type LegacyToolFactory = (location: string) => LegacyToolInstance;

export interface AdaptToolOptions {
  /** Override registered tool name (e.g. 'oh_feedback' instead of 'feedback'). */
  nameOverride?: string;
  /** Optional cooperative timeout budget in ms. */
  timeoutMs?: number;
  /** Pure synchronous classifier allowing DSH to run sibling calls in parallel. */
  isConcurrencySafe?: (args: unknown) => boolean;
  /** Optional rich DSH UI card presenter for pending calls. */
  presentCall?: (args: unknown) => ToolCallView | undefined;
  /** Optional rich DSH UI card presenter for completed results. */
  presentResult?: (args: unknown, result: ToolResult) => ToolResultView | undefined;
}

const TEXT_OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
  additionalProperties: false,
};

/**
 * Safely read a Cordis v4 service without triggering `cannot get property "<name>" without inject`.
 * Uses Cordis's official `ctx.get(name)` when available, falling back to property lookup for
 * lightweight test mocks.
 */
export function readService<T>(ctx: Context | undefined, name: string): T | undefined {
  if (!ctx) return undefined;
  try {
    const anyCtx = ctx as unknown as {
      get?: (serviceName: string) => unknown;
      [key: string]: unknown;
    };
    if (typeof anyCtx.get === 'function') {
      return anyCtx.get(name) as T | undefined;
    }
    return anyCtx[name] as T | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the active session's working directory via DSH's WorkingDirectoryService,
 * falling back to plugin config / env / process.cwd().
 */
export function resolveSessionDirectory(ctx: Context, agent?: Agent): string {
  try {
    const wd = readService<WorkingDirectoryService>(ctx, 'workingDirectory');
    if (wd && agent && (agent as { session?: unknown }).session) {
      const dir = wd.get((agent as unknown as { session: Parameters<WorkingDirectoryService['get']>[0] }).session);
      if (typeof dir === 'string' && dir.trim()) {
        return resolveWorkspaceRoot({ directory: dir });
      }
    }
  } catch {
    /* Fall back gracefully when workingDirectory service is absent */
  }
  return resolveWorkspaceRoot();
}

/**
 * Sanitize a raw JSON Schema node so it strictly satisfies DSH's enforced JSON Schema subset:
 * - `additionalProperties` must be boolean (never a nested schema object)
 * - Strips unsupported keywords like `minimum`, `maximum`, `minLength`, `pattern`, etc.
 */
export function sanitizeJsonSchema(node: unknown): JsonSchemaNode {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return {};
  }
  const raw = node as Record<string, unknown>;
  const out: JsonSchemaNode = {};

  const validTypes = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
  if (typeof raw.type === 'string' && validTypes.has(raw.type)) {
    out.type = raw.type as JsonSchemaNode['type'];
  }
  if (typeof raw.description === 'string') out.description = raw.description;
  if (typeof raw.title === 'string') out.title = raw.title;
  if (raw.default !== undefined) out.default = raw.default as JsonSchemaNode['default'];
  if (raw.examples !== undefined) out.examples = raw.examples as JsonSchemaNode['examples'];

  if (Array.isArray(raw.enum)) {
    out.enum = raw.enum.filter(
      (v): v is string | number | boolean | null =>
        v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
    );
  }
  if (
    raw.const === null ||
    typeof raw.const === 'string' ||
    typeof raw.const === 'number' ||
    typeof raw.const === 'boolean'
  ) {
    out.const = raw.const;
  }

  if (out.type === 'object') {
    if (raw.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties)) {
      const props: Record<string, JsonSchemaNode> = {};
      for (const [k, v] of Object.entries(raw.properties as Record<string, unknown>)) {
        props[k] = sanitizeJsonSchema(v);
      }
      out.properties = props;
      if (Array.isArray(raw.required)) {
        const validReq = raw.required.filter((r): r is string => typeof r === 'string' && r in props);
        if (validReq.length > 0) out.required = validReq;
      }
    }
    if (typeof raw.additionalProperties === 'boolean') {
      out.additionalProperties = raw.additionalProperties;
    } else if (raw.additionalProperties && typeof raw.additionalProperties === 'object') {
      // DSH enforced subset requires boolean additionalProperties; open object allows arbitrary keys
      out.additionalProperties = true;
    }
  } else if (out.type === 'array' && raw.items && typeof raw.items === 'object') {
    out.items = sanitizeJsonSchema(raw.items);
  } else if (Array.isArray(raw.oneOf) && raw.oneOf.length >= 2) {
    out.oneOf = raw.oneOf.map((branch) => sanitizeJsonSchema(branch));
  }

  return out;
}

/**
 * Convert a legacy tool factory into a DSH ToolDefinition with per-call session workspace binding.
 */
export function adaptToolFactory(
  ctx: Context,
  factory: LegacyToolFactory,
  options?: AdaptToolOptions,
): ToolDefinition {
  const probe = factory(resolveWorkspaceRoot());
  const toolName = options?.nameOverride ?? probe.name;
  const parameters = sanitizeJsonSchema(probe.input);

  return {
    name: toolName,
    description: probe.description,
    parameters: parameters as unknown as ToolDefinition['parameters'],
    ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.isConcurrencySafe ? { isConcurrencySafe: options.isConcurrencySafe } : {}),
    ...(options?.presentCall ? { presentCall: options.presentCall } : {}),
    ...(options?.presentResult ? { presentResult: options.presentResult } : {}),
    output: {
      schema: TEXT_OUTPUT_SCHEMA,
      render(_args, value) {
        const text =
          value && typeof value === 'object' && 'text' in (value as Record<string, unknown>)
            ? String((value as { text?: unknown }).text ?? '')
            : String(value ?? '');
        return [{ type: 'text', text }];
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const cwd = resolveSessionDirectory(ctx, exec?.agent);
      const instance = factory(cwd);
      const v2Ctx: V2ToolContext = {
        sessionID: exec?.agent?.id,
        id: exec?.callId,
        signal: exec?.signal,
      };
      const rawArgs = args && typeof args === 'object' ? args : {};
      const res = await instance.execute(rawArgs, v2Ctx);
      const text = typeof res === 'string' ? res : String(res?.content ?? '');
      return { text };
    },
  };
}
