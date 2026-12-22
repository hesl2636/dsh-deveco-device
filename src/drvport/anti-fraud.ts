/**
 * Zero-trust anti-fraud & pinmux safety guardrails for `hm2b submit`.
 *
 * Enforces hard code-level blocks in `tools/pre-execute` (without modifying any
 * of the 611 verbatim files in `assets/drvport/`) to prevent silent boot failures,
 * fabricated placeholder/fixture evidence, incomplete `consume` passes, and mass
 * `SKIP` closeouts from being rubber-stamped as `23/23 completed`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execArgvInTarget } from '../wsl/bridge.js';
import type { DrvportExecutionTarget } from '../wsl/target.js';

export interface AntiFraudVerdict {
  blocked: boolean;
  code?: string;
  reason?: string;
}

const SHELL_SUBMIT_TOOL_RE = /^(?:oh_wsl_exec|bash|shell|exec|command|run_command|terminal|powershell|pwsh|sh|cmd|zsh)$/i;
const HM2B_SUBMIT_RE = /\bhm2b(?:\.js)?\s+submit\b/i;
const STEP_FLAG_RE = /--step(?:=|\s+)["'`]?([a-z0-9_-]+)["'`]?/i;

const PLACEHOLDER_EVIDENCE_RE =
  /\b(?:provisional\s+gate\s+fixture|synthetic\s+placeholders?|placeholder\s+(?:logs?|results?|evidence|fixtures?)|gate\s+fixture|not\s+(?:a\s+)?valid\s+board\s+results?|no\s+board\s+a\/b\s+execution)\b|占位\s*(?:fixture|日志|数据|结果)|假\s*A\/B|不是真实板测|伪造(?:板测|日志|证据)/i;

const INCOMPLETE_CONSUME_RE =
  /\b[1-9]\d*\s+files?\s+still\s+contain\s+(?:forbid(?:den)?|rt)\b|full\s+consumer\s+migration\b[\s\S]{0,60}\bnot\s+performed\b|\bsample\s+only\b|未迁移完成/i;

const PINMUX_CONFLICT_RULES: ReadonlyArray<{
  uartKey: string;
  badKey: string;
  pin: string;
  detail: string;
}> = [
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_GPAI0',
    pin: 'PA.0 (UART0_TX)',
    detail: 'd21x pinmux.c 中 GPAI0 会把 PA.0 从 UART0_TX (func=5) 覆盖为模拟 ADC (func=2)，导致重启后串口彻底静默 0 字节！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_GPAI1',
    pin: 'PA.1 (UART0_RX)',
    detail: 'd21x pinmux.c 中 GPAI1 会把 PA.1 从 UART0_RX (func=5) 覆盖为模拟 ADC (func=2)，导致串口无法接收输入！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_PSADC0',
    pin: 'PA.0 (UART0_TX)',
    detail: 'd21x pinmux.c 中 PSADC0 会把 PA.0 从 UART0_TX (func=5) 覆盖为 func=3，导致串口输出静默 0 字节！',
  },
  {
    uartKey: 'CONFIG_AIC_USING_UART0',
    badKey: 'CONFIG_AIC_USING_PSADC1',
    pin: 'PA.1 (UART0_RX)',
    detail: 'd21x pinmux.c 中 PSADC1 会把 PA.1 从 UART0_RX (func=5) 覆盖为 func=3，导致串口无法接收输入！',
  },
];

function isConfigEnabled(configText: string, key: string): boolean {
  const re = new RegExp(`^\\s*${key}=y\\b`, 'm');
  return re.test(configText);
}

const POWER_OFF_FRAME_RE = /\bA0[\s:,-]*01[\s:,-]*00[\s:,-]*A1\b|\bA00100A1\b/i;
const POWER_CYCLE_COOLDOWN_MS = 10 * 60 * 1000;
const lastPowerOffBySession = new Map<string, number>();

export function resetPowerCycleGuard(sessionId?: string): void {
  if (sessionId) lastPowerOffBySession.delete(sessionId);
  else lastPowerOffBySession.clear();
}

/**
 * Prevent agents from blindly power-cycling the board relay (e.g. COM5 `A00100A1`)
 * repeatedly without checking whether `serialhub` simply needs restarting.
 */
