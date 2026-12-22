/**
 * Plugin configuration schema and runtime configuration holder.
 *
 * Keeps Cordis plugin config accessible to all tools, commands, WSL bridge,
 * and client sidebar sync without coupling core modules to Cordis internals.
 */
import Schema from '@deepseek-ai/schemastery';

export interface PluginConfig {
  /** Override writable user case-library directory (default: ~/.dsh/deveco-device/cases). */
  casesDir?: string;
  /** Explicit OpenHarmony workspace root override (default: active DSH session cwd). */
  projectDir?: string;
  /** Register /code-review and /debug aliases when not already claimed (default: true). */
  enableLegacyCommandAliases?: boolean;
  /** Enable automatic Windows-to-WSL execution bridge for drvport 23-step pipeline (default: true on Windows). */
  enableWslBridge?: boolean;
  /** Preferred WSL distribution name on Windows (e.g. "Ubuntu-24.04"); empty = auto-detect. */
  wslDistro?: string;
  /** Preferred Linux working directory inside WSL (e.g. "~/work/d21x"); empty = auto ~/dsh-drvport/<workspace>. */
  wslWorkdir?: string;
  /** Automatically open the native DSH Right Sidebar panel when `/hm2b-run` starts (default: true). */
  autoOpenSidebarPanel?: boolean;
  /** Enable opt-in intra-step parallel subagents for drvport heavy steps (default: false for faithful OpenCode single-driver verification). */
  enableParallelSubagents?: boolean;
  /** Default max concurrent subagents per drvport wave (1-8, default: 4). */
  parallelMaxConcurrency?: number;
  /** Default per-worker timeout in seconds (default: 2400; 0 = unlimited; >= 60 with no upper cap). */
  parallelTimeoutSec?: number;
  /** Custom root directory for Keil MDK conversion workspaces. */
  keilWorkRoot?: string;
  /** Custom git URL for Keil converter templates repository. */
  keilConverterUrl?: string;
}

export const Config = Schema.object({
  casesDir: Schema.string()
    .description('Custom writable directory for /oh-feedback case library promotions (defaults to ~/.dsh/deveco-device/cases).'),
  projectDir: Schema.string()
    .description('Explicit OpenHarmony workspace root override (defaults to the active DSH session working directory).'),
  enableLegacyCommandAliases: Schema.boolean()
    .default(true)
    .description('Register /code-review and /debug command aliases when not already claimed by another plugin.'),
  enableWslBridge: Schema.boolean()
    .default(true)
    .description('On Windows, transparently bridge drvport 23-step execution, hm2b runner, and hooks to WSL.'),
  wslDistro: Schema.string()
    .description('Preferred WSL distribution name on Windows (e.g. Ubuntu-24.04). Leave empty to auto-detect.'),
  wslWorkdir: Schema.string()
    .description('Preferred Linux working directory inside WSL (e.g. ~/work/d21x). Leave empty to default to ~/dsh-drvport/<workspace>.'),
  autoOpenSidebarPanel: Schema.boolean()
    .default(true)
    .description('Automatically reveal the native DSH Right Sidebar panel when /hm2b-run is invoked.'),
  enableParallelSubagents: Schema.boolean()
    .default(false)
    .description('Enable opt-in intra-step parallel subagents (oh_drvport_parallel). Defaults to false to preserve faithful OpenCode single-driver verification (nm -u, hal-seq, native-static-check.mjs, incremental compile).'),
  parallelMaxConcurrency: Schema.number()
    .default(4)
    .description('Default maximum concurrent subagent workers per drvport wave (1-8, clamped to DSH maxActiveSubagents).'),
  parallelTimeoutSec: Schema.number()
    .default(2400)
    .description('Default per-worker timeout in seconds for parallel drvport shards (default 2400; 0 = unlimited; >= 60 with no upper cap).'),
  keilWorkRoot: Schema.string()
    .description('Custom root directory for Keil MDK conversion working copies.'),
  keilConverterUrl: Schema.string()
    .description('Custom git repository URL for Keil MDK converter templates.'),
});

let activeConfig: PluginConfig = {
  enableLegacyCommandAliases: true,
  enableWslBridge: true,
  autoOpenSidebarPanel: true,
  enableParallelSubagents: false,
  parallelMaxConcurrency: 4,
  parallelTimeoutSec: 2400,
};

export function setActiveConfig(config?: PluginConfig): void {
  activeConfig = {
    enableLegacyCommandAliases: true,
    enableWslBridge: true,
    autoOpenSidebarPanel: true,
    enableParallelSubagents: false,
    parallelMaxConcurrency: 4,
    parallelTimeoutSec: 2400,
    ...(config ?? {}),
  };
}

export function getActiveConfig(): Readonly<PluginConfig> {
  return activeConfig;
}
