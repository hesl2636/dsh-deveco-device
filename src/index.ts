/**
 * dsh-deveco-device — DeepSeek Harness (DSH) native Bundle plugin for OpenHarmony
 * southbound chip adaptation, L0 bring-up, XTS verification, JLink/UART debugging,
 * Keil MDK conversion, and dual-layer case-library management.
 */
import type { Context } from '@deepseek-ai/cordis';
import { Config, setActiveConfig, type PluginConfig } from './config.js';
import { registerAllTools } from './dsh/register-tools.js';
import { registerAllCommands } from './dsh/register-commands.js';
import { registerAllSkills } from './dsh/register-skills.js';
import { registerDrvportHooks } from './drvport/hooks.js';
import { drvportParallelManager } from './drvport/parallel.js';
import { registerDevecoPanelHost } from './panel/service.js';

export const name = 'dsh-deveco-device';
export { Config };
export type { PluginConfig };

function injectOrImmediate(
  ctx: Context,
  services: string[],
  callback: (child: Context) => () => void,
): void {
  const anyCtx = ctx as unknown as {
    inject?: (deps: string[], cb: (child: Context) => void) => void;
    effect?: (cb: () => () => void) => void;
  };

  if (typeof anyCtx.inject === 'function') {
    anyCtx.inject(services, (child) => {
      const dispose = callback(child);
      const childAny = child as unknown as { effect?: (cb: () => () => void) => void };
      if (typeof childAny.effect === 'function') {
        childAny.effect(() => dispose);
      }
    });
    return;
  }

  const dispose = callback(ctx);
  if (typeof anyCtx.effect === 'function') {
    anyCtx.effect(() => dispose);
  }
}

export function apply(ctx: Context, config?: PluginConfig): void {
  setActiveConfig(config);

  // Mount native DSH Right Sidebar Host panel service (`ctx.devecoPanel` + Typert RPC)
  const panelHost = registerDevecoPanelHost(ctx);

  injectOrImmediate(ctx, ['tools'], (child) => registerAllTools(child));
  injectOrImmediate(ctx, ['skills'], (child) => registerAllSkills(child));
  injectOrImmediate(ctx, ['commands'], (child) =>
    registerAllCommands(child, {
      onOpenPanel: (sessionId, reason) => panelHost.service.notifyOpenPanelAsync(sessionId, reason),
      onRefreshPanel: (sessionId, reason) => panelHost.service.notifyRefresh(sessionId, reason),
      onCommandResult: (sessionId, commandName, result) =>
        panelHost.service.notifyCommandResult(sessionId, commandName, result),
    }),
  );

  // Attach native DSH drvport lifecycle hooks (agent/turn-stopping auto-continuation
  // & tools/pre-execute protected state write guard). Inert when target has no .hm2b/.
  const disposeHooks = registerDrvportHooks(ctx);
  const anyCtx = ctx as unknown as { effect?: (cb: () => () => void) => void };
  if (typeof anyCtx.effect === 'function') {
    anyCtx.effect(() => async () => {
      await drvportParallelManager.reset();
      disposeHooks();
      panelHost.dispose();
    });
  }
}

export { REGISTERED_TOOL_NAMES } from './dsh/register-tools.js';
export { DRVPORT_COMMAND_NAMES, HM2B_RUN_USAGE } from './drvport/register-drvport.js';
export {
  installDrvportPack,
  isDrvportInstalled,
  loadBundledDrvportManifest,
  runHm2bRunner,
} from './drvport/installer.js';
export {
  handleTurnStopping,
  handleAgentError,
  classifyAgentError,
  guardToolCall,
  hasPotentialWriteTarget,
  isDrvportProject,
  isDrvportProjectAsync,
  defaultRuntime,
  createIdleState,
  markSessionProgress,
  INJECTION_CAP,
  PER_STEP_STALL_CAP,
  PER_STEP_INJECTION_CAP,
  PER_STEP_TOTAL_CAP,
  MAX_ERROR_RETRIES,
} from './drvport/hooks.js';
export {
  parseWslUncPath,
  toWslUncPath,
  listWslDistros,
  listWslDistrosAsync,
  pickDefaultWslDistro,
  resolveDrvportTarget,
  saveWslBinding,
  clearWslBinding,
  type DrvportExecutionTarget,
  type WslDistroInfo,
} from './wsl/target.js';
export {
  execBashInTarget,
  execArgvInTarget,
  runHm2bInTarget,
  installDrvportPackInTarget,
  isDrvportInstalledInTarget,
  probeWslEnvironment,
  type WslEnvironmentReport,
} from './wsl/bridge.js';
export {
  drvportParallelManager,
  DrvportParallelManager,
  validateParallelPlan,
  RECOMMENDED_PARALLEL_STEPS,
  WRITE_FORBIDDEN_STEPS,
} from './drvport/parallel.js';
export {
  DevecoPanelService,
  registerDevecoPanelHost,
} from './panel/service.js';
export {
  DEVECO_TYPERT_HOST_CONTRIBUTION,
  DEVECO_TYPERT_REMOTE_CONTRIBUTION,
} from './panel/typert-schema.js';
export {
  resolvePluginRoot,
  resolveAssetsDir,
  resolveBundledCasesDir,
  resolveUserCasesDir,
  resolveCaseSearchRoots,
  resolveWorkspaceRoot,
} from './core/runtime-paths.js';
export { searchCasesBySignature, rebuildCasesIndex } from './core/case-search.js';