export function guardPowerCycleCommand(
  sessionId: string | null | undefined,
  toolName: string,
  toolInput: unknown,
  nowMs = Date.now(),
): AntiFraudVerdict {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return { blocked: false };
  const cmd = extractCommandText(toolInput);
  if (!cmd || !POWER_OFF_FRAME_RE.test(cmd)) return { blocked: false };
  if (/\bDEVECO_ALLOW_POWER_CYCLE=1\b/.test(cmd)) return { blocked: false };

  const key = sessionId?.trim() || '__global__';
  const prev = lastPowerOffBySession.get(key);
  if (prev !== undefined && nowMs - prev < POWER_CYCLE_COOLDOWN_MS) {
    const elapsedSec = Math.round((nowMs - prev) / 1000);
    return {
      blocked: true,
      code: 'DRVPORT_POWER_CYCLE_SPAM',
      reason: `拦截重复断电指令（距上次 COM5 断电仅 ${elapsedSec}s，冷却期 600s）：严禁反复断电/上电折腾开发板或重启 AiBurn！请先检查 \`serialhub\` 进程与 \`status.txt\`（\`open=1\`），必要时仅重拉 \`serialhub\` 后直接发回车 / \`version\` / \`help\` 进入 \`aic />\`；如确需再次硬断电，请向用户说明原因并前置 \`DEVECO_ALLOW_POWER_CYCLE=1\`。`,
    };
  }
  lastPowerOffBySession.set(key, nowMs);
  return { blocked: false };
}

export function extractCommandText(toolInput: unknown): string | null {
  if (typeof toolInput === 'string') return toolInput;
  if (!toolInput || typeof toolInput !== 'object') return null;
  const obj = toolInput as Record<string, unknown>;
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'input']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val;
    }
  }
  return null;
}

export function extractHm2bSubmitStep(toolName: string, toolInput: unknown): string | null {
  if (!SHELL_SUBMIT_TOOL_RE.test(toolName.trim())) return null;
  const cmd = extractCommandText(toolInput);
  if (!cmd || !HM2B_SUBMIT_RE.test(cmd)) return null;
  const m = STEP_FLAG_RE.exec(cmd);
  return m ? m[1].toLowerCase() : '__unknown__';
}

export function detectPinmuxAndKconfigConflicts(
  configText: string,
  commandText = '',
): string[] {
  const issues: string[] = [];
  if (!configText || !configText.trim()) return issues;

  for (const rule of PINMUX_CONFLICT_RULES) {
    if (isConfigEnabled(configText, rule.uartKey) && isConfigEnabled(configText, rule.badKey)) {
      issues.push(`${rule.badKey}=y 与 ${rule.uartKey}=y 冲突（${rule.pin}）：${rule.detail}`);
    }
  }

  const allowSpienc = /\bDEVECO_ALLOW_SPIENC_QSPI0=1\b/.test(commandText);
  if (
    !allowSpienc &&
    isConfigEnabled(configText, 'CONFIG_AIC_SPIENC_QSPI0') &&
    isConfigEnabled(configText, 'CONFIG_AIC_QSPI0_DEVICE_SPINAND')
  ) {
    issues.push(
      'CONFIG_AIC_SPIENC_QSPI0=y 在 SPI-NAND（CONFIG_AIC_QSPI0_DEVICE_SPINAND=y）未加密镜像上可能导致启动/Flash 读取异常；如确认硬件已启用加密烧录，请显式前置 DEVECO_ALLOW_SPIENC_QSPI0=1。',
    );
  }
  return issues;
}

export function detectPlaceholderEvidence(text: string): string | null {
  if (!text) return null;
  const m = PLACEHOLDER_EVIDENCE_RE.exec(text);
  return m ? m[0] : null;
}

export function detectIncompleteConsume(text: string): string | null {
  if (!text) return null;
  const m = INCOMPLETE_CONSUME_RE.exec(text);
  return m ? m[0] : null;
}

interface AntiFraudProbeData {
  runId: string | null;
  evidenceText: string | null;
  burnText: string | null;
  burnSilent: boolean;
  finalState: { total: number; passCount: number; envLimitedCount: number; skipCount: number } | null;
  configText: string | null;
  configSource: string | null;
}

const ANTI_FRAUD_PROBE_SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
const step = process.argv[1] || '';
const sessionId = process.argv[2] || '';

