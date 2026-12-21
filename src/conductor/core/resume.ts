import { type TaskGraph, type TaskState, type RiskLevel, isTerminal } from './dag';
import { PERCENT, HIGH_RISK_LEVELS, DISPATCH_TOOL } from './constants';

export interface ResumableDecision {
  pick: TaskGraph | null
  candidates: TaskGraph[]
}

const UNKNOWN_CHIP = 'unknown';

const IN_FLIGHT_STATES: readonly TaskState[] = ['running', 'blocked', 'reviewing'];
const INTERRUPTED_STATES: readonly TaskState[] = ['running', 'blocked', 'failed', 'reviewing'];

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

const DISPATCH_ACTION_NEXT = 'next';

const GATE_OK = 'ok';
const GATE_NOT_PASSED = '未过';
const GATE_MISSING_PREFIX = '缺';

const RELATIVE_TIME_SUFFIX = {
  minute: 'm前',
  hour: 'h前',
  day: 'd前',
} as const;

export function selectResumableRun(graphs: TaskGraph[]): ResumableDecision {
  const candidates = graphs.filter((g) => !isTerminal(g));
  if (candidates.length === 1) {
    return { pick: candidates[0], candidates };
  }
  return { pick: null, candidates };
}

export type StatusTag = 'interrupted' | 'draft_unconfirmed' | 'has_failed';

export interface CandidateDigest {
  run_id: string
  name: string
  chip: string
  system_level: string
  status_tag: StatusTag
  progress_pct: number
  done: number
  total: number
  interrupted_nodes: { id: string; name: string; state: TaskState; risk?: RiskLevel }[]
  confirmed: boolean
  updated_at: string
}

const STATUS_LABEL: Record<StatusTag, string> = {
  interrupted: '⏸被中断',
  draft_unconfirmed: '📋草稿未确认',
  has_failed: '⚠有失败',
};

const TASK_STATE_LABEL: Partial<Record<TaskState, string>> = {
  reviewing: 'reviewing/待门4验收',
};

export function digestRun(g: TaskGraph): CandidateDigest {
  const nodes = Array.from(g.nodes.values());
  const done = nodes.filter((n) => n.state === 'done').length;
  const total = nodes.length;
  const hasInFlight = nodes.some((n) => IN_FLIGHT_STATES.includes(n.state));
  const hasFailed = nodes.some((n) => n.state === 'failed');
  const allPending = nodes.every((n) => n.state === 'pending');
  const status_tag: StatusTag = hasFailed
    ? 'has_failed'
    : (done > 0 || hasInFlight) && !allPending
      ? 'interrupted'
      : 'draft_unconfirmed';
  const interrupted_nodes = nodes
    .filter((n) => INTERRUPTED_STATES.includes(n.state))
    .map((n) => ({
      id: n.id, name: n.name, state: n.state,
      risk: HIGH_RISK_LEVELS.includes(n.risk) ? n.risk : undefined,
    }));
  return {
    run_id: g.id, name: g.name,
    chip: g.params?.chip ?? UNKNOWN_CHIP,
    system_level: g.system_level,
    status_tag,
    progress_pct: total > 0 ? Math.round((done / total) * PERCENT) : 0,
    done, total, interrupted_nodes,
    confirmed: g.confirmed, updated_at: g.updated_at,
  };
}

export function formatCandidateCard(d: CandidateDigest, relativeTo: Date = new Date()): string {
  const label = STATUS_LABEL[d.status_tag];
  const head = `${d.run_id} | ${label} | ${d.progress_pct}% (done ${d.done}/${d.total}) | ${d.name} | ${d.chip}/${d.system_level} | ${relativeTime(d.updated_at, relativeTo)}`;
  let point: string;
  if (d.interrupted_nodes.length > 0) {
    const n = d.interrupted_nodes[0];
    const risk = n.risk ? `[⚠${n.risk}]` : '';
    const stateLabel = TASK_STATE_LABEL[n.state] ?? n.state;
    point = `↳ 中断点: ${n.id}(${n.name}) ${stateLabel}${risk} · ${d.done} done`;
  } else if (!d.confirmed) {
    point = `↳ 全 pending · graph.confirmed=false(门2未过)`;
  } else {
    point = `↳ 全 pending · confirmed=true`;
  }
  return `${head}\n${point}`;
}

/**
 * 解析 updated_at 时间戳为毫秒。格式契约见 dag.ts nowStamp：北京时间 "yyyy-mm-dd hh:mm:ss"，非 ISO——
 * 禁止裸 new Date()（TZ≠UTC+8 的机器上按本地时区解析，偏差 8 小时）。按 UTC+8 显式换算；
 * 旧版 ISO 格式（含 T/Z）回落到标准解析。
 */
function parseStampMs(stamp: string): number {
  const m = stamp.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!m) {
    return new Date(stamp).getTime();
  }
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

function relativeTime(iso: string, now: Date): string {
  const then = parseStampMs(iso);
  const diff = now.getTime() - then;
  const min = Math.round(diff / MS_PER_MINUTE);
  if (min < MINUTES_PER_HOUR) {
    return `${min}${RELATIVE_TIME_SUFFIX.minute}`;
  }
  const hr = Math.round(min / MINUTES_PER_HOUR);
  if (hr < HOURS_PER_DAY) {
    return `${hr}${RELATIVE_TIME_SUFFIX.hour}`;
  }
  return `${Math.round(hr / HOURS_PER_DAY)}${RELATIVE_TIME_SUFFIX.day}`;
}

export interface ResumeInput {
  run_id: string
  name: string
  chip: string
  system_level: string
  progress_pct: number
  done: number
  total: number
  requeued: { id: string; task: string }[]
  blockedKept: { id: string; name: string }[]
  gate2Ok: boolean
  gate3Missing: string[]
  nextNodeId: string | null
  nextNodeName: string | null
}

export function formatResumeDirective(r: ResumeInput): string {
  const lines: string[] = [];
  lines.push('恢复完成。你处于步骤 3（调度循环）。');
  lines.push(`run: ${r.run_id} | ${r.name} | ${r.chip}/${r.system_level} | ${r.progress_pct}% (done ${r.done}/${r.total})`);
  if (r.requeued.length > 0) {
    lines.push(`中断重排队：${r.requeued.map((n) => n.id).join(', ')}（重做前先核对 ledger/checkpoint 与预期产物，已做完可直接 complete）`);
  } else {
    lines.push('中断重排队：（无）');
  }
  if (r.blockedKept.length > 0) {
    lines.push(`仍 blocked：${r.blockedKept.map((n) => `${n.id}(${n.name})`).join(', ')}（需显式解除：complete 或 rollback）`);
  }
  const gate2 = r.gate2Ok ? GATE_OK : GATE_NOT_PASSED;
  const gate3 = r.gate3Missing.length === 0 ? GATE_OK : `${GATE_MISSING_PREFIX} ${r.gate3Missing.join(',')}`;
  lines.push(`门状态：门2 ${gate2} / 门3 ${gate3} / 门1 <由 Agent 确认 PROJECT.md confirmed>`);
  if (r.nextNodeId) {
    lines.push(`下一个执行：[${r.nextNodeId}] ${r.nextNodeName ?? ''}`);
    lines.push(`→ 调 ${DISPATCH_TOOL}(action=${DISPATCH_ACTION_NEXT}, run_id=${r.run_id}) 执行，之后 complete→next 循环直到 completed:true/terminal:true。`);
  } else {
    lines.push('下一个执行：（无可调度节点——全部完成或终态）');
  }
  return lines.join('\n');
}
