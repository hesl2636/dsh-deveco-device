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
import crypto from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { CommandResult, CommandRuntime } from '@deepseek-ai/dsh-commands';
import { getActiveConfig } from '../config.js';
import { resolveSessionDirectory } from '../dsh/tool-adapter.js';
import {
  drvportParallelManager,
  RECOMMENDED_PARALLEL_STEPS,
} from './parallel.js';
import {
  installDrvportPackInTarget,
  isDrvportInstalledInTarget,
  probeWslEnvironment,
  runHm2bInTarget,
} from '../wsl/bridge.js';
import {
  clearWslBinding,
  listWslDistros,
  resolveDrvportTarget,
  saveWslBinding,
  type DrvportExecutionTarget,
} from '../wsl/target.js';

type AgentUserMessage = Parameters<Agent['followup']>[0];

function createUserMessage(text: string): AgentUserMessage {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  }) as unknown as AgentUserMessage;
}

function createContextMessage(text: string, summary: string): AgentUserMessage {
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

function wakeAgent(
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
    // Inject internal workflow instructions as a collapsed context notice (hidden from user bubble),
    // and wake the turn with the user's clean slash command line as the visible user bubble.
    agentWithInject.inject!(createContextMessage(opts.instructions, opts.contextSummary));
    agent.followup(createUserMessage(opts.displayLine));
  } else {
    agent.followup(createUserMessage(`${opts.displayLine}\n\n${opts.instructions}`));
  }
  return opts.receiptText ? { kind: 'success', text: opts.receiptText } : { kind: 'success' };
}

/**
 * Strip shell-style inline `# ...` comments outside single/double quotes and URLs (`://...#anchor`).
 */
export function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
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

/**
 * Parse single- or multi-line input for zero-LLM subcommand handlers (e.g. when a user
 * pastes an entire README code block containing multiple `/hm2b-wsl ... # comment` lines).
 */