function readTextSafe(p, maxBytes = 512 * 1024) {
  try {
    if (!fs.existsSync(p)) return null;
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

const out = {
  runId: null,
  evidenceText: null,
  burnText: null,
  burnSilent: false,
  finalState: null,
  configText: null,
  configSource: null,
};

try {
  const latest = JSON.parse(fs.readFileSync(path.join(root, '.hm2b', 'latest.json'), 'utf8'));
  const route = sessionId && latest && latest.runs && typeof latest.runs === 'object' ? latest.runs[sessionId] : null;
  out.runId = (route && (route.active_run_id || route.latest_run_id)) || latest.active_run_id || latest.latest_run_id || null;
} catch {}

if (step && step !== '__unknown__') {
  out.evidenceText = readTextSafe(path.join(root, '.drvport', 'evidence', step + '.json'));
}

if (step === 'cases' || step === 'green-compare' || step === 'closeout') {
  const burnCandidates = [];
  if (out.runId) burnCandidates.push(path.join(root, '.hm2b', 'runs', out.runId, 'evidence', 'burn.json'));
  burnCandidates.push(path.join(root, '.drvport', 'evidence', 'burn.json'));
  for (const bp of burnCandidates) {
    const raw = readTextSafe(bp);
    if (!raw) continue;
    out.burnText = raw;
    try {
      const bj = JSON.parse(raw);
      const facts = bj && bj.facts && typeof bj.facts === 'object' ? bj.facts : {};
      const probeBytes = facts.shell_probe && typeof facts.shell_probe === 'object' ? facts.shell_probe.bytes : undefined;
      const notes = Array.isArray(facts.notes) ? facts.notes.join(' ') : String(facts.notes || '');
      if (probeBytes === 0 || /shell probe did not respond|burn exit 4|zero bytes/i.test(notes)) {
        out.burnSilent = true;
      }
    } catch {}
    break;
  }
}

if (step === 'closeout') {
  const fsRaw = readTextSafe(path.join(root, '.drvport', 'native-final-state.json'), 1024 * 1024);
  if (fsRaw) {
    try {
      const fj = JSON.parse(fsRaw);
      const rows = Array.isArray(fj && fj.drivers) ? fj.drivers : Array.isArray(fj) ? fj : [];
      if (rows.length > 0) {
        let passCount = 0;
        let skipCount = 0;
        let envLimitedCount = 0;
        for (const r of rows) {
          const v = String((r && r.verdict) || '').trim().toUpperCase();
          const b = String((r && r.status_basis) || '').trim();
          if (v === 'PASS') passCount += 1;
          if (v === 'SKIP') {
            skipCount += 1;
            if (b === 'env_limited_recorded') envLimitedCount += 1;
          }
        }
        out.finalState = { total: rows.length, passCount, envLimitedCount, skipCount };
      }
    } catch {}
  }
}

if (step === 'build' || step === 'burn') {
  const cfgCandidates = [];
  const buildRaw = readTextSafe(path.join(root, '.drvport', 'evidence', 'build.json'));
  if (buildRaw) {
    try {
      const bj = JSON.parse(buildRaw);
      const facts = bj && bj.facts && typeof bj.facts === 'object' ? bj.facts : {};
      for (const k of ['config', 'defconfig']) {
        if (typeof facts[k] === 'string' && facts[k].trim()) {
          cfgCandidates.push(path.isAbsolute(facts[k]) ? facts[k] : path.resolve(root, facts[k]));
        }
      }
    } catch {}
  }
  const codeDir = path.join(root, 'code');
  if (fs.existsSync(codeDir)) {
    const stack = [{ dir: codeDir, depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop();
      if (depth > 4) continue;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory() && e.name === 'output') {
          try {
            for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
              if (sub.isDirectory() && /native/i.test(sub.name)) {
                cfgCandidates.push(path.join(full, sub.name, '.config'));
              }
            }
          } catch {}
        } else if (e.isDirectory() && e.name !== '.git' && e.name !== 'images') {
          stack.push({ dir: full, depth: depth + 1 });
        }
      }
    }
  }
  for (const cp of cfgCandidates) {
    const raw = readTextSafe(cp, 1024 * 1024);
    if (raw) {
      out.configText = raw;
      out.configSource = path.relative(root, cp).replace(/\\/g, '/');
      break;
    }
  }
}

