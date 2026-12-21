/**
 * Registers OpenHarmony southbound slash commands into DSH `ctx.commands`.
 *
 * Avoids colliding with DSH's built-in `/feedback` (`@deepseek-ai/dsh-command-feedback`)
 * by naming the case-library promotion command `/oh-feedback`.
 */
import crypto from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { CommandResult, CommandRuntime } from '@deepseek-ai/dsh-commands';
import { getActiveConfig } from '../config.js';
import { createTool as createConductorStatus } from '../tools/conductor_status.js';
import {
  registerDrvportCommands,
  type RegisterDrvportCommandsOptions,
} from '../drvport/register-drvport.js';
import { resolveSessionDirectory } from './tool-adapter.js';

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
    agentWithInject.inject!(createContextMessage(opts.instructions, opts.contextSummary));
    agent.followup(createUserMessage(opts.displayLine));
  } else {
    agent.followup(createUserMessage(`${opts.displayLine}\n\n${opts.instructions}`));
  }
  return opts.receiptText ? { kind: 'success', text: opts.receiptText } : { kind: 'success' };
}

export function registerAllCommands(
  ctx: Context,
  drvportOptions?: RegisterDrvportCommandsOptions,
): () => void {
  const commands = (ctx as unknown as { commands?: CommandRuntime }).commands;
  if (!commands || typeof commands.register !== 'function') {
    return () => {};
  }

  const disposers: Array<() => void> = [];
  const cfg = getActiveConfig();

  const safeRegister = (def: Parameters<CommandRuntime['register']>[0]) => {
    try {
      const wrapped: Parameters<CommandRuntime['register']>[0] = drvportOptions?.onCommandResult
        ? {
            ...def,
            async handler(invocation) {
              const res = await def.handler(invocation);
              try {
                const sid = invocation.agent?.id ? String(invocation.agent.id) : '';
                drvportOptions.onCommandResult?.(sid, def.name, res);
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
        'dsh-deveco-device: skipped command /%s (%s)',
        def.name,
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  // 0. Register L1-AI-Adapter 23-step drvport slash commands (/hm2b-run, /hm2b-status, /hm2b-pause, /hm2b-resume, /hm2b-cancel, /hm2b-wsl, /hm2b-ui)
  disposers.push(registerDrvportCommands(ctx, drvportOptions));

  // 1. /chipadapt — Start OpenHarmony chip adaptation / XTS conductor flow
  safeRegister({
    name: 'chipadapt',
    description: '启动 OpenHarmony 芯片适配 / XTS 编排工作流（Conductor DAG）',
    input: { hint: '<芯片名或适配目标，如 nrf52832 并通过 XTS 测试>' },
    async handler({ agent, rawInput }) {
      const goal = rawInput.trim() || '对当前 OpenHarmony 工程执行芯片适配';
      return wakeAgent(agent, {
        displayLine: rawInput.trim() ? `/chipadapt ${rawInput.trim()}` : '/chipadapt',
        contextSummary: '/chipadapt Conductor 编排指令',
        instructions: [
          `请加载 skill "oh-role-conductor" 并按 Conductor 编排协议启动 OpenHarmony 芯片适配任务。`,
          `用户目标：${goal}`,
          `第一步：加载 skill "task-intake" 并调用 intake_form(op="start") 收集 TaskContext，不要跳过门控确认（门 1/2/4 统一使用 ask_user_question）。`,
        ].join('\n'),
        receiptText: `已启动 /chipadapt（${goal}），正在交由 Conductor 编排执行。`,
      });
    },
  });

  // 2. /oh-review (and optional alias /code-review)
  const reviewHandler: Parameters<CommandRuntime['register']>[0]['handler'] = async ({ agent, rawInput }) => {
    const target = rawInput.trim();
    return wakeAgent(agent, {
      displayLine: target ? `/oh-review ${target}` : '/oh-review',
      contextSummary: '/oh-review 南向代码检视指令',
      instructions: [
        `请加载 skill "oh-conventions-review" 和 "oh-role-code-reviewer"，对当前 OpenHarmony 工程执行代码检视并落盘到 .conductor/reviews/。`,
        target ? `检视目标：${target}` : `未指定参数：请先使用 ask_user_question 询问用户要检视 git diff 变更还是指定文件/目录路径。`,
      ].join('\n'),
      receiptText: `已启动代码检视${target ? `（目标：${target}）` : ''}。`,
    });
  };
  safeRegister({
    name: 'oh-review',
    description: '执行 OpenHarmony 南向代码规范与架构检视',
    input: { hint: '[--diff [ref] | <文件或目录路径>]' },
    handler: reviewHandler,
  });

  // 3. /oh-debug (and optional alias /debug)
  const debugHandler: Parameters<CommandRuntime['register']>[0]['handler'] = async ({ agent, rawInput }) => {
    const symptom = rawInput.trim();
    return wakeAgent(agent, {
      displayLine: symptom ? `/oh-debug ${symptom}` : '/oh-debug',
      contextSummary: '/oh-debug 故障调测指令',
      instructions: [
        `请加载 skill "validate" 与角色 "oh-role-debug-agent"，启动 OpenHarmony L0 故障调测流程（先查双层案例库、再分诊、编译/烧录复现、寄存器/日志定位、门控确认修复与回归签收，报告落盘到 .conductor/debug/）。`,
        symptom ? `故障现象：${symptom}` : `未指定故障现象：请先检查工程改动并按 debug 流程自动分流或使用 ask_user_question 补全现象。`,
      ].join('\n'),
      receiptText: `已启动故障调测流程${symptom ? `（${symptom}）` : ''}。`,
    });
  };
  safeRegister({
    name: 'oh-debug',
    description: '启动 OpenHarmony L0 故障定位与回归调测',
    input: { hint: '[故障现象描述，如 编译报错 / HardFault / XTS 失败]' },
    handler: debugHandler,
  });

  // 4. /oh-feedback — Case library promotion (avoids built-in DSH /feedback)
  safeRegister({
    name: 'oh-feedback',
    description: '将排障或适配经验沉淀到双层芯片案例库（preview → 确认 → oh_feedback execute）',
    input: { hint: '<.md 文件路径 | 目录路径 | 反馈文本>' },
    async handler({ agent, rawInput }) {
      const input = rawInput.trim();
      if (!input) {
        return {
          kind: 'success',
          text: [
            '请在聊天输入框提供以下任意一种反馈内容，或重新运行 `/oh-feedback <内容>`：',
            '1. `.md` 文件路径（如 `.conductor/cases/<chip>/.drafts/compile/xxx.md`）',
            '2. 包含 Markdown 草稿的目录路径',
            '3. 直接粘贴问题与修复经验文本',
          ].join('\n'),
        };
      }
      return wakeAgent(agent, {
        displayLine: `/oh-feedback ${input}`,
        contextSummary: '/oh-feedback 案例沉淀指令',
        instructions: [
          `请执行芯片案例库沉淀流程（使用工具 oh_feedback，严禁跳过 preview 直接 execute）：`,
          `反馈输入：${input}`,
          `按模板校验并拆分为 case 或 adaptation，先调用 oh_feedback(mode="preview") 展示完整变更方案，待用户经 ask_user_question 明确确认后再调用 oh_feedback(mode="execute", user_confirmed=true)。`,
        ].join('\n'),
        receiptText: '已进入案例沉淀预览流程（oh_feedback preview）。',
      });
    },
  });

  // 5. /oh-keil — OHOS to Keil MDK conversion / open
  safeRegister({
    name: 'oh-keil',
    description: 'OHOS L0 Cortex-M 工程一键转 Keil MDK 工程或打开已转换工程',
    input: { hint: '[convert --out ... --sdk ... --pkg ... | open <工程.uvprojx>]' },
    async handler({ agent, rawInput }) {
      const argsText = rawInput.trim();
      return wakeAgent(agent, {
        displayLine: argsText ? `/oh-keil ${argsText}` : '/oh-keil',
        contextSummary: '/oh-keil Keil 工程转换指令',
        instructions: [
          `请加载 skill "oh-keil" 并使用工具 oh_keil 处理用户的 Keil 工程请求。`,
          argsText ? `用户输入：${argsText}` : `未指定参数：请使用 ask_user_question 确认是执行 convert（需 out/sdk/pkg/uvprojx）还是 open（需 .uvprojx 路径）。`,
        ].join('\n'),
        receiptText: `已启动 /oh-keil${argsText ? `（${argsText}）` : ''}。`,
      });
    },
  });

  // 6. /oh-status — Instant zero-LLM status view of active Conductor DAG runs
  safeRegister({
    name: 'oh-status',
    description: '即时查看当前 OpenHarmony 工程的 Conductor DAG 进度与台账摘要（无需调用模型）',
    input: { hint: '[run_id | list]' },
    async handler({ agent, rawInput }) {
      const cwd = resolveSessionDirectory(ctx, agent);
      const statusTool = createConductorStatus(cwd);
      const arg = rawInput.trim();
      const toolArgs =
        arg === 'list'
          ? { action: 'list' }
          : arg
            ? { action: 'status', run_id: arg }
            : { action: 'status' };
      try {
        const res = await statusTool.execute(toolArgs as never, {});
        const text = typeof res === 'string' ? res : res.content;
        return { kind: 'success', text };
      } catch (error) {
        return {
          kind: 'error',
          text: `查询 Conductor 状态失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  });

  // Optional legacy aliases (/code-review, /debug) when enabled
  if (cfg.enableLegacyCommandAliases !== false) {
    safeRegister({
      name: 'code-review',
      description: '（别名 → /oh-review）执行 OpenHarmony 代码检视',
      input: { hint: '[--diff [ref] | <文件或目录路径>]' },
      handler: reviewHandler,
    });
    safeRegister({
      name: 'debug',
      description: '（别名 → /oh-debug）启动 OpenHarmony L0 故障调测',
      input: { hint: '[故障现象描述]' },
      handler: debugHandler,
    });
  }

  return () => {
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch { /* ignore teardown errors */ }
    }
  };
}
