/**
 * Registers the `drvport` / `.hm2b` slash commands into DSH `ctx.commands`:
 * - `/hm2b-run`    — Core 23-step driver porting entry point (exact upstream contract + WSL bridge + auto-install + auto-open panel)
 * - `/hm2b-status` — Instant zero-LLM status view via `node .hm2b/bin/hm2b.js status` (local or WSL)
 * - `/hm2b-pause`  — Pause active run with reason codes / `--wait-for-user`
 * - `/hm2b-resume` — Resume paused run (or `--retry` failed step)
 * - `/hm2b-cancel` — Cancel active run after explicit user confirmation
 * - `/hm2b-wsl`    — Inspect/switch WSL distro & Linux workdir binding and probe environment
 * - `/hm2b-ui`     — Open the native DSH Right Sidebar control panel (or fallback dashboard)
 */
import type { Context } from '@deepseek-ai/cordis';
import type { CommandResult, CommandRuntime } from '@deepseek-ai/dsh-commands';
import { getActiveConfig } from '../config.js';
import {
  parseSubcommandBatch,
  parseSubcommandBatchStrict,
  stripInlineComment,
  tokenizeCommandLine,
  wakeAgent,
  wrapCommandWithReceipt,
} from '../dsh/command-helpers.js';
import { resolveSessionDirectory } from '../dsh/tool-adapter.js';
import {
  drvportParallelManager,
  formatParallelTimeout,
  MAX_TIMEOUT_SEC,
  RECOMMENDED_PARALLEL_STEPS,
} from './parallel.js';
import { parseJsonLine } from './status.js';
import {
  installDrvportPackInTarget,
  isDrvportInstalledInTarget,
  probeWslEnvironment,
  runHm2bInTarget,
} from '../wsl/bridge.js';
import {
  clearWslBinding,
  listWslDistrosAsync,
  resolveDrvportTarget,
  saveWslBinding,
  type DrvportExecutionTarget,
} from '../wsl/target.js';

export { parseSubcommandBatch, stripInlineComment, tokenizeCommandLine };

export const HM2B_RUN_USAGE = [
  '用法：',
  '```text',
  '/hm2b-run <平台> <厂商源码> <目标 LiteOS 源码> [--drivers <d1,d2>] [--allow-local-gates]',
  '/hm2b-run --reuse-baseline <run-id> [--drivers <d1,d2>]',
  '',
  '示例：',
  '/hm2b-run d21x https://gitcode.com/gcw_xMTB3PXk/luban-lite-d21x https://gitcode.com/openharmony/kernel_liteos_m/tree/74db625042a6b2a75d63b6f5d7aff8e7f1e214de',
  '/hm2b-run d21x "path:../vendor SDK" "/home/user/OpenHarmony"',
  '/hm2b-run d21x "../vendor-multi" "script:./tools/fetch OH.sh"',
  '/hm2b-run --reuse-baseline R20261209T010203Z-123abc --drivers gpio,psadc',
  '/hm2b-run d21x "path:../vendor SDK" "/home/user/OpenHarmony" --allow-local-gates',
  '```',
  '',
  '源码可用无凭据 Git 链接、已存在的本地目录或非空拉取脚本。支持 `url:`、`path:`、`script:` 显式前缀。含空格的参数用单引号或双引号包裹。',
].join('\n');

export const DRVPORT_COMMAND_NAMES = [
  'hm2b-run',
  'hm2b-status',
  'hm2b-pause',
  'hm2b-resume',
  'hm2b-cancel',
  'hm2b-wsl',
  'hm2b-ui',
  'hm2b-parallel',
] as const;

export interface RegisterDrvportCommandsOptions {
  /** Called when `/hm2b-run` (if autoOpenSidebarPanel !== false) or `/hm2b-ui` wants to open the sidebar panel. */
  onOpenPanel?: (
    sessionId: string,
    reason: 'hm2b-run' | 'hm2b-ui',
  ) => Promise<{ fallbackUrl?: string } | void> | { fallbackUrl?: string } | void;
  /** Called when `/hm2b-wsl` updates bindings or finishes checks so the Right Sidebar Panel refreshes immediately. */
  onRefreshPanel?: (sessionId: string, reason: string) => void;
  /** Called whenever a plugin slash command finishes so the Client can display immediate feedback on blank sessions. */
  onCommandResult?: (sessionId: string, commandName: string, result: CommandResult) => void;
}

function formatTargetHint(target: DrvportExecutionTarget): string[] {
  if (target.mode === 'wsl') {
    return [
      `执行环境：**Windows → WSL 透明桥接**（发行版：\`${target.distro}\`，Linux 工作目录：\`${target.linuxWorkdir}\`，来源：${target.source}）`,
      '工具与路径约定（严格区分 L1 drvport 与 L0 工具）：',
      '- 所有 `node .hm2b/bin/hm2b.js ...` 命令、源码拉取、交叉编译、`d211-flash-auto.sh` 与 21 道 Linux 门禁统一使用工具 `oh_wsl_exec` 在 WSL 内执行；',
      '- 启动后台常驻进程（如 `serialhub` / `uart_web.py`）时必须重定向 `</dev/null >/dev/null 2>&1`，避免 `oh_wsl_exec` 等待管道 EOF 超时并杀掉子进程；',
      '- Linux 源码阅读/编辑/检索统一使用工具 `oh_wsl_fs`（自动受写保护门禁约束）；',
      `- 28 个 drvport 技能的 \`scripts/\`、\`references/\`、\`templates/\` 一律位于 \`${target.linuxWorkdir}/skills/<skill-name>/...\`，切勿把 Windows 路径传给 \`oh_wsl_exec\`；`,
      '- 串口/烧录/构建/验证一律按 `skills/d21x-*`（`d21x-serial-link` / `d21x-image-burn` / `d21x-image-build`）执行，**不要误用 L0 工具**（`oh_compile` / `oh_verify` / `oh_flash_device` / `oh_serial`）。',
    ];
  }
  return [`执行环境：本地目录 \`${target.linuxWorkdir}\``];
}

