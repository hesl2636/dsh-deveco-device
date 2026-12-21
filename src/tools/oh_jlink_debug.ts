import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveWorktree, runProcess, toWindowsPath } from './shared/platform';
import { findJLinkToolset } from './shared/jlink';
import { toContent, type V2ToolContext } from './shared/result';

/**
 * oh_jlink_debug — JLink 调试原语 + 崩溃取证。
 *
 * 与 oh_jlink_flash 的分工：本工具**只读**，不 erase、不 loadbin、不复位目标
 * （action=go 除外，且输出会提示会破坏现场）。原因：板上 RAM 里有第一次
 * 异常记录 g_dbgFirstFault，任何复位或重烧都会把它冲掉。
 *
 * action：
 *   first_fault  读 RAM 里的第一次异常记录（只 connect + halt + 读内存）
 *   crash        崩溃取证：先读记录，再读 live 寄存器与 SCB 异常寄存器组
 *   halt/regs    停止并读寄存器（regs 读到的是当前上下文，异常处理中即 handler）
 *   read         读任意地址
 *   go           恢复运行（会覆盖 RAM 现场，取证时不要用）
 */

interface OhJlinkDebugArgs {
  action: 'first_fault' | 'crash' | 'halt' | 'regs' | 'read' | 'go'
  device: string
  elf?: string
  addr?: string
  len?: number
  interface?: 'SWD' | 'JTAG'
  speed?: number
}

const FF_MAGIC = 0x53434531;
const FF_WORDS = 20;
const FF_LAYOUT = [
  'magic', 'archKind', 'pc', 'lr', 'sp', 'xpsr',
  'cfsr', 'hfsr', 'mmfar', 'bfar',
  'mcause', 'mepc', 'mtval', 'mstatus',
  'faultAddr', 'type', 'phase', 'nest', 'task',
];

const IPSR_NAMES: Record<number, string> = {
  2: 'NMI', 3: 'HardFault', 4: 'MemManage', 5: 'BusFault', 6: 'UsageFault',
  11: 'SVCall', 12: 'DebugMon', 14: 'PendSV', 15: 'SysTick',
};

function ipsrName(xpsr: number): string {
  const n = xpsr & 0x1ff;
  return IPSR_NAMES[n] ?? (n >= 16 ? `IRQ${n - 16}` : `Thread(${n})`);
}

function decodeCfsr(v: number): string[] {
  const out: string[] = [];
  const bits: Array<[number, string]> = [
    [0, 'IACCVIOL'], [1, 'DACCVIOL'], [3, 'MUNSTKERR'], [4, 'MSTKERR'],
    [5, 'MLSPERR'], [7, 'MMARVALID'], [8, 'IBUSERR'], [9, 'PRECISERR'],
    [10, 'IMPRECISERR'], [11, 'UNSTKERR'], [12, 'STKERR'], [13, 'LSPERR'],
    [15, 'BFARVALID'], [16, 'UNDEFINSTR'], [17, 'INVSTATE'], [18, 'INVPC'],
    [19, 'NOCP'], [24, 'UNALIGNED'], [25, 'DIVBYZERO'],
  ];
  for (const [bit, name] of bits) {
    if (v & (1 << bit)) out.push(name);
  }
  return out;
}

function decodeHfsr(v: number): string[] {
  const out: string[] = [];
  if (v & (1 << 30)) out.push('FORCED');
  if (v & (1 << 1)) out.push('VECTTBL');
  return out;
}

/** 解析 JLink regs 输出："PC = 2000259C" / "SP(R13)= 200022C0, MSP= ..., PSP= ..." */
function parseRegs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /\b(R\d+|PC|LR|SP|MSP|PSP|XPSR|APSR|IPSR|PRIMASK|BASEPRI|CONTROL)(?:\(([^)]*)\))?\s*=\s*([0-9A-Fa-f]{8})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const k = m[1].toUpperCase();
    if (!(k in out)) out[k] = m[3].toUpperCase();
    if (m[2]) {
      const alias = m[2].toUpperCase();
      if (!(alias in out)) out[alias] = m[3].toUpperCase();
    }
  }
  return out;
}