process.stdout.write(JSON.stringify(out));
`;

function probeLocal(root: string, step: string, sessionId: string): AntiFraudProbeData | null {
  try {
    const out: AntiFraudProbeData = {
      runId: null,
      evidenceText: null,
      burnText: null,
      burnSilent: false,
      finalState: null,
      configText: null,
      configSource: null,
    };
    const readSafe = (p: string, maxBytes = 512 * 1024): string | null => {
      try {
        if (!fs.existsSync(p)) return null;
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > maxBytes) return null;
        return fs.readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    };
    const latestRaw = readSafe(path.join(root, '.hm2b', 'latest.json'));
    if (latestRaw) {
      const latest = JSON.parse(latestRaw) as Record<string, any>;
      const route = sessionId && latest.runs && typeof latest.runs === 'object' ? latest.runs[sessionId] : null;
      out.runId = (route && (route.active_run_id || route.latest_run_id)) || latest.active_run_id || latest.latest_run_id || null;
    }
    if (step && step !== '__unknown__') {
      out.evidenceText = readSafe(path.join(root, '.drvport', 'evidence', `${step}.json`));
    }
    if (step === 'cases' || step === 'green-compare' || step === 'closeout') {
      const cands = [
        ...(out.runId ? [path.join(root, '.hm2b', 'runs', out.runId, 'evidence', 'burn.json')] : []),
        path.join(root, '.drvport', 'evidence', 'burn.json'),
      ];
      for (const bp of cands) {
        const raw = readSafe(bp);
        if (!raw) continue;
        out.burnText = raw;
        const bj = JSON.parse(raw) as Record<string, any>;
        const facts = bj?.facts && typeof bj.facts === 'object' ? bj.facts : {};
        const probeBytes = facts.shell_probe?.bytes;
        const notes = Array.isArray(facts.notes) ? facts.notes.join(' ') : String(facts.notes || '');
        if (probeBytes === 0 || /shell probe did not respond|burn exit 4|zero bytes/i.test(notes)) {
          out.burnSilent = true;
        }
        break;
      }
    }
    if (step === 'closeout') {
      const fsRaw = readSafe(path.join(root, '.drvport', 'native-final-state.json'), 1024 * 1024);
      if (fsRaw) {
        const fj = JSON.parse(fsRaw) as Record<string, any>;
        const rows = Array.isArray(fj?.drivers) ? fj.drivers : Array.isArray(fj) ? fj : [];
        if (rows.length > 0) {
          let passCount = 0;
          let skipCount = 0;
          let envLimitedCount = 0;
          for (const r of rows) {
            const v = String(r?.verdict ?? '').trim().toUpperCase();
            const b = String(r?.status_basis ?? '').trim();
            if (v === 'PASS') passCount += 1;
            if (v === 'SKIP') {
              skipCount += 1;
              if (b === 'env_limited_recorded') envLimitedCount += 1;
            }
          }
          out.finalState = { total: rows.length, passCount, envLimitedCount, skipCount };
        }
      }
    }
    if (step === 'build' || step === 'burn') {
      const buildRaw = readSafe(path.join(root, '.drvport', 'evidence', 'build.json'));
      const cands: string[] = [];
      if (buildRaw) {
        const bj = JSON.parse(buildRaw) as Record<string, any>;
        const facts = bj?.facts && typeof bj.facts === 'object' ? bj.facts : {};
        for (const k of ['config', 'defconfig']) {
          if (typeof facts[k] === 'string' && facts[k].trim()) {
            cands.push(path.isAbsolute(facts[k]) ? facts[k] : path.resolve(root, facts[k]));
          }
        }
      }
      for (const cp of cands) {
        const raw = readSafe(cp, 1024 * 1024);
        if (raw) {
          out.configText = raw;
          out.configSource = path.relative(root, cp).replace(/\\/g, '/');
          break;
        }
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function evaluateAntiFraudProbe(
  step: string,
  data: AntiFraudProbeData | null,
  commandText = '',
): AntiFraudVerdict {
  if (!data) return { blocked: false };

  if ((step === 'build' || step === 'burn') && data.configText) {
    const conflicts = detectPinmuxAndKconfigConflicts(data.configText, commandText);
    if (conflicts.length > 0) {
      return {
        blocked: true,
        code: 'DRVPORT_PINMUX_CONFLICT',
        reason: `拦截 \`hm2b submit --step ${step}\`：在 \`${data.configSource ?? '.config'}\` 中检测到高危 pinmux / Flash 配置冲突：\n- ${conflicts.join('\n- ')}\n请先关闭冲突开关并重新编译后再提交/烧录。`,
      };
    }
  }

  if (data.evidenceText) {
    const fakeHit = detectPlaceholderEvidence(data.evidenceText);
    if (fakeHit) {
      return {
        blocked: true,
        code: 'DRVPORT_FAKE_EVIDENCE_BLOCKED',
        reason: `拦截 \`hm2b submit --step ${step}\`：证据文件中检测到占位/伪造标记（"${fakeHit}"）。严禁提交 placeholder / provisional fixture 绕过门禁！请完成真实编译/板测验证，或显式执行 \`hm2b pause --wait-for-user --reason-code code_failure --note "<真实阻塞原因>"\`。`,
      };
    }
  }

  if (step === 'consume' && data.evidenceText) {
    const incHit = detectIncompleteConsume(data.evidenceText);
    if (incHit) {
      return {
        blocked: true,
        code: 'DRVPORT_INCOMPLETE_CONSUME_BLOCKED',
        reason: `拦截 \`hm2b submit --step consume\`：证据表明消费面尚未迁移完成（"${incHit}"）。严禁用干净样本文件冒充完整消费面通过，请先完成剩余消费面迁移或显式挂起汇报。`,
      };
    }
  }

  if ((step === 'cases' || step === 'green-compare' || step === 'closeout') && data.burnSilent) {
    return {
      blocked: true,
      code: 'DRVPORT_BURN_SILENT_BLOCKED',
      reason: `拦截 \`hm2b submit --step ${step}\`：\`burn\` 证据显示烧录重启后串口 \`shell_probe.bytes === 0\`（板子静默无响应）。严禁跳过启动故障伪造 \`cases\` / \`green-compare\` / \`closeout\`！请先排查 pinmux 冲突（如 d21x 的 GPAI0/PSADC0 覆盖 PA.0 UART0_TX）、SPIENC_QSPI0 或按 C3→C2→C1→C0 二分回退重编烧录，直至真实出 shell；若需人工复位/确认则执行 \`hm2b pause --wait-for-user\`。`,
    };
  }

  if (step === 'closeout' && data.finalState) {
    const { total, passCount, envLimitedCount, skipCount } = data.finalState;
    if (total >= 10 && passCount === 0 && skipCount >= Math.ceil(total * 0.5)) {
      return {
        blocked: true,
        code: 'DRVPORT_MASS_SKIP_BLOCKED',
        reason: `拦截 \`hm2b submit --step closeout\`：终态表存在 ${skipCount}/${total} 款 SKIP（其中 env_limited_recorded=${envLimitedCount}）且 0 款 PASS，属于全局失败被批量跳过掩盖，严禁伪装为 23/23 completed！请排查启动/构建根因，或执行 \`hm2b pause --wait-for-user --reason-code code_failure\` 如实挂起。`,
      };
    }
  }

  return { blocked: false };
}

