/**
 * Registers OpenHarmony southbound tools into DSH `ctx.tools`.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ToolsService } from '@deepseek-ai/dsh-tools';

import { createTool as createOhCompile } from '../tools/oh_compile.js';
import { createTool as createOhVerify } from '../tools/oh_verify.js';
import { createTool as createOhSet } from '../tools/oh_set.js';
import { createTool as createOhFlashDevice } from '../tools/oh_flash_device.js';
import { createTool as createOhJlinkFlash } from '../tools/oh_jlink_flash.js';
import { createTool as createOhJlinkDebug } from '../tools/oh_jlink_debug.js';
import { createTool as createOhL0Logs } from '../tools/oh_l0_logs.js';
import { createTool as createLogParser } from '../tools/log_parser.js';
import { createTool as createScaffold } from '../tools/scaffold.js';
import { createTool as createIntakeForm } from '../tools/intake_form.js';
import { createTool as createRouteForm } from '../tools/route_form.js';
import { createTool as createConductorPlan } from '../tools/conductor_plan.js';
import { createTool as createConductorDispatch } from '../tools/conductor_dispatch.js';
import { createTool as createConductorStatus } from '../tools/conductor_status.js';
import { createTool as createConductorCheckpoint } from '../tools/conductor_checkpoint.js';
import { createTool as createFeedback } from '../tools/feedback.js';

import { createTool as createOhKeil } from '../native-tools/oh_keil.js';
import { createTool as createOhSource } from '../native-tools/oh_source.js';
import { createTool as createOhSerial } from '../native-tools/oh_serial.js';
import { createTool as createOhEnv } from '../native-tools/oh_env.js';
import { createTool as createOhDrvportInstall } from '../drvport/installer.js';
import { createDrvportParallelToolDefinition } from '../drvport/parallel-tool.js';
import {
  createWslEnvTool,
  createWslExecTool,
  createWslFsTool,
} from '../wsl/tools.js';

import { adaptToolFactory, type AdaptToolOptions, type LegacyToolFactory } from './tool-adapter.js';

interface ToolSpec {
  factory: LegacyToolFactory;
  options?: AdaptToolOptions;
}

const TOOL_SPECS: ToolSpec[] = [
  // Core OpenHarmony build / verify / scaffold / logs
  { factory: createOhCompile },
  { factory: createOhVerify },
  { factory: createOhSet },
  { factory: createOhFlashDevice },
  { factory: createOhJlinkFlash },
  { factory: createOhJlinkDebug },
  { factory: createOhL0Logs },
  { factory: createLogParser },
  { factory: createScaffold },
  { factory: createIntakeForm },
  { factory: createRouteForm },
  // Conductor DAG orchestration
  { factory: createConductorPlan },
  { factory: createConductorDispatch },
  { factory: createConductorStatus },
  { factory: createConductorCheckpoint },
  // Case library feedback promotion (namespaced to avoid collision)
  { factory: createFeedback, options: { nameOverride: 'oh_feedback' } },
  // Native-ported peripheral CLI capabilities
  { factory: createOhKeil },
  { factory: createOhSource },
  { factory: createOhSerial },
  { factory: createOhEnv },
  // L1-AI-Adapter 23-step drvport capability pack installer & WSL transparent bridge tools
  { factory: createOhDrvportInstall },
  {
    factory: createWslExecTool,
    options: {
      presentCall(args) {
        const a = (args ?? {}) as { command?: string; cwd?: string; distro?: string };
        return {
          card: 'terminal',
          title: a.command?.trim() || 'wsl command',
          description: a.distro ? `WSL (${a.distro})` : 'WSL Bridge',
          ...(a.cwd ? { cwd: a.cwd } : {}),
        };
      },
      presentResult(args, result) {
        const a = (args ?? {}) as { command?: string };
        const text = result.content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        const exitMatch = /exit=(\d+)/.exec(text.split('\n')[0] ?? '');
        const exitCode = exitMatch ? Number.parseInt(exitMatch[1], 10) : result.isError ? 1 : 0;
        return {
          card: 'terminal',
          title: a.command?.trim() || 'wsl command',
          output: text,
          exitCode,
        };
      },
    },
  },
  {
    factory: createWslFsTool,
    options: {
      isConcurrencySafe(args) {
        if (!args || typeof args !== 'object') return false;
        const op = (args as { op?: unknown }).op;
        return op === 'read' || op === 'list' || op === 'glob' || op === 'grep';
      },
      presentCall(args) {
        const a = (args ?? {}) as { op?: string; file_path?: string; path?: string; content?: string; pattern?: string };
        const target = a.file_path ?? a.path ?? '.';
        if (a.op === 'write' && typeof a.content === 'string') {
          return {
            card: 'diff',
            title: `WSL Write ${target}`,
            diffs: [{ path: target, oldText: null, newText: a.content }],
            locations: [{ path: target }],
          };
        }
        const kind =
          a.op === 'read' || a.op === 'list'
            ? 'read'
            : a.op === 'edit' || a.op === 'write'
              ? 'edit'
              : 'search';
        return {
          card: 'generic',
          title: `WSL ${a.op ?? 'fs'}: ${a.pattern ?? target}`,
          kind,
          locations: target ? [{ path: target }] : undefined,
        };
      },
    },
  },
  { factory: createWslEnvTool },
];

export const REGISTERED_TOOL_NAMES = [
  'oh_compile',
  'oh_verify',
  'oh_set',
  'oh_flash_device',
  'oh_jlink_flash',
  'oh_jlink_debug',
  'oh_l0_logs',
  'log_parser',
  'scaffold',
  'intake_form',
  'route_form',
  'conductor_plan',
  'conductor_dispatch',
  'conductor_status',
  'conductor_checkpoint',
  'oh_feedback',
  'oh_keil',
  'oh_source',
  'oh_serial',
  'oh_env',
  'oh_drvport_install',
  'oh_drvport_parallel',
  'oh_wsl_exec',
  'oh_wsl_fs',
  'oh_wsl_env',
] as const;

export function registerAllTools(ctx: Context): () => void {
  const tools = (ctx as unknown as { tools?: ToolsService }).tools;
  if (!tools || typeof tools.register !== 'function') {
    ctx.logger?.warn?.('dsh-deveco-device: tools service unavailable; skipping tool registration');
    return () => {};
  }

  const disposers: Array<() => void> = [];
  for (const spec of TOOL_SPECS) {
    try {
      const def = adaptToolFactory(ctx, spec.factory, spec.options);
      const dispose = tools.register(def);
      if (typeof dispose === 'function') {
        disposers.push(dispose);
      }
    } catch (error) {
      ctx.logger?.warn?.(
        'dsh-deveco-device: failed to register tool (%s)',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  try {
    const parallelDef = createDrvportParallelToolDefinition(ctx);
    const dispose = tools.register(parallelDef);
    if (typeof dispose === 'function') {
      disposers.push(dispose);
    }
  } catch (error) {
    ctx.logger?.warn?.(
      'dsh-deveco-device: failed to register oh_drvport_parallel (%s)',
      error instanceof Error ? error.message : String(error),
    );
  }

  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch { /* ignore teardown errors */ }
    }
  };
}