/** 解析 mem32 输出："E000ED28 = 01000000 40000000 ..." 从 startAddr 起收集 count 个字 */
function parseMemBlock(text: string, startAddr: string, count: number): string[] {
  const words: string[] = [];
  const want = startAddr.replace(/^0x/i, '').toUpperCase();
  const re = /^([0-9A-Fa-f]{8})\s*=\s+((?:[0-9A-Fa-f]{8}\s*)+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (words.length === 0 && m[1].toUpperCase() !== want) continue;
    for (const w of m[2].trim().split(/\s+/)) {
      words.push(w.toUpperCase());
      if (words.length >= count) return words;
    }
  }
  return words;
}

function hexAddr(a: string): string | null {
  const m = /^(?:0x)?([0-9A-Fa-f]+)$/.exec(a.trim());
  if (!m) return null;
  return '0x' + m[1].padStart(8, '0').toUpperCase();
}

/** 在 worktree 里找本轮镜像的 ELF（不指定时按 out/ 目录扫描） */
function findElf(worktree: string, explicit?: string): string | null {
  if (explicit) {
    const p = path.resolve(worktree, explicit);
    return fs.existsSync(p) ? p : null;
  }
  const candidates: string[] = [path.join(worktree, 'out', 'OHOS_Image')];
  const outRoot = path.join(worktree, 'out');
  let prods: string[] = [];
  try {
    prods = fs.readdirSync(outRoot);
  } catch {
    prods = [];
  }
  for (const prod of prods) {
    const d = path.join(outRoot, prod);
    let isDir = false;
    try {
      isDir = fs.statSync(d).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    candidates.push(path.join(d, 'OHOS_Image'));
    candidates.push(path.join(d, prod, 'OHOS_Image'));
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** 从 ELF header 的 e_machine 判架构：0x28=ARM, 0xF3=RISC-V（两者都是 32 位小端） */
function detectElfArch(elf: string): 'arm' | 'riscv' | null {
  try {
    const fd = fs.openSync(elf, 'r');
    const buf = Buffer.alloc(20);
    fs.readSync(fd, buf, 0, 20, 0);
    fs.closeSync(fd);
    if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
    const machine = buf.readUInt16LE(18);
    if (machine === 0x28) return 'arm';
    if (machine === 0xf3) return 'riscv';
    return null;
  } catch {
    return null;
  }
}

/** 从 ELF 取 g_dbgFirstFault 地址（nm 按架构选，ARM/RISC-V 交叉工具链前缀不同） */
async function findFirstFaultSymbol(
  elf: string,
  worktree: string,
  arch: 'arm' | 'riscv' | null,
): Promise<string | null> {
  const candidates = arch === 'riscv'
    ? ['riscv32-unknown-elf-nm', 'riscv-none-embed-nm', 'riscv64-unknown-elf-nm', 'llvm-nm']
    : ['arm-none-eabi-nm', 'llvm-nm'];
  for (const nm of candidates) {
    let r;
    try {
      r = await runProcess(nm, ['-n', elf], { cwd: worktree, timeoutMs: 10000, useInterop: false });
    } catch {
      continue;                       /* 该前缀本机没装：换下一个 */
    }
    if (r.exitCode !== 0) continue;
    const m = /^([0-9a-fA-F]+)\s+[bBdD]\s+g_dbgFirstFault\s*$/m.exec(r.stdout);
    if (m) return '0x' + m[1].toUpperCase();
  }
  return null;
}

async function runScript(
  jlinkExe: string,
  script: string,
  worktree: string,
  useInterop: boolean,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; exitCode: number; error?: string }> {
  const file = path.join(os.tmpdir(), `jlink_debug_${Date.now()}.jlink`);
  fs.writeFileSync(file, script);
  try {
    // interop 模式调用 Windows 侧 JLink.exe，脚本路径必须转成 Windows 路径
    const scriptArg = useInterop ? await toWindowsPath(file) : file;
    const args = useInterop
      ? ['-CommandFile', scriptArg, '-NoGUI', '1']
      : ['-CommandFile', scriptArg];
    return await runProcess(jlinkExe, args, { cwd: worktree, timeoutMs, useInterop });
  } finally {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  }
}

/** 解析 JLink 的 RISC-V CSR 输出（形如 "mcause = 0x00000004"） */
function parseRiscvCsrs(out: string): Record<string, string> {
  const csrs: Record<string, string> = {};
  for (const name of ['mcause', 'mepc', 'mtval', 'mstatus']) {
    const m = new RegExp(`${name}\\s*=\\s*(0x[0-9a-fA-F]+)`, 'i').exec(out);
    if (m) csrs[name] = m[1];
  }
  return csrs;
}

function fmtRecord(words: string[]): { text: string; record: Record<string, number> } {
  const record: Record<string, number> = {};
  FF_LAYOUT.forEach((k, i) => {
    record[k] = words[i] ? parseInt(words[i], 16) : 0;
  });
  const lines: string[] = [];
  const magicOk = record.magic === FF_MAGIC;
  lines.push(`记录 magic=${words[0] ?? '?'}（${magicOk ? '有效' : '不匹配，可能未挂载调测模块或记录已被覆盖'}）`);
  if (!magicOk) {
    return { text: lines.join('\n'), record };
  }
  const arm = record.archKind !== 1;
  lines.push(`PC=${words[2] ?? '?'}  LR=${words[3] ?? '?'}  SP=${words[4] ?? '?'}  xPSR=${words[5] ?? '?'}`);
  if (arm) {
    lines.push(`CFSR=${words[6] ?? '?'}  HFSR=${words[7] ?? '?'}  MMFAR=${words[8] ?? '?'}  BFAR=${words[9] ?? '?'}`);
    const cfsr = record.cfsr;
    const flags = [...decodeCfsr(cfsr), ...decodeHfsr(record.hfsr)];
    if (flags.length) lines.push(`CFSR/HFSR 解码: ${flags.join(' + ')}`);
    if (!(cfsr & (1 << 7))) lines.push('MMFAR 不可信（MMARVALID=0）');
    if (!(cfsr & (1 << 15))) lines.push('BFAR 不可信（BFARVALID=0）');
  } else {
    lines.push(`MCAUSE=${words[10] ?? '?'}  MEPC=${words[11] ?? '?'}  MTVAL=${words[12] ?? '?'}  MSTATUS=${words[13] ?? '?'}`);
  }
  lines.push(`FAULTADDR=${words[14] ?? '?'}  TYPE=${words[15] ?? '?'}  PHASE=${record.phase}  NEST=${record.nest}  TASK=${words[18] ?? '?'}`);
  return { text: lines.join('\n'), record };
}

export function createTool(location: string) {
  return {
    name: 'oh_jlink_debug',
    description: `JLink 调试与崩溃取证（只读优先，不烧录、不复位）。
action:
- first_fault: 读板上 RAM 里的第一次异常记录 g_dbgFirstFault（单次 connect+halt+读内存）
- crash: 崩溃取证——同上，再读 live 寄存器与 SCB 异常寄存器组（CFSR/HFSR/MMFAR/BFAR 解码）
- halt/regs: 停止并读寄存器
- read: 读任意地址（先 halt 时读到稳定值）
- go: 恢复运行（会覆盖 RAM 现场，取证时不要用）
device 必传（JLink 器件名，常与芯片名不同）。`,
    input: {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['first_fault', 'crash', 'halt', 'regs', 'read', 'go'],
          default: 'first_fault',
          description: '调试动作；取证用 first_fault 或 crash',
        },
        device: { type: 'string', description: 'JLink 器件名（必填，如 HC32L19x），常与芯片名不同' },
        elf: { type: 'string', description: '本轮镜像 ELF（可选，默认在 out/ 下自动查找）' },
        addr: { type: 'string', description: 'read 的地址（十六进制）' },
        len: { type: 'number', default: 4, description: 'read 的字数' },
        interface: { type: 'string', enum: ['SWD', 'JTAG'], default: 'SWD', description: '调试接口' },
        speed: { type: 'number', default: 4000, description: '时钟 kHz' },
      },
      required: ['action', 'device'],
      additionalProperties: false,
    },

    async execute(args: OhJlinkDebugArgs, context: V2ToolContext) {
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });
      let elfArch: 'arm' | 'riscv' | null = null;
      const ifName = args.interface ?? 'SWD';
      const speed = args.speed ?? 4000;

      const toolset = await findJLinkToolset();
      if (!toolset.jlinkExe) {
        return toContent({
          title: '未找到可用 JLink',
          output: toolset.hint ?? '未找到 JLink（WSL 下找 Windows JLink.exe，或安装 JLinkExe）',
          metadata: { success: false, error: 'jlink_not_found', duration: Date.now() - start },
        });
      }

      const head = [`device ${args.device}`, `si ${ifName}`, `speed ${speed}`, 'connect'];
      const tail = ['exit'];
      const cmds: string[] = [];
      let ffAddr: string | null = null;
      let recordText = '';

      if (args.action === 'first_fault' || args.action === 'crash') {
        const elf = findElf(worktree, args.elf);
        elfArch = elf ? detectElfArch(elf) : null;
        if (!elf && args.action === 'first_fault') {
          return toContent({
            title: '找不到镜像 ELF',
            output: '在 out/ 下没找到 OHOS_Image。请先编译，或用 elf 参数指定。',
            metadata: { success: false, error: 'elf_not_found', duration: Date.now() - start },
          });
        }
        ffAddr = elf ? await findFirstFaultSymbol(elf, worktree, elfArch) : null;
        if (!ffAddr && args.action === 'first_fault') {
          return toContent({
            title: '镜像里没有 g_dbgFirstFault',
            output: '说明崩溃打印模块没有编译进镜像：检查 BUILD.gn 是否加入 crash_dump.c；只读 live 寄存器可用 action=crash。',
            metadata: { success: false, error: 'no_first_fault_symbol', elf, duration: Date.now() - start },
          });
        }
      }

      switch (args.action) {
        case 'first_fault':
          cmds.push('h', `mem32 ${ffAddr} ${FF_WORDS}`);
          break;
        case 'crash':
          cmds.push('h', 'regs');
          if (elfArch === 'riscv') {
            /* RISC-V 没有 SCB：故障原因在 CSR（JLink 对 RISC-V 支持 reg <CSR>） */
            cmds.push('reg mcause', 'reg mepc', 'reg mtval', 'reg mstatus');
          } else {
            cmds.push('mem32 0xE000ED00 16');
          }
          if (ffAddr) cmds.push(`mem32 ${ffAddr} ${FF_WORDS}`);
          break;
        case 'halt':
          cmds.push('h');
          break;
        case 'regs':
          cmds.push('h', 'regs');
          break;
        case 'read': {
          const a = args.addr ? hexAddr(args.addr) : null;
          if (!a) {
            return toContent({ title: '参数错误', output: 'read 需要 addr（十六进制）', metadata: { success: false, error: 'bad_args' } });
          }
          cmds.push(`mem32 ${a} ${args.len ?? 4}`);
          break;
        }
        case 'go':
          cmds.push('g');
          break;
      }

      const script = [...head, ...cmds, ...tail].join('\n');
      context.progress?.({ status: `JLink ${args.action}（${args.device}）...` });
      const r = await runScript(toolset.jlinkExe, script, worktree, toolset.useWslExec, 30000);

      if (r.error === 'vsock_failed') {
        return toContent({
          title: 'JLink 调试失败（WSL interop 不可用）',
          output: [r.stderr, 'interop 预检自愈后仍失败。'].filter(Boolean).join('\n'),
          metadata: { success: false, error: 'vsock_failed', device: args.device, duration: Date.now() - start },
        });
      }

      const regs = parseRegs(r.stdout);
      const lines: string[] = [];
      const meta: Record<string, unknown> = {
        device: args.device,
        action: args.action,
        duration: Date.now() - start,
        exitCode: r.exitCode,
        regs,
      };

      if (args.action === 'first_fault' || (args.action === 'crash' && ffAddr)) {
        const words = parseMemBlock(r.stdout, ffAddr!, FF_WORDS);
        const fmt = fmtRecord(words);
        recordText = `${fmt.text}\nraw: ${words.join(' ')}`;
        meta.firstFault = fmt.record;
        lines.push('[第一次异常记录 g_dbgFirstFault]（只读，不复位，目标保持 halt）');
        lines.push(recordText);
      } else if (args.action === 'crash') {
        lines.push('[第一次异常记录] 镜像里没有 g_dbgFirstFault，只能看 live 寄存器。');
      }

      if (args.action === 'crash') {
        if (elfArch === 'riscv') {
          const csrs = parseRiscvCsrs(r.stdout);
          lines.push('', '[当前寄存器与 CSR]（异常处理中 regs 是 handler 的上下文，出错现场看上面的记录）');
          lines.push(`PC=${regs.PC ?? '?'}  RA=${regs.RA ?? regs.LR ?? '?'}  SP=${regs.SP ?? '?'}`);
          lines.push(`CSR: mcause=${csrs.mcause ?? '?'}  mepc=${csrs.mepc ?? '?'}  mtval=${csrs.mtval ?? '?'}  mstatus=${csrs.mstatus ?? '?'}`);
          const cause = csrs.mcause ? parseInt(csrs.mcause, 16) : 0;
          if (cause) lines.push(`mcause 解码: code=${cause & 0x7ff} ${cause & 0x80000000 ? '(interrupt)' : '(exception)'}`);
          meta.csr = csrs;
        } else {
          const scb = parseMemBlock(r.stdout, 'E000ED00', 16);
          const cfsr = scb[10] ? parseInt(scb[10], 16) : 0;
          lines.push('', '[当前寄存器与 SCB]（异常处理中 regs 是 handler 的上下文，出错现场看上面的记录）');
          lines.push(`PC=${regs.PC ?? '?'}  LR=${regs.LR ?? '?'}  SP=${regs.SP ?? regs.R13 ?? '?'}  MSP=${regs.MSP ?? '?'}  PSP=${regs.PSP ?? '?'}`);
          lines.push(`异常号=${regs.XPSR ? ipsrName(parseInt(regs.XPSR, 16)) : '?'}`);
          lines.push(`SCB: CFSR=${scb[10] ?? '?'}  HFSR=${scb[11] ?? '?'}  MMFAR=${scb[13] ?? '?'}  BFAR=${scb[14] ?? '?'}`);
          const flags = [...decodeCfsr(cfsr), ...decodeHfsr(scb[11] ? parseInt(scb[11], 16) : 0)];
          if (flags.length) lines.push(`CFSR/HFSR 解码: ${flags.join(' + ')}`);
          meta.scb = { CFSR: cfsr, raw: scb };
        }
      } else if (args.action === 'regs') {
        lines.push('[寄存器]（已 halt）');
        for (const [k, v] of Object.entries(regs)) lines.push(`  ${k} = 0x${v}`);
      } else if (args.action === 'read') {
        const words = parseMemBlock(r.stdout, hexAddr(args.addr!)!.replace(/^0x/, '').toUpperCase(), args.len ?? 4);
        lines.push(`[内存读] ${args.addr} × ${args.len ?? 4} 字`);
        lines.push(`  ${words.join(' ')}`);
        meta.mem = words;
      } else if (args.action === 'go') {
        lines.push('[go] 已恢复运行；RAM 里的异常记录会被后续运行覆盖。');
      } else {
        lines.push(`[${args.action}] 完成（目标保持 halt）。`);
      }

      if (r.exitCode !== 0 && /cannot connect|failed|error/i.test(r.stderr)) {
        lines.push('', `stderr: ${r.stderr.slice(0, 300)}`, '可能：设备未连接 / device 名不对 / 接口选择错误。');
      }
      const rawTail = r.stdout.split('\n').filter((l) => l.trim()).slice(-6).join('\n');
      if (rawTail) lines.push('', '── 原始输出（尾 6 行）──', rawTail);

      return toContent({
        title: `JLink ${args.action}（${args.device}）`,
        output: lines.join('\n'),
        metadata: { success: r.exitCode === 0, ...meta },
      });
    },
  };
}