export function registerDrvportCommands(
  ctx: Context,
  options?: RegisterDrvportCommandsOptions,
): () => void {
  const commands = (ctx as unknown as { commands?: CommandRuntime }).commands;
  if (!commands || typeof commands.register !== 'function') {
    return () => {};
  }

  const disposers: Array<() => void> = [];

  const safeRegister = (def: Parameters<CommandRuntime['register']>[0]) => {
    try {
      const dispose = commands.register(wrapCommandWithReceipt(def, options?.onCommandResult));
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (error) {
      ctx.logger?.warn?.(
        'dsh-deveco-device: skipped drvport command /%s (%s)',
        def.name,
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  // 1. /hm2b-run — Core 23-step driver migration pipeline entry point
  safeRegister({
    name: 'hm2b-run',
    description: '用法: /hm2b-run <平台> <厂商源码> <目标 LiteOS 源码>（启动 23 步驱动迁移流水线，Windows 下自动桥接 WSL）',
    input: { hint: '<平台> <厂商源码> <目标 LiteOS 源码> [--drivers <d1,d2>] [--allow-local-gates]' },
    async handler({ agent, rawInput }) {
      const argsText = rawInput.trim();
      // Hard rule from command/hm2b-run.md: empty args must only show usage — never install or start a run
      if (!argsText) {
        return { kind: 'success', text: HM2B_RUN_USAGE };
      }

      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      let installNotice = '';
      const installedState = await isDrvportInstalledInTarget(target);
      if (!installedState.installed) {
        const installed = await installDrvportPackInTarget(target);
        if (!installed.ok) {
          return {
            kind: 'error',
            text: `目标目录（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}）尚未安装 drvport 能力包，自动安装失败（${installed.code ?? 'ERROR'}）：${installed.message ?? '未知错误'}。\n可运行 \`/hm2b-wsl check\` 排查 WSL 环境，或显式调用工具 \`oh_drvport_install\`。`,
          };
        }
        installNotice = `（已自动校验并原样安装 drvport 能力包 ${installed.bundle?.id}@${installed.bundle?.version}，共 ${installed.files} 个文件到 ${target.mode === 'wsl' ? `WSL:${target.distro} ${installed.project}` : installed.project}。）`;
      }

      // Auto-open native Right Sidebar panel when configured
      if (getActiveConfig().autoOpenSidebarPanel !== false && agent?.id) {
        try {
          void Promise.resolve(options?.onOpenPanel?.(String(agent.id), 'hm2b-run')).catch(() => {});
        } catch {
          // non-fatal
        }
      }

      const parallelSettings = drvportParallelManager.getSettings(
        agent?.id ? String(agent.id) : undefined,
        target.hostWorkspaceDir,
      );
      const parallelOverrideNotice = parallelSettings.enabled
        ? `（注意：检测到已持久化开启并发加速模式：maxConcurrency=${parallelSettings.maxConcurrency}, timeout=${formatParallelTimeout(parallelSettings.timeoutSec)}；如需恢复默认 OpenCode 单代理逐款验收模式，请执行 \`/hm2b-parallel off\`。）`
        : '';

      return wakeAgent(agent, {
        displayLine: `/hm2b-run ${argsText}`,
        contextSummary: `/hm2b-run 23 步驱动迁移指令规约（${target.mode === 'wsl' ? `WSL:${target.distro}` : target.linuxWorkdir}）`,
        instructions: [
          '# /hm2b-run 命令：驱动迁移流水线入口',
          '',
          `请加载角色 skill "oh-role-drvport-architect"，按 23 步驱动迁移流水线（analysis → migration → validation）执行本次调用。`,
          installNotice,
          parallelOverrideNotice,
          '',
          ...formatTargetHint(target),
          '',
          `本次调用的实际参数：\`${argsText}\``,
          '',
          '执行要求（严格遵守原工作流契约，不得跳过或改写步骤）：',
          '1. 将三个源码参数原样作为 `node .hm2b/bin/hm2b.js run --input` 的一个实参。把 `--reuse-baseline`、`--drivers`、`--new`、`--allow-local-gates` 及其值作为独立的 runner 实参，禁止将用户参数当作 shell 源码解释。',
          agent?.id ? `创建 run 时须把当前主控会话 ID 作为独立实参传入 \`--session-id ${JSON.stringify(String(agent.id))}\`，后续 status、submit 也使用同一会话。` : '',
          '独立迁移策略：未明确指定 --reuse-baseline 时，只从指定来源取码，禁止搜索兄弟工作区、复制旧 SDK、缓存输出、日志、驱动或判定。所有轮次只允许使用本轮的最终镜像及实测证据。已提交的步骤以本轮归档为准，禁止覆盖 blocked_drivers、清空 scenario_gaps 或改写历史运行号。',
          'D21x 全量迁移由执行器在 build 自动重建整个 native 固件。用 $Q/build/relink.json 和其中的 compile_log 填写本轮构建证据，对该镜像重跑预检和冻结验证计划。cases 必须使用 $Q/main.mjs --auto 的实际采集结果，失败按工作单回退、修复、重建、烧录、复测。T3 单独构建和实测，记录 --mini-native 后恢复主配置。',
          '2. 只传 `--reuse-baseline` 时省略 `--input`，从基线继承输入；显式传入三项时，平台、厂商源码和目标源码须与基线一致。基线必须已完成前 12 步，新批从 `driver-port` 开始。',
          '3. `--allow-local-gates` 启用本地平台门禁信任链，依赖 `.drvport/platforms/<平台>/checks/*.mjs` 同名 `.mjs.sha256` 边车；边车缺失或不一致时 runner 拒跑本地门禁，不得绕过校验直跑脚本。',
          '4. 若目标目录不存在 `.hm2b/bin/hm2b.js`，先调用工具 `oh_drvport_install` 安装能力包再执行；安装失败则如实报告，不模拟运行。',
          '5. 启动成功后，由 DSH drvport 自动续推钩子接管步骤推进：每步严格按 runner 下发的任务书执行，完成后执行 `node .hm2b/bin/hm2b.js submit --step <id>`，直至 validation 阶段收尾。',
          '用 oh_wsl_exec 单独调用 hm2b.js run / resume / submit，由插件自动安装并启动 `logs/hm2b/<run_id>/driver-batch`（下称 `$Q`）逐款队列。进入 driver-port 后以 `$Q/ledger.json` 与输出末尾 `[DSH_NEXT] <JSON>` 工作单（driver/action/attempt/max_attempts/failure_class/issues/files）为唯一逐款入口：`action=author` 时读 `$Q/plans/<驱动>.md`、`$Q/static/<驱动>/map.txt`、原版源码与登记内容写实际源码/回调，然后执行 `node "$Q/main.mjs" --compile` 自动增量编译并取下一款；`action=compile` 直接执行 `--compile`；`deferred` 款用 `node "$Q/main.mjs" --requeue <驱动>` 重新入队；`next=null` 时核对 deferred/hardware_blocked 后提交本步。命令登记优先显式 `$Q/registrations.json` / `.drvport/native-ab-registrations.json` / `logs/ab-plan/<驱动>.md` 的 `dsh-ab` 代码块，其次 `DSH_AB_EXPORT` 宏（两侧命令须不同且均在本轮 ELF 注册）。build 核对 `main.mjs --elf <ELF>` 的入链结果。cases 自动执行并可断点续跑，green-compare 自动比对；T3 需独立 mini-native 变体记录 `$Q/mini-native/variant.json`（`main.mjs --mini-native <artifactDir>`）。`plan.json` 缺失时按提示返回 driver-port 重新生成计划。只合并同一 run 证据，勿另挑少数命令。报告分别列出步骤、L1/L2/L3 实测覆盖和最终验收结果。',
          '6. **默认忠实原版逐款验收流程（`tasks/migrate-driver-port.md`），并发为可选加速**：默认由主控（带完整 Shell）以 `$Q/ledger.json` + `[DSH_NEXT]` 工作单按 `C0 → C1 → C2 → C3` 波次逐款推进，每款完成 `nm -u`、`hal-seq` diff、`node .drvport/platforms/<平台>/tools/native-static-check.mjs` 与增量 `.o` 编译验证（完成一款执行 `--compile` 自动取下一款）；切勿把几十款未验证驱动直接堆进 `build`。同一 `source_sig` 连续无进展达到 `max_attempts` 会 deferred 并跳到下一款，源码/登记变化后自动重新入队；已完成（verified）款不要重写。仅当用户显式开启 `/hm2b-parallel on` 时才可调用 `oh_drvport_parallel` 批内拆片加速（`write_paths` 须带 `.drvport/evidence/fetch.json` 实际 SDK 前缀，且每波次返回后主控仍须逐款补跑上述静态与编译验证）。D21x 以 38 款全部移植为目标，逐款完成源码、编译、纯度、HAL、链接及真实注册。先执行 `--auto` 自动生成匹配的 VE/WRI/SDMC/I2S 原生代码与回调。`board_limited` 只影响板测，继续迁移该款，`probe_repair` 先修复再 `--compile`。仅经共享 `classifyBlocker` 判定为硬件限制的款可隔离留痕记 `SKIP`：`kind ∈ {hardware_missing, board_variant, unsupported_in_sdk}`（历史数据需硬件-only 语义）+ 非空 reason + 项目内真实存在的 evidence 路径，且 reason 不得含占位/残余/部分/未完成/需重写/待实现/incomplete/partial/TODO 等软件语义；`display` 残余改写、`dce` 占位、`spinor` 需重写及覆盖缺口必须重新入队，不得当作硬件限制，勿调用全局 `hm2b pause`。收尾若存在合法 `SKIP` 驱动，切勿提交 `facts.final: true`（设 `false` 或省略并提供非空 `trim_note`/`trim_switch`，对齐 `verification_plan.mode="batch"`）。',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: `已启动 /hm2b-run（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}），已交由 drvport-architect 执行。${parallelSettings.enabled ? `（当前已持久化开启并发 max=${parallelSettings.maxConcurrency}；用 \`/hm2b-parallel off\` 可切换为默认单代理）` : ''}`,
      });
    },
  });

  // 2. /hm2b-status — Instant zero-LLM runner status query (defaults to current sessionId, preserves --json)
  safeRegister({
    name: 'hm2b-status',
    description: '查看当前驱动迁移 run 的步骤、最近活动和等待原因（无需调用模型，自动走 WSL 桥接）',
    input: { hint: '[--json | --session-id <id>]' },
    async handler({ agent, rawInput, signal }) {
      if (signal?.aborted) {
        return { kind: 'error', text: '命令已取消。' };
      }
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      const cleanedInput = stripInlineComment(rawInput);
      const parsedTokens = tokenizeCommandLine(cleanedInput);
      if (!parsedTokens.ok) {
        return { kind: 'error', text: parsedTokens.error };
      }
      const extraArgs = [...parsedTokens.tokens];
      const wantsJson = extraArgs.includes('--json');

      const installedState = await isDrvportInstalledInTarget(target);
      if (signal?.aborted) {
        return { kind: 'error', text: '命令已取消。' };
      }
      const where = target.mode === 'wsl' ? `WSL (${target.distro}) \`${target.linuxWorkdir}\`` : `\`${target.linuxWorkdir}\``;
      if (!installedState.installed) {
        if (wantsJson) {
          return {
            kind: 'error',
            text: JSON.stringify({
              ok: false,
              code: 'DRVPORT_NOT_INSTALLED',
              message: `drvport pack is not installed in ${target.linuxWorkdir}`,
            }),
          };
        }
        return {
          kind: 'success',
          text: [
            `当前目标目录（${where}）尚未安装驱动迁移能力包（缺少 \`.hm2b/bin/hm2b.js\`）。`,
            '可直接运行 `/hm2b-run d21x <厂商源码> <目标 LiteOS 源码>` 自动安装并启动，或运行 `/hm2b-wsl check` 检视环境。',
          ].join('\n'),
        };
      }

      // Default to current DSH session ID for multi-session isolation unless user passed --session-id explicitly
      const hasExplicitSession = extraArgs.some((a) => a === '--session-id' || a.startsWith('--session-id='));
      const sessionId = agent?.id ? String(agent.id).trim() : '';
      if (!hasExplicitSession && sessionId) {
        extraArgs.push('--session-id', sessionId);
      }

      const res = await runHm2bInTarget(target, ['status', ...extraArgs], { timeoutMs: 20_000, signal });
      if (signal?.aborted) {
        return { kind: 'error', text: '命令已取消。' };
      }
      const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');

      // Preserve raw structured JSON output when `--json` is explicitly requested
      if (wantsJson) {
        const jsonOut = res.stdout.trim() || res.stderr.trim();
        return {
          kind: res.exitCode === 0 ? 'success' : 'error',
          text: jsonOut || JSON.stringify({ ok: false, code: 'EMPTY_OUTPUT', exitCode: res.exitCode }),
        };
      }

      const prefix = target.mode === 'wsl' ? `[WSL:${target.distro} ${target.linuxWorkdir}]\n` : '';
      if (res.exitCode !== 0 && /no active run/i.test(combined)) {
        return {
          kind: 'success',
          text: [
            `${prefix}当前会话暂无运行中的驱动迁移 run（drvport 能力包已就绪）。`,
            '',
            '下一步：',
            '- 启动新迁移：`/hm2b-run d21x <厂商源码> <目标 LiteOS 源码>`',
            '- 查看环境与目录绑定：`/hm2b-wsl check` | 打开侧边栏：`/hm2b-ui`',
          ].join('\n'),
        };
      }
      if (res.exitCode !== 0 && !combined) {
        return { kind: 'error', text: `${prefix}执行 \`node .hm2b/bin/hm2b.js status\` 失败（exit=${res.exitCode}）。` };
      }
      return {
        kind: res.exitCode === 0 ? 'success' : 'error',
        text: `${prefix}${combined || '当前工作区暂无活跃的驱动迁移 run。'}`,
      };
    },
  });

  // 3. /hm2b-pause — Instant zero-LLM pause (aborts active parallel workers + runs `hm2b pause` + stops active turn)
  safeRegister({
    name: 'hm2b-pause',
    description: '立即暂停当前驱动迁移 run（零模型等待：即时中止活跃并发分片、调用 hm2b pause 并停止当前轮）',
    input: { hint: '[--wait-for-user --reason-code <code?> --note "<待办动作>"]' },
    async handler({ agent, rawInput, signal }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      const sessionId = agent?.id ? String(agent.id).trim() : '';
      const raw = rawInput.trim();
      const parsed = raw ? tokenizeCommandLine(raw) : { ok: true as const, tokens: [] as string[] };
      if (!parsed.ok) {
        return { kind: 'error', text: `参数解析失败：${parsed.error}` };
      }

      const installed = await isDrvportInstalledInTarget(target);
      if (!installed.installed) {
        const waveAbort = sessionId ? await drvportParallelManager.cancelWaveOrWorker(ctx, sessionId) : null;
        const cancelNote = waveAbort && waveAbort.cancelled.length > 0 ? `\n${waveAbort.message}` : '';
        return {
          kind: 'success',
          text: `当前目标目录（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}）尚未安装驱动迁移能力包。请先执行 \`/hm2b-run\` 或调用工具 \`oh_drvport_install\`。${cancelNote}`,
        };
      }

      const userTokens = parsed.tokens;
      const hasSessionArg = userTokens.some((t) => t === '--session-id' || t.startsWith('--session-id='));
      const wantsJson = userTokens.includes('--json');
      const pauseArgs = ['pause', ...userTokens];
      if (!hasSessionArg && sessionId) {
        pauseArgs.push('--session-id', sessionId);
      }
      if (!wantsJson) {
        pauseArgs.push('--json');
      }

      // Immediately abort queued/running parallel workers AND pause the hm2b runner in parallel,
      // without waiting for the Lead agent's current tool call (e.g. a long `oh_drvport_parallel` wave).
      const [waveAbort, pauseRes] = await Promise.all([
        sessionId
          ? drvportParallelManager.cancelWaveOrWorker(ctx, sessionId)
          : Promise.resolve({ ok: true, cancelled: [] as string[], message: '' }),
        runHm2bInTarget(target, pauseArgs, { timeoutMs: 12_000, signal }),
      ]);

      // Once runner state is paused (or active workers were cancelled), stop the blocked Lead turn immediately
      // so the UI stops spinning right away; because state is now `paused`, auto-continuation will not re-wake it.
      const anyAgent = agent as unknown as { status?: string; cancel?: (cause: { kind: 'user' }) => void } | undefined;
      let stoppedTurn = false;
      if (anyAgent && typeof anyAgent.cancel === 'function' && anyAgent.status !== 'idle') {
        try {
          anyAgent.cancel({ kind: 'user' });
          stoppedTurn = true;
        } catch {
          // ignore
        }
      }

      const stdout = pauseRes.stdout.trim();
      const stderr = pauseRes.stderr.trim();
      const combined = [stdout, stderr].filter(Boolean).join('\n');
      const prefix = target.mode === 'wsl' ? `[WSL:${target.distro} ${target.linuxWorkdir}]` : `[LOCAL ${target.linuxWorkdir}]`;

      if (wantsJson) {
        return {
          kind: pauseRes.exitCode === 0 ? 'success' : 'error',
          text: combined || `{"ok":false,"exit_code":${pauseRes.exitCode}}`,
        };
      }

      const lines: string[] = [];
      const terminalNotRunningMatch = /run is not running:\s*(paused|completed|cancelled|canceled)/i.exec(combined);
      if (pauseRes.exitCode === 0) {
        let summary = `${prefix} 已立即暂停当前驱动迁移 run。`;
        const env = parseJsonLine(stdout) as {
          run_id?: string;
          step?: string | null;
          data?: { status?: string; current_step_id?: string | null };
        } | null;
        if (env) {
          const statusLabel = env.data?.status ?? 'paused';
          const stepLabel = env.data?.current_step_id ?? env.step ?? undefined;
          summary = `${prefix} 已立即暂停 run${env.run_id ? ` \`${env.run_id}\`` : ''}（状态：\`${statusLabel}\`${stepLabel ? `，当前步骤：\`${stepLabel}\`` : ''}）。`;
        } else if (combined) {
          summary = `${prefix} 已暂停：\n${combined}`;
        }
        lines.push(summary);
      } else if (/no active run/i.test(combined)) {
        lines.push(`${prefix} 当前会话暂无运行中的驱动迁移 run。`);
      } else if (terminalNotRunningMatch) {
        const stateLabel = terminalNotRunningMatch[1].toLowerCase();
        lines.push(
          stateLabel === 'paused'
            ? `${prefix} 当前 run 已处于 \`paused\` 状态。`
            : `${prefix} 当前 run 已结束（状态：\`${stateLabel}\`），无需暂停。`,
        );
      } else {
        lines.push(`${prefix} 执行 \`hm2b pause\` 失败（exit=${pauseRes.exitCode}）：${combined || '无输出'}`);
      }

      if (waveAbort.cancelled.length > 0) {
        lines.push(`- ${waveAbort.message}`);
      }
      if (stoppedTurn) {
        lines.push('- 已立即中断当前阻塞的主控轮次（状态已落盘，后续可执行 `/hm2b-resume` 恢复）。');
      }

      const isOk =
        pauseRes.exitCode === 0 ||
        /no active run/i.test(combined) ||
        Boolean(terminalNotRunningMatch);
      return {
        kind: isOk ? 'success' : 'error',
        text: lines.join('\n'),
      };
    },
  });

  // 4. /hm2b-resume — Resume paused run
  safeRegister({
    name: 'hm2b-resume',
    description: '恢复已暂停的驱动迁移 run，可加 --retry 重试失败步骤',
    input: { hint: '[--retry]' },
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      if (!(await isDrvportInstalledInTarget(target)).installed) {
        return {
          kind: 'success',
          text: `当前目标目录（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}）尚未安装驱动迁移能力包。`,
        };
      }
      const extra = rawInput.trim();
      const execHint = target.mode === 'wsl' ? '（所有命令均通过 `oh_wsl_exec` 在 WSL 中执行）' : '';
      const currentSid = agent?.id ? String(agent.id).trim() : '';
      return wakeAgent(agent, {
        displayLine: extra ? `/hm2b-resume ${extra}` : '/hm2b-resume',
        contextSummary: '/hm2b-resume 恢复执行指令',
        instructions: [
          '# /hm2b-resume 命令',
          '',
          `请加载角色 skill "oh-role-drvport-architect"${execHint}：`,
          ...formatTargetHint(target),
          currentSid
            ? `1. 先执行 \`node .hm2b/bin/hm2b.js status --json --session-id ${JSON.stringify(currentSid)}\`（若当前会话无直接绑定的 run，再执行 \`node .hm2b/bin/hm2b.js status --json\`）获取目标 run 的 \`session_id\` 和等待原因。`
            : '1. 先执行 `node .hm2b/bin/hm2b.js status --json` 获取当前运行的 `session_id` 和等待原因。',
          currentSid
            ? `2. **会话一致性核对**：当前 DSH 会话 ID 为 \`${currentSid}\`。若 status 返回的 run \`session_id\` 与当前会话 ID 不一致，务必明确向用户告警（跨会话恢复时，DSH 自动续推钩子只追踪创建该 run 的原会话 ID；建议回到原会话恢复，或使用 \`/hm2b-run --reuse-baseline <run-id>\` 在当前会话承接基线）；如确需继续恢复该 run，仍须传入 status 返回的原 \`--session-id <run_session_id>\`。`
            : '',
          '3. 若上次暂停是等待人工操作，先核对用户已完成所记录的动作。',
          '4. **严禁裸续接历史子代理 & 核查磁盘真态**：恢复后如需继续并发迁移，**严禁调用 `send_message` 直接续接重启前或暂停前的 `agent-N` 旧分片**（会绕过写域护栏、触发并发 `scons` 互踩且侧边栏失联），一律重新调用 `oh_drvport_parallel(action="run", ...)` 派发（可在 task 中说明既有落盘文件避免重做）；同时请以源码树中实际存在的 `*_native.*` 文件为准，勿仅凭旧 `logs/halseq/` 无后缀文件或遗留 `driver-port.json` 跳过未落盘的批次（如 C0）。',
          '5. 将目标 run 的 `session_id` 作为单独参数传入 `node .hm2b/bin/hm2b.js resume --session-id <session_id>`（失败步骤重试加 `--retry`），然后按当前步骤继续执行。',
          extra ? `用户附加参数/说明：${extra}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: '已下发 /hm2b-resume 恢复指令。',
      });
    },
  });

  // 5. /hm2b-cancel — Cancel active run with confirmation
  safeRegister({
    name: 'hm2b-cancel',
    description: '取消当前驱动迁移 run 并置为终态（取消前需用户确认）',
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      if (!(await isDrvportInstalledInTarget(target)).installed) {
        return {
          kind: 'success',
          text: `当前目标目录（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}）尚未安装驱动迁移能力包。`,
        };
      }
      const extra = rawInput.trim();
      const execHint = target.mode === 'wsl' ? '（通过 `oh_wsl_exec` 在 WSL 中执行）' : '';
      const sidArg = agent?.id ? ` --session-id ${JSON.stringify(String(agent.id))}` : '';
      const hasActiveWave = Boolean(
        agent?.id && drvportParallelManager.getPanelState(ctx, String(agent.id)).activeWave,
      );
      const waveHint = hasActiveWave
        ? '（检测到当前有活跃并发波次，如需立即中止可先执行 `/hm2b-pause`）'
        : '';
      return wakeAgent(agent, {
        displayLine: extra ? `/hm2b-cancel ${extra}` : '/hm2b-cancel',
        contextSummary: '/hm2b-cancel 取消确认指令',
        instructions: [
          '# /hm2b-cancel 命令',
          '',
          '取消前必须先使用 `ask_user_question` 工具向用户确认一次（取消后 run 进入终态不可恢复）。',
          `用户明确确认后，执行 \`node .hm2b/bin/hm2b.js cancel${sidArg}\`${execHint}并向用户转述 runner 输出。`,
          extra ? `用户附加说明：${extra}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: `已下发 /hm2b-cancel（等待确认）。${waveHint}`,
      });
    },
  });

  // 6. /hm2b-wsl — Zero-LLM WSL binding inspection, switching, and environment probe
  safeRegister({
    name: 'hm2b-wsl',
    description: '查看/切换 WSL 桥接发行版与 Linux 工作目录，或执行 WSL 环境与 d21x 自检（无需调用模型）',
    input: { hint: '[status | list | set <distro> <linux-dir> | clear | check]' },
    async handler({ agent, rawInput, signal }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const sessionId = agent?.id ? String(agent.id) : '';
      const batch = parseSubcommandBatchStrict('hm2b-wsl', rawInput);

      const runOne = async (entry: { tokens: string[]; error?: string }): Promise<CommandResult> => {
        if (signal?.aborted) {
          return { kind: 'error', text: '命令已取消。' };
        }
        if (entry.error) {
          return { kind: 'error', text: entry.error };
        }
        const parts = entry.tokens;
        const sub = (parts[0] ?? 'status').toLowerCase();

        if (sub === 'list') {
          const distros = await listWslDistrosAsync({ bypassCache: true });
          if (distros.length === 0) {
            return { kind: 'success', text: '未检测到 WSL 发行版（或在非 Windows 环境运行）。' };
          }
          return {
            kind: 'success',
            text: [
              '本机 WSL 发行版：',
              ...distros.map((d) => `- ${d.isDefault ? '★ ' : '  '}\`${d.name}\`（${d.state}，WSL${d.version}）`),
              '',
              '切换命令：`/hm2b-wsl set <发行版> <Linux工作目录>`（例如 `/hm2b-wsl set Ubuntu-24.04 ~/work/d21x`）',
            ].join('\n'),
          };
        }

        if (sub === 'set') {
          const distro = parts[1];
          const linuxDir = parts[2];
          if (!distro || !linuxDir || parts.length > 3) {
            return {
              kind: 'error',
              text: '用法：`/hm2b-wsl set <发行版> <Linux工作目录>`（目录含空格请用引号包裹，如 `/hm2b-wsl set Ubuntu-24.04 "/home/user/my work"`）',
            };
          }
          if (signal?.aborted) {
            return { kind: 'error', text: '命令已取消。' };
          }
          const saved = saveWslBinding(cwd, distro, linuxDir);
          options?.onRefreshPanel?.(sessionId, 'wsl-binding-updated');
          return {
            kind: 'success',
            text: `已保存当前工作区的 WSL 桥接绑定：\n- 发行版：\`${saved.distro}\`\n- Linux 工作目录：\`${saved.linuxWorkdir}\``,
          };
        }

        if (sub === 'clear') {
          if (signal?.aborted) {
            return { kind: 'error', text: '命令已取消。' };
          }
          const cleared = clearWslBinding(cwd);
          if (cleared) options?.onRefreshPanel?.(sessionId, 'wsl-binding-cleared');
          return {
            kind: 'success',
            text: cleared ? '已清除当前工作区的自定义 WSL 绑定，恢复三级自动解析。' : '当前工作区没有自定义 WSL 绑定。',
          };
        }

        if (sub === 'check') {
          const target = resolveDrvportTarget(cwd);
          const report = await probeWslEnvironment(target, { runPlatformCheck: true, platform: 'd21x', signal });
          if (signal?.aborted) {
            return { kind: 'error', text: '命令已取消。' };
          }
          options?.onRefreshPanel?.(sessionId, 'wsl-env-checked');
          const lines = [
            `WSL 环境自检（${report.ok ? '就绪' : '存在缺失项'}）：`,
            `- 目标：${target.mode === 'wsl' ? `WSL \`${target.distro}\` → \`${target.linuxWorkdir}\`` : `本地 \`${target.linuxWorkdir}\``}`,
            `- OS：${report.os ?? '未知'} (${report.kernel ?? '-'})`,
            `- Node.js：${report.node ?? '未安装（必需 >= 20）'}`,
            `- Git：${report.git ?? '未安装'}`,
            `- Python2 / Python3：${report.python2 ?? '未检测到'} / ${report.python3 ?? '未检测到'}`,
            `- SCons：${report.scons ?? '未检测到'}`,
            `- drvport 能力包：${report.drvportInstalled ? '已安装' : '未安装（运行 /hm2b-run 时自动安装）'}`,
          ];
          if (report.platformCheckD21x) {
            lines.push(
              `- \`hm2b platform check d21x\`：${report.platformCheckD21x.ok ? 'PASS' : `FAIL (exit=${report.platformCheckD21x.exitCode})`}`,
            );
          }
          if (report.error) lines.push(`- 错误：${report.error}`);
          return { kind: report.ok ? 'success' : 'error', text: lines.join('\n') };
        }

        if (sub !== 'status') {
          return {
            kind: 'error',
            text: `未知子命令 \`${sub}\`。可用子命令：\`/hm2b-wsl status\` | \`/hm2b-wsl list\` | \`/hm2b-wsl set <distro> <linux-dir>\` | \`/hm2b-wsl clear\` | \`/hm2b-wsl check\``,
          };
        }

        const target = resolveDrvportTarget(cwd);
        const distros = await listWslDistrosAsync();
        const lines = [
          `当前驱动迁移执行目标：**${target.mode === 'wsl' ? `WSL (${target.distro})` : '本地直接执行'}**`,
          ...(target.mode === 'wsl'
            ? [
                `- 解析来源：\`${target.source}\``,
                `- Linux 工作目录：\`${target.linuxWorkdir}\``,
                `- Windows UNC 路径：\`${target.uncPath}\``,
              ]
            : [`- 工作目录：\`${target.linuxWorkdir}\``]),
          ...(distros.length > 0
            ? [`- 本机可用发行版：${distros.map((d) => `${d.isDefault ? '*' : ''}${d.name}`).join(', ')}`]
            : []),
          '',
          '常用子命令：`/hm2b-wsl list` | `/hm2b-wsl set <distro> <linux-dir>` | `/hm2b-wsl check`',
        ];
        return { kind: 'success', text: lines.join('\n') };
      };

      if (batch.length === 1) {
        return runOne(batch[0]);
      }

      const sections: string[] = [];
      let anyError = false;
      for (const entry of batch) {
        if (signal?.aborted) {
          anyError = true;
          sections.push('▶ 命令已取消，已停止执行剩余子命令。');
          break;
        }
        const res = await runOne(entry);
        if (signal?.aborted) {
          anyError = true;
          sections.push('▶ 命令已取消，已停止执行剩余子命令。');
          break;
        }
        if (res.kind === 'error') anyError = true;
        const label = entry.tokens.length > 0 ? `/hm2b-wsl ${entry.tokens.join(' ')}` : '/hm2b-wsl status';
        sections.push(`▶ ${label}\n${res.text ?? ''}`);
      }
      return {
        kind: anyError ? 'error' : 'success',
        text: sections.join('\n\n'),
      };
    },
  });

  // 7. /hm2b-ui — Open the native DSH Right Sidebar control panel (or fallback URL in headless/TUI)
  safeRegister({
    name: 'hm2b-ui',
    description: '打开 DevEco 驱动迁移原生右侧栏控制台（23 步全景、WSL 环境、控制与串口）',
    async handler({ agent }) {
      const sessionId = agent?.id ? String(agent.id) : '';
      const info = await options?.onOpenPanel?.(sessionId, 'hm2b-ui');
      const lines = [
        '已发送打开「DevEco 驱动迁移」原生右侧栏控制台的指令。',
        '提示：在 DSH Desktop / Web 界面中，也可以直接点击会话右上角展开右侧栏，从引导页选择「驱动迁移控制台」。',
      ];
      if (info?.fallbackUrl) {
        lines.push(`如当前运行在 TUI / 无 GUI 模式，可在浏览器打开备用控制台：${info.fallbackUrl}`);
      }
      return { kind: 'success', text: lines.join('\n') };
    },
  });

  // 8. /hm2b-parallel — Inspect/configure/stop controllable intra-step parallel subagents
  safeRegister({
    name: 'hm2b-parallel',
    description: '查看、配置或中止 drvport 步骤内并发子代理（status | on | off | max <1-8> | timeout <秒|0> | stop [shard]）',
    input: { hint: '[status | on | off | max <1-8> | timeout <秒|0=不限时> | stop [shard_id]]' },
    async handler({ agent, rawInput, signal }) {
      const sessionId = agent?.id ? String(agent.id) : '';
      const workspaceDir = resolveSessionDirectory(ctx, agent);
      const batch = parseSubcommandBatchStrict('hm2b-parallel', rawInput);

      const runOne = async (entry: { tokens: string[]; error?: string }): Promise<CommandResult> => {
        if (signal?.aborted) {
          return { kind: 'error', text: '命令已取消。' };
        }
        if (entry.error) {
          return { kind: 'error', text: entry.error };
        }
        const tokens = entry.tokens;
        const sub = (tokens[0] ?? 'status').toLowerCase();

        if (sub === 'on' || sub === 'enable') {
          const updated = drvportParallelManager.updateSettings(sessionId, { enabled: true }, workspaceDir);
          return {
            kind: 'success',
            text: `已开启 drvport 步骤内并发子代理（当前最大并发：${updated.maxConcurrency}，单分片超时：${formatParallelTimeout(updated.timeoutSec)}）。`,
          };
        }

        if (sub === 'off' || sub === 'disable') {
          const updated = drvportParallelManager.updateSettings(sessionId, { enabled: false }, workspaceDir);
          return {
            kind: 'success',
            text: `已关闭 drvport 步骤内并发子代理（后续步骤将纯串行执行；当前保留参数 max=${updated.maxConcurrency}）。`,
          };
        }

        if (sub === 'max' || sub === 'concurrency') {
          const n = Number(tokens[1]);
          if (!Number.isInteger(n) || n < 1 || n > 8) {
            return { kind: 'error', text: '用法：`/hm2b-parallel max <1-8>`（整数，范围 1 到 8）。' };
          }
          const updated = drvportParallelManager.updateSettings(sessionId, { maxConcurrency: n }, workspaceDir);
          return {
            kind: 'success',
            text: `已设置 drvport 并发上限为 **${updated.maxConcurrency}**（实际运行时会自动不超过 DSH 宿主 maxActiveSubagents）。`,
          };
        }

        if (sub === 'timeout') {
          const rawVal = (tokens[1] ?? '').trim().toLowerCase();
          const isUnlimited =
            rawVal === '0' || rawVal === 'off' || rawVal === 'none' || rawVal === 'unlimited' || rawVal === '不限时';
          const sec = isUnlimited ? 0 : Number(rawVal);
          if (!isUnlimited && (!Number.isSafeInteger(sec) || sec < 60 || sec > MAX_TIMEOUT_SEC)) {
            return {
              kind: 'error',
              text: '用法：`/hm2b-parallel timeout <秒数|0>`（输入 >= 60 的安全整数，或传 `0` / `off` 表示不限时；默认 2400s）。',
            };
          }
          const updated = drvportParallelManager.updateSettings(sessionId, { timeoutSec: sec }, workspaceDir);
          return {
            kind: 'success',
            text: `已设置 drvport 并发单分片超时为 **${formatParallelTimeout(updated.timeoutSec)}**。`,
          };
        }

        if (sub === 'stop' || sub === 'cancel') {
          const shardId = tokens[1]?.trim() || undefined;
          const res = await drvportParallelManager.cancelWaveOrWorker(ctx, sessionId, shardId);
          return { kind: res.ok ? 'success' : 'error', text: res.message };
        }

        if (sub !== 'status') {
          return {
            kind: 'error',
            text: `未知子命令 \`${sub}\`。可用子命令：\`/hm2b-parallel status\` | \`on\` | \`off\` | \`max <1-8>\` | \`timeout <秒|0>\` | \`stop [shard_id]\``,
          };
        }

        const state = drvportParallelManager.getPanelState(ctx, sessionId);
        const recSteps = Object.entries(RECOMMENDED_PARALLEL_STEPS)
          .map(([k, m]) => `\`${k}\`(${m})`)
          .join('、');
        const lines = [
          `drvport 步骤内并发子代理：**${state.enabled ? '已开启（可选加速模式）' : '已关闭（默认忠实单代理逐款验收模式）'}**`,
          `- 并发上限：\`${state.maxConcurrency}\`（DSH 宿主上限 \`${state.hostMaxConcurrency}\`，实际生效 \`${state.effectiveMaxConcurrency}\`）`,
          `- 单分片超时：\`${formatParallelTimeout(state.timeoutSec)}\` | 局部失败策略：\`collect_all\``,
          `- DSH 子代理运行时：${state.subagentsAvailable ? `就绪（provider: \`${state.providerName}\`）` : '未检测到活跃 provider'}`,
          `- 推荐并发步骤：${recSteps}`,
        ];
        if (state.activeWave) {
          const w = state.activeWave;
          lines.push(
            '',
            `当前活跃波次 \`${w.waveId}\`（step=\`${w.stepId}\`, mode=\`${w.mode}\`, 进度 ${w.completed}/${w.total}，运行中 ${w.running}，护栏拦截 ${w.totalGuardDenials} 次）：`,
          );
          for (const item of w.workers) {
            lines.push(
              `- \`${item.shardId}\` [${item.status}] ${item.elapsedSec}s${item.drivers.length ? ` | 驱动: ${item.drivers.join(',')}` : ''}${item.writePaths.length ? ` | 写域: ${item.writePaths.join(',')}` : ''}${item.guardDenials ? ` | 拦截: ${item.guardDenials}` : ''}`,
            );
          }
        } else if (state.recentWaves.length > 0) {
          const last = state.recentWaves[0];
          lines.push(
            '',
            `最近波次 \`${last.waveId}\`（step=\`${last.stepId}\`, ${last.completed}/${last.total} 完成, 阻塞 ${last.blocked}, 失败 ${last.failed}, 护栏拦截 ${last.totalGuardDenials} 次）。`,
          );
        }
        lines.push(
          '',
          '常用子命令：`/hm2b-parallel on` | `/hm2b-parallel off` | `/hm2b-parallel max <1-8>` | `/hm2b-parallel stop [shard_id]`',
        );
        return { kind: 'success', text: lines.join('\n') };
      };

      if (batch.length === 1) {
        return runOne(batch[0]);
      }

      const sections: string[] = [];
      let anyError = false;
      for (const entry of batch) {
        if (signal?.aborted) {
          anyError = true;
          sections.push('▶ 命令已取消，已停止执行剩余子命令。');
          break;
        }
        const res = await runOne(entry);
        if (signal?.aborted) {
          anyError = true;
          sections.push('▶ 命令已取消，已停止执行剩余子命令。');
          break;
        }
        if (res.kind === 'error') anyError = true;
        const label = entry.tokens.length > 0 ? `/hm2b-parallel ${entry.tokens.join(' ')}` : '/hm2b-parallel status';
        sections.push(`▶ ${label}\n${res.text ?? ''}`);
      }
      return {
        kind: anyError ? 'error' : 'success',
        text: sections.join('\n\n'),
      };
    },
  });

  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch {
        // ignore teardown errors
      }
    }
  };
}