export async function guardHm2bSubmit(params: {
  target: DrvportExecutionTarget;
  sessionId?: string | null;
  toolName: string;
  toolInput: unknown;
  signal?: AbortSignal;
}): Promise<AntiFraudVerdict> {
  const step = extractHm2bSubmitStep(params.toolName, params.toolInput);
  if (!step) return { blocked: false };

  const guardedSteps = new Set(['build', 'burn', 'integrate', 'consume', 'cases', 'green-compare', 'closeout']);
  if (!guardedSteps.has(step)) return { blocked: false };

  const commandText = extractCommandText(params.toolInput) ?? '';
  const sid = params.sessionId?.trim() || '';

  let probe: AntiFraudProbeData | null = null;
  if (params.target.mode === 'wsl') {
    const res = await execArgvInTarget(
      params.target,
      ['node', '-e', ANTI_FRAUD_PROBE_SCRIPT, step, sid],
      { timeoutMs: 8_000, signal: params.signal },
    );
    if (res.exitCode === 0 && res.stdout.trim()) {
      try {
        probe = JSON.parse(res.stdout.trim()) as AntiFraudProbeData;
      } catch {
        probe = null;
      }
    }
  } else {
    probe = probeLocal(params.target.linuxWorkdir, step, sid);
  }

  return evaluateAntiFraudProbe(step, probe, commandText);
}
