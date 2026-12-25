/**
 * Native DSH ToolDefinition for `oh_drvport_parallel`:
 * Controlled intra-step parallel subagent orchestration for the 23-step `drvport` pipeline.
 *
 * Registered directly with `@deepseek-ai/dsh-tools` (rather than `adaptToolFactory`)
 * so it has direct access to the exact live parent `Agent` (`exec.agent`) required by
 * `ctx.subagents.startActivation({ parent })`.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { resolveSessionDirectory } from '../dsh/tool-adapter.js';
import { resolveDrvportTarget } from '../wsl/target.js';
import {
  drvportParallelManager,
  formatParallelTimeout,
  RECOMMENDED_PARALLEL_STEPS,
  WRITE_FORBIDDEN_STEPS,
  type ParallelShardSpec,
  type ParallelWaveResult,
} from './parallel.js';

interface ParallelToolArgs {
  action?: 'run' | 'status' | 'cancel' | 'configure';
  step_id?: string;
  mode?: 'readonly' | 'scoped_write';
  shards?: Array<{
    shard_id?: string;
    label?: string;
    task?: string;
    drivers?: string[];
    write_paths?: string[];
  }>;
  max_concurrency?: number;
  timeout_sec?: number;
  shard_id?: string;
  enabled?: boolean;
}

const PARALLEL_OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
  additionalProperties: false,
};

function makeTextResult(text: string): { text: string } {
  return { text };
}

function formatWaveResult(res: ParallelWaveResult): string {
  const lines: string[] = [];
  if (res.error) {
    lines.push(`并发波次未启动：${res.error}`);
    return lines.join('\n');
  }

  lines.push(
    `并发波次 \`${res.waveId}\` 完成（step=\`${res.stepId}\`, mode=\`${res.mode}\`, 并发度=${res.concurrency}）：` +
      `成功 ${res.completed}/${res.total}，阻塞 ${res.blocked}，失败 ${res.failed}，超时 ${res.timedOut}，中止 ${res.aborted}，护栏拦截 ${res.totalGuardDenials} 次。`,
  );

  if (res.auditWarnings.length > 0) {
    lines.push('', '### 汇总反作弊与边界告警');
    for (const w of res.auditWarnings) {
      lines.push(`- ⚠ ${w}`);
    }
  }

  lines.push('', '### 各分片结果');
  for (const w of res.workers) {
    const statusIcon =
      w.status === 'completed' ? '✓' : w.status === 'timed_out' ? '⏱' : w.status === 'aborted' ? '⊘' : '✗';
    const drvStr = w.drivers.length > 0 ? ` [${w.drivers.join(', ')}]` : '';
    lines.push(`- ${statusIcon} **${w.shardId}**${drvStr} (${w.status}, ${w.durationSec}s, 拦截=${w.guardDenials})`);
    if (w.writePaths.length > 0) {
      lines.push(`  - 写域：${w.writePaths.map((p) => `\`${p}\``).join(', ')}`);
    }
    if (w.changedFiles.length > 0) {
      lines.push(`  - 改动文件：${w.changedFiles.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (w.summary) {
      lines.push(`  - 摘要：${w.summary}`);
    }
    if (w.evidenceDraft) {
      lines.push(`  - 证据草稿：${w.evidenceDraft}`);
    }
    if (w.error && w.error !== w.summary) {
      lines.push(`  - 错误：${w.error}`);
    }
    if (w.handoffNotes.length > 0) {
      lines.push(`  - 主控交接事项（handoff_notes）：${w.handoffNotes.join('；')}`);
    }
    if (w.blockers.length > 0) {
      const bType = w.blockerType ? ` [${w.blockerType}]` : '';
      lines.push(`  - 硬阻塞（hard_blockers${bType}）：${w.blockers.join('；')}`);
    }
    for (const warn of w.warnings) {
      lines.push(`  - ⚠ ${warn}`);
    }
  }

  if (!res.ok) {
    const hardBlocked = res.workers.filter(
      (w) =>
        w.status === 'blocked' &&
        (w.blockerType === 'hardware_missing' || w.blockerType === 'vendor_code_defect'),
    );
    const otherIncomplete = res.workers.filter(
      (w) =>
        w.status !== 'completed' &&
        !(w.status === 'blocked' && (w.blockerType === 'hardware_missing' || w.blockerType === 'vendor_code_defect')),
    );
    const completedIds = res.workers.filter((w) => w.status === 'completed').map((w) => w.shardId);
    if (hardBlocked.length > 0 && otherIncomplete.length === 0) {
      lines.push(
        '',
        `本波次包含硬件/厂商源码受限硬阻塞分片（${hardBlocked.map((w) => w.shardId).join(', ')}），请核对逐款台账，board_limited 只限制板测，保留改动并继续迁移该款，只有 hardware_blocked 可隔离留证；**保留并直接推进其余正常完成分片**（${completedIds.join(', ') || '无'}），切勿回滚整波或因单驱动硬件/厂商缺陷调用全局 hm2b pause。`,
      );
    } else {
      const retryIds = res.workers
        .filter((w) => w.status !== 'completed')
        .map((w) => w.shardId);
      lines.push(
        '',
        `本波次未全部完成。已保留正常完成分片（${completedIds.join(', ') || '无'}），请先核查阻塞/失败分片（${retryIds.join(', ') || '父任务已取消'}）：仅隔离台账确认 hardware_blocked 的款，板测受限仍须迁移，其余异常分片按需清理脏文件后单独重跑。`,
      );
    }
  } else if (res.auditWarnings.length > 0) {
    lines.push('', '请先核实审计告警，补齐验证后再推进步骤。');
  } else {
    lines.push(
      '',
      `下一步（**必做逐款验收**）：分片子代理无 Shell 权限。请主控代理复核上述结果与 handoff_notes、按需合入共享构建文件（SConscript/Kconfig），**立即逐款补跑 \`nm -u\`、\`hal-seq\` 差异、\`node .drvport/platforms/<platform>/tools/native-static-check.mjs\` 与增量 \`.o\` 编译验证**，确认本波全部绿灯后再派发下一批次（C0→C1→C2→C3）或调用 \`node .hm2b/bin/hm2b.js submit --step ${res.stepId}\`。`,
    );
  }

  return lines.join('\n');
}

export function createDrvportParallelToolDefinition(ctx: Context): ToolDefinition {
  return {
    name: 'oh_drvport_parallel',
    description:
      `23 步 drvport 流水线的受控步骤内并发子代理编排工具（底层调用 DSH ctx.subagents，自动施加写域隔离锁、防重校验、防 index.lock/scons 并发踩踏与反作弊检查）。\n` +
      `- action="run": 在当前步骤内派发一组互不重叠的分片子代理并发执行，全部收束后汇总返回给主控代理。\n` +
      `  - 推荐只读并发步骤（mode="readonly"）：${Object.entries(RECOMMENDED_PARALLEL_STEPS).filter(([, m]) => m === 'readonly').map(([k]) => k).join(', ')}\n` +
      `  - 推荐独占写域并发步骤（mode="scoped_write"）：${Object.entries(RECOMMENDED_PARALLEL_STEPS).filter(([, m]) => m === 'scoped_write').map(([k]) => k).join(', ')}\n` +
      `  - 禁止并发写的步骤：${[...WRITE_FORBIDDEN_STEPS].join(', ')}\n` +
      `- action="status": 查看当前会话并发配置与正在运行/最近完成的并发波次。\n` +
      `- action="cancel": 中止单个分片（传 shard_id）或整波次全部活跃分片。\n` +
      `- action="configure": 调整开关（enabled）、并发上限（max_concurrency: 1-8）或超时（timeout_sec: 默认 2400，0 表示不限时，>=60 无上限）。\n` +
      `- 负载均衡建议：遇到体量特别大的重度驱动（如 display），建议单独划为一个独立分片，避免与大量其他驱动捆绑导致长尾拖慢整波次。`,
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['run', 'status', 'cancel', 'configure'],
          description: '操作类型，默认 run',
        },
        step_id: {
          type: 'string',
          description: 'action=run 必填：当前正在执行的 hm2b 步骤 ID（如 survey / osapi-scan / osapi-map / driver-port / consume；cases 与 integrate 仅允许主控串行）',
        },
        mode: {
          type: 'string',
          enum: ['readonly', 'scoped_write'],
          description: 'action=run 必填：readonly=只读分析禁写；scoped_write=按每个分片的 write_paths 强隔离写入',
        },
        shards: {
          type: 'array',
          description: 'action=run 必填：互不重叠的分片任务列表（最多 16 个）',
          items: {
            type: 'object',
            properties: {
              shard_id: { type: 'string', description: '唯一分片 ID（字母/数字/.-_，如 drv-uart）' },
              label: { type: 'string', description: '可选短展示标题' },
              task: { type: 'string', description: '分片具体任务说明与验收标准' },
              drivers: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：本分片负责的驱动名列表（同波次不可重复）',
              },
              write_paths: {
                type: 'array',
                items: { type: 'string' },
                description: 'mode=scoped_write 必填：本分片独占的工作区相对路径前缀（各分片必须两两不相交，不可含 .hm2b / .drvport/evidence）',
              },
            },
            required: ['shard_id', 'task'],
            additionalProperties: false,
          },
        },
        max_concurrency: {
          type: 'integer',
          description: '可选：单次并发请求不得超过会话及宿主上限（1-8）',
        },
        timeout_sec: {
          type: 'integer',
          description: '可选：单分片超时秒数（默认 2400；传 0 表示不限时；>= 60 不设上限）',
        },
        shard_id: {
          type: 'string',
          description: 'action=cancel 可选：指定要中止的单个分片 ID；省略则中止整波次',
        },
        enabled: {
          type: 'boolean',
          description: 'action=configure 可选：开启或关闭并发子代理模式',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: PARALLEL_OUTPUT_SCHEMA,
      render(_args, value) {
        const text =
          value && typeof value === 'object' && 'text' in (value as Record<string, unknown>)
            ? String((value as { text?: unknown }).text ?? '')
            : String(value ?? '');
        return [{ type: 'text', text }];
      },
    },
    presentCall(args: unknown) {
      const a = (args ?? {}) as ParallelToolArgs;
      const act = a.action ?? 'run';
      if (act === 'run') {
        const count = Array.isArray(a.shards) ? a.shards.length : 0;
        return {
          card: 'generic',
          title: `并发派发 ${a.step_id ?? 'drvport'}（${count} 分片 / ${a.mode ?? 'readonly'}）`,
          kind: 'other',
        };
      }
      return {
        card: 'generic',
        title: `drvport 并发控制：${act}${a.shard_id ? ` (${a.shard_id})` : ''}`,
        kind: 'other',
      };
    },
    async execute(args: unknown, runCtx: ToolRunContext): Promise<{ text: string }> {
      if (!args || typeof args !== 'object' || Array.isArray(args)) return makeTextResult('无效的并发请求。');
      const a = args as ParallelToolArgs;
      const action = a.action ?? 'run';
      const parentAgent = runCtx?.agent;
      const sessionId = parentAgent ? String(parentAgent.id ?? '') : '';

      if (!sessionId || drvportParallelManager.isManagedWorker(sessionId)) {
        return makeTextResult('仅主控会话可以使用并发控制工具。');
      }
      if (action === 'status') {
        const state = drvportParallelManager.getPanelState(ctx, sessionId);
        const lines = [
          `drvport 并发子代理状态：${state.enabled ? '已开启' : '已关闭'}`,
          `- 并发上限：${state.maxConcurrency}（DSH 宿主上限 ${state.hostMaxConcurrency}，实际生效 ${state.effectiveMaxConcurrency}）`,
          `- 单分片超时：${formatParallelTimeout(state.timeoutSec)}`,
          `- DSH 子代理运行时：${state.subagentsAvailable ? `可用（provider=${state.providerName}）` : '不可用'}`,
          `- 当前活跃分片：${state.activeWorkers}`,
        ];
        if (state.activeWave) {
          lines.push(
            `- 活跃波次：${state.activeWave.waveId}（step=${state.activeWave.stepId}, mode=${state.activeWave.mode}, ${state.activeWave.completed}/${state.activeWave.total} 完成）`,
          );
          for (const w of state.activeWave.workers) {
            lines.push(`  - ${w.shardId}: ${w.status} (${w.elapsedSec}s, 拦截=${w.guardDenials})`);
          }
        }
        return makeTextResult(lines.join('\n'));
      }

      if (action === 'configure') {
        const wsDir = resolveSessionDirectory(ctx, parentAgent);
        const updated = drvportParallelManager.updateSettings(
          sessionId,
          {
            ...(typeof a.enabled === 'boolean' ? { enabled: a.enabled } : {}),
            ...(a.max_concurrency !== undefined ? { maxConcurrency: a.max_concurrency } : {}),
            ...(a.timeout_sec !== undefined ? { timeoutSec: a.timeout_sec } : {}),
          },
          wsDir,
        );
        return makeTextResult(
          `已更新 drvport 并发配置：${updated.enabled ? '已开启' : '已关闭'}，并发上限=${updated.maxConcurrency}，单分片超时=${formatParallelTimeout(updated.timeoutSec)}。`,
        );
      }

      if (action === 'cancel') {
        if ('shard_id' in a && (typeof a.shard_id !== 'string' || !a.shard_id.trim())) {
          return makeTextResult('中止单个分片必须指定非空 shard_id。');
        }
        const res = await drvportParallelManager.cancelWaveOrWorker(ctx, sessionId, a.shard_id?.trim());
        return makeTextResult(res.message);
      }

      // action === 'run'
      if (action !== 'run' || !parentAgent || typeof a.step_id !== 'string' ||
          (a.mode !== 'readonly' && a.mode !== 'scoped_write')) {
        return makeTextResult('派发需要有效的父会话、step_id 和 mode。');
      }
      const hostDir = resolveSessionDirectory(ctx, parentAgent);
      const target = resolveDrvportTarget(hostDir);
      const shards: ParallelShardSpec[] = Array.isArray(a.shards)
        ? a.shards.map((s, idx) => ({
            shardId: s?.shard_id?.trim() || `shard-${idx + 1}`,
            label: s?.label,
            task: s?.task ?? '',
            drivers: s?.drivers,
            writePaths: s?.write_paths,
          }))
        : [];

      const waveResult = await drvportParallelManager.runWave({
        ctx,
        parentAgent,
        target,
        plan: {
          stepId: a.step_id,
          mode: a.mode,
          shards,
          maxConcurrency: a.max_concurrency,
          timeoutSec: a.timeout_sec,
        },
        signal: runCtx?.signal,
      });

      return makeTextResult(formatWaveResult(waveResult));
    },
  };
}