export function parseSubcommandBatch(commandName: string, rawInput: string): string[][] {
  const prefixRe = new RegExp(`^/${commandName}(?:\\s+|$)`, 'i');
  const lines = rawInput.split(/\r?\n/);
  const batch: string[][] = [];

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
    batch.push(body.split(/\s+/).filter(Boolean));
  }

  return batch.length > 0 ? batch : [[]];
}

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
      '工具使用约定：',
      '- 所有 `node .hm2b/bin/hm2b.js ...` 命令、源码拉取、交叉编译与 21 道 Linux 门禁统一使用工具 `oh_wsl_exec` 在 WSL 内执行；',
      '- Linux 源码阅读/编辑/检索统一使用工具 `oh_wsl_fs`（自动受写保护门禁约束）；',
      '- Windows 宿主机串口读取、AiBurn 烧录等宿主机动作继续使用本地工具（如 `oh_serial` / 本地命令）。',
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
      const wrapped: Parameters<CommandRuntime['register']>[0] = options?.onCommandResult
        ? {
            ...def,
            async handler(invocation) {
              const res = await def.handler(invocation);
              try {
                const sid = invocation.agent?.id ? String(invocation.agent.id) : '';
                options.onCommandResult?.(sid, def.name, res);
              } catch {
                // ignore feedback dispatch errors
              }
              return res;
            },
          }
        : def;
      const dispose = commands.register(wrapped);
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
          options?.onOpenPanel?.(String(agent.id), 'hm2b-run');
        } catch {
          // non-fatal
        }
      }

      return wakeAgent(agent, {
        displayLine: `/hm2b-run ${argsText}`,
        contextSummary: `/hm2b-run 23 步驱动迁移指令规约（${target.mode === 'wsl' ? `WSL:${target.distro}` : target.linuxWorkdir}）`,
        instructions: [
          '# /hm2b-run 命令：驱动迁移流水线入口',
          '',
          `请加载角色 skill "oh-role-drvport-architect"，按 23 步驱动迁移流水线（analysis → migration → validation）执行本次调用。`,
          installNotice,
          '',
          ...formatTargetHint(target),
          '',
          `本次调用的实际参数：\`${argsText}\``,
          '',
          '执行要求（严格遵守原工作流契约，不得跳过或改写步骤）：',
          '1. 将三个源码参数原样作为 `node .hm2b/bin/hm2b.js run --input` 的一个实参。把 `--reuse-baseline`、`--drivers`、`--new`、`--allow-local-gates` 及其值作为独立的 runner 实参，禁止将用户参数当作 shell 源码解释。',
          agent?.id ? `创建 run 时须把当前主控会话 ID 作为独立实参传入 \`--session-id ${JSON.stringify(String(agent.id))}\`，后续 status、submit 也使用同一会话。` : '',
          '2. 只传 `--reuse-baseline` 时省略 `--input`，从基线继承输入；显式传入三项时，平台、厂商源码和目标源码须与基线一致。基线必须已完成前 12 步，新批从 `driver-port` 开始。',
          '3. `--allow-local-gates` 启用本地平台门禁信任链，依赖 `.drvport/platforms/<平台>/checks/*.mjs` 同名 `.mjs.sha256` 边车；边车缺失或不一致时 runner 拒跑本地门禁，不得绕过校验直跑脚本。',
          '4. 若目标目录不存在 `.hm2b/bin/hm2b.js`，先调用工具 `oh_drvport_install` 安装能力包再执行；安装失败则如实报告，不模拟运行。',
          '5. 启动成功后，由 DSH drvport 自动续推钩子接管步骤推进：每步严格按 runner 下发的任务书执行，完成后执行 `node .hm2b/bin/hm2b.js submit --step <id>`，直至 validation 阶段收尾。',
          '6. **批内强制并发调度（覆盖旧单代理任务书串行限制）**：批间严格保持 `C0 → C1 → C2 → C3` 阶梯顺序；但当进入 `survey` / `osapi-scan` / `osapi-map`（`mode="readonly"`）或 `driver-port` / `consume` / `cases` / `integrate`（`mode="scoped_write"`）且待处理驱动/模块数 ≥ 2、并发未关闭时，**必须优先调用工具 `oh_drvport_parallel`** 按驱动切分互不重叠分片并发执行（插件自动实施写域硬锁、防 `index.lock`/`scons` 互踩与反作弊检查），收束后由主控代理统一合入共享文件并执行单次构建与 `hm2b submit`。',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: `已启动 /hm2b-run（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}），已交由 drvport-architect 执行。`,
      });
    },
  });

  // 2. /hm2b-status — Instant zero-LLM runner status query
  safeRegister({
    name: 'hm2b-status',
    description: '查看当前驱动迁移 run 的步骤、最近活动和等待原因（无需调用模型，自动走 WSL 桥接）',
    input: { hint: '[--json | --session-id <id>]' },
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      const installedState = await isDrvportInstalledInTarget(target);
      const where = target.mode === 'wsl' ? `WSL (${target.distro}) \`${target.linuxWorkdir}\`` : `\`${target.linuxWorkdir}\``;
      if (!installedState.installed) {
        return {
          kind: 'success',
          text: [
            `当前目标目录（${where}）尚未安装驱动迁移能力包（缺少 \`.hm2b/bin/hm2b.js\`）。`,
            '可直接运行 `/hm2b-run d21x <厂商源码> <目标 LiteOS 源码>` 自动安装并启动，或运行 `/hm2b-wsl check` 检视环境。',
          ].join('\n'),
        };
      }

      const cleanedInput = stripInlineComment(rawInput);
      const extraArgs = cleanedInput
        .split(/\s+/)
        .filter((part) => part.length > 0);
      const res = await runHm2bInTarget(target, ['status', ...extraArgs], { timeoutMs: 20_000 });
      const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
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

  // 3. /hm2b-pause — Pause current run
  safeRegister({
    name: 'hm2b-pause',
    description: '暂停当前驱动迁移 run，不推进步骤（支持 --wait-for-user / --reason-code / --note）',
    input: { hint: '[--wait-for-user --reason-code <code?> --note "<待办动作>"]' },
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const target = resolveDrvportTarget(cwd);
      if (!(await isDrvportInstalledInTarget(target)).installed) {
        return {
          kind: 'success',
          text: `当前目标目录（${target.mode === 'wsl' ? `WSL:${target.distro} ${target.linuxWorkdir}` : target.linuxWorkdir}）尚未安装驱动迁移能力包。请先执行 \`/hm2b-run\` 或调用工具 \`oh_drvport_install\`。`,
        };
      }
      const extra = rawInput.trim();
      const execHint = target.mode === 'wsl' ? '（通过 `oh_wsl_exec` 在 WSL 中执行）' : '';
      return wakeAgent(agent, {
        displayLine: extra ? `/hm2b-pause ${extra}` : '/hm2b-pause',
        contextSummary: '/hm2b-pause 暂停执行指令',
        instructions: [
          '# /hm2b-pause 命令',
          '',
          `请执行 \`node .hm2b/bin/hm2b.js pause\`${execHint}暂停当前 run，并向用户转述 runner 输出。`,
          extra ? `用户附加参数/说明：${extra}` : '',
          '需要等待人工操作时使用 `--wait-for-user --note "<待办动作>"`（可选 `--reason-code`：`burn_approval`、`brom_required`、`hardware_missing`、`code_failure`、`bench_contention`、`user_decision`）。',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: '已下发 /hm2b-pause 暂停指令。',
      });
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
      return wakeAgent(agent, {
        displayLine: extra ? `/hm2b-resume ${extra}` : '/hm2b-resume',
        contextSummary: '/hm2b-resume 恢复执行指令',
        instructions: [
          '# /hm2b-resume 命令',
          '',
          `请加载角色 skill "oh-role-drvport-architect"${execHint}：`,
          ...formatTargetHint(target),
          '1. 先执行 `node .hm2b/bin/hm2b.js status --json` 获取当前运行的 `session_id` 和等待原因。',
          '2. 若上次暂停是等待人工操作，先核对用户已完成所记录的动作。',
          '3. 将返回的 `session_id` 作为单独参数传入 `node .hm2b/bin/hm2b.js resume --session-id <session_id>`（失败步骤重试加 `--retry`），然后按当前步骤继续执行。',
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
      return wakeAgent(agent, {
        displayLine: extra ? `/hm2b-cancel ${extra}` : '/hm2b-cancel',
        contextSummary: '/hm2b-cancel 取消确认指令',
        instructions: [
          '# /hm2b-cancel 命令',
          '',
          '取消前必须先使用 `ask_user_question` 工具向用户确认一次（取消后 run 进入终态不可恢复）。',
          `用户明确确认后，执行 \`node .hm2b/bin/hm2b.js cancel\`${execHint}并向用户转述 runner 输出。`,
          extra ? `用户附加说明：${extra}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        receiptText: '已下发 /hm2b-cancel（等待确认）。',
      });
    },
  });

  // 6. /hm2b-wsl — Zero-LLM WSL binding inspection, switching, and environment probe
  safeRegister({
    name: 'hm2b-wsl',
    description: '查看/切换 WSL 桥接发行版与 Linux 工作目录，或执行 WSL 环境与 d21x 自检（无需调用模型）',
    input: { hint: '[status | list | set <distro> <linux-dir> | clear | check]' },
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const sessionId = agent?.id ? String(agent.id) : '';
      const batch = parseSubcommandBatch('hm2b-wsl', rawInput);

      const runOne = async (parts: string[]): Promise<CommandResult> => {
        const sub = (parts[0] ?? 'status').toLowerCase();

        if (sub === 'list') {
          const distros = listWslDistros({ bypassCache: true });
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
          if (!distro || !linuxDir) {
            return {
              kind: 'error',
              text: '用法：`/hm2b-wsl set <发行版> <Linux工作目录>`（例如 `/hm2b-wsl set Ubuntu-24.04 ~/work/d21x`）',
            };
          }
          const saved = saveWslBinding(cwd, distro, linuxDir);
          options?.onRefreshPanel?.(sessionId, 'wsl-binding-updated');
          return {
            kind: 'success',
            text: `已保存当前工作区的 WSL 桥接绑定：\n- 发行版：\`${saved.distro}\`\n- Linux 工作目录：\`${saved.linuxWorkdir}\``,
          };
        }

        if (sub === 'clear') {
          const cleared = clearWslBinding(cwd);
          if (cleared) options?.onRefreshPanel?.(sessionId, 'wsl-binding-cleared');
          return {
            kind: 'success',
            text: cleared ? '已清除当前工作区的自定义 WSL 绑定，恢复三级自动解析。' : '当前工作区没有自定义 WSL 绑定。',
          };
        }

        if (sub === 'check') {
          const target = resolveDrvportTarget(cwd);
          const report = await probeWslEnvironment(target, { runPlatformCheck: true, platform: 'd21x' });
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
        const distros = listWslDistros();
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
      for (const parts of batch) {
        const res = await runOne(parts);
        if (res.kind === 'error') anyError = true;
        const label = parts.length > 0 ? `/hm2b-wsl ${parts.join(' ')}` : '/hm2b-wsl status';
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
    description: '查看、配置或中止 drvport 步骤内并发子代理（status | on | off | max <1-8> | timeout <秒> | stop [shard]）',
    input: { hint: '[status | on | off | max <1-8> | timeout <60-1800> | stop [shard_id]]' },
    async handler({ agent, rawInput }) {
      const sessionId = agent?.id ? String(agent.id) : '';
      const batch = parseSubcommandBatch('hm2b-parallel', rawInput);

      const runOne = async (tokens: string[]): Promise<CommandResult> => {
        const sub = (tokens[0] ?? 'status').toLowerCase();

        if (sub === 'on' || sub === 'enable') {
          const updated = drvportParallelManager.updateSettings(sessionId, { enabled: true });
          return {
            kind: 'success',
            text: `已开启 drvport 步骤内并发子代理（当前最大并发：${updated.maxConcurrency}，单分片超时：${updated.timeoutSec}s）。`,
          };
        }

        if (sub === 'off' || sub === 'disable') {
          const updated = drvportParallelManager.updateSettings(sessionId, { enabled: false });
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
          const updated = drvportParallelManager.updateSettings(sessionId, { maxConcurrency: n });
          return {
            kind: 'success',
            text: `已设置 drvport 并发上限为 **${updated.maxConcurrency}**（实际运行时会自动不超过 DSH 宿主 maxActiveSubagents）。`,
          };
        }

        if (sub === 'timeout') {
          const sec = Number(tokens[1]);
          if (!Number.isInteger(sec) || sec < 60 || sec > 1800) {
            return { kind: 'error', text: '用法：`/hm2b-parallel timeout <60-1800>`（单分片超时秒数，范围 60 到 1800）。' };
          }
          const updated = drvportParallelManager.updateSettings(sessionId, { timeoutSec: sec });
          return {
            kind: 'success',
            text: `已设置 drvport 并发单分片超时为 **${updated.timeoutSec}s**。`,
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
            text: `未知子命令 \`${sub}\`。可用子命令：\`/hm2b-parallel status\` | \`on\` | \`off\` | \`max <1-8>\` | \`timeout <60-1800>\` | \`stop [shard_id]\``,
          };
        }

        const state = drvportParallelManager.getPanelState(ctx, sessionId);
        const recSteps = Object.entries(RECOMMENDED_PARALLEL_STEPS)
          .map(([k, m]) => `\`${k}\`(${m})`)
          .join('、');
        const lines = [
          `drvport 步骤内并发子代理：**${state.enabled ? '已开启' : '已关闭'}**`,
          `- 并发上限：\`${state.maxConcurrency}\`（DSH 宿主上限 \`${state.hostMaxConcurrency}\`，实际生效 \`${state.effectiveMaxConcurrency}\`）`,
          `- 单分片超时：\`${state.timeoutSec}s\` | 局部失败策略：\`collect_all\``,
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
      for (const tokens of batch) {
        const res = await runOne(tokens);
        if (res.kind === 'error') anyError = true;
        const label = tokens.length > 0 ? `/hm2b-parallel ${tokens.join(' ')}` : '/hm2b-parallel status';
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
