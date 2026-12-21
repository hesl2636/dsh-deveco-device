/**
 * 执行转换：spawn PowerShell 调 gen_from_template.ps1
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { toWinPath } from './host.js';

/** 转换器仓约定的默认值与产物名；命令层提示引用此处，单一真源 */
export const DEFAULT_OHOS_REF = 'OpenHarmony-v6.1-LTS';
export const ADAPT_GUIDE_REPORT = '适配指导.md';

/** 报告目录 */
export function reportsDir(workdir: string): string {
  return path.join(workdir, 'reports');
}

/** 转换日志路径 */
export function conversionLogPath(workdir: string): string {
  return path.join(reportsDir(workdir), 'conversion.log');
}

export interface ConvertInput {
  workdir: string;
  vendorAbs: string | null;
  outDir: string;
  projName: string | null;
  xtsSplit?: 'auto' | 'on' | 'off';
  ohosRef?: string;
  json: boolean;
  psExe: string;
}

export interface ConvertResult {
  code: number;
  logFile: string;
  tail: string;
}

export async function runConvert(input: ConvertInput): Promise<ConvertResult> {
  const { workdir } = input;
  const scriptsDir = path.join(workdir, 'scripts');
  fs.mkdirSync(reportsDir(workdir), { recursive: true });
  const logFile = conversionLogPath(workdir);

  const q = (v: string) => `'${v.replace(/'/g, "''")}'`; // PowerShell 单引号字面量
  const parts: string[] = [`& ${q(toWinPath(path.join(scriptsDir, 'gen_from_template.ps1')))}`];
  if (input.vendorAbs) parts.push('-Vendor', q(toWinPath(input.vendorAbs)));
  parts.push('-Out', q(toWinPath(input.outDir)));
  if (input.projName) parts.push('-ProjName', q(input.projName));
  if (input.xtsSplit) parts.push('-XtsSplit', input.xtsSplit);
  if (input.ohosRef) parts.push('-OhosRef', q(input.ohosRef));
  const psCommand =
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' + parts.join(' ');

  return await new Promise<ConvertResult>((resolve) => {
    const log = fs.createWriteStream(logFile, { flags: 'w' });
    const child: ChildProcess = spawn(input.psExe, [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCommand,
    ], {
      cwd: scriptsDir,
      stdio: [input.json ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    });

    let tailBuf = '';
    const fwdOut: NodeJS.WritableStream = input.json ? process.stderr : process.stdout;
    const forward = (stream: NodeJS.ReadableStream, out: NodeJS.WritableStream) => {
      stream.on('data', (chunk: Buffer) => {
        out.write(chunk);
        log.write(chunk);
        tailBuf = (tailBuf + chunk.toString('utf8')).slice(-8000);
      });
    };
    forward(child.stdout!, fwdOut);
    forward(child.stderr!, process.stderr);

    const onSigint = () => {
      if (child.exitCode === null) {
        child.kill('SIGINT');
        process.once('SIGINT', () => {
          child.kill('SIGKILL');
        });
      }
    };
    process.once('SIGINT', onSigint);

    child.on('error', (err) => {
      log.end();
      process.removeListener('SIGINT', onSigint);
      resolve({ code: -1, logFile, tail: `无法启动 ${input.psExe}：${err.message}` });
    });
    child.on('close', (code) => {
      log.end();
      process.removeListener('SIGINT', onSigint);
      resolve({ code: code ?? -1, logFile, tail: tailBuf });
    });
  });
}

/**
 * 从日志尾部抽取错误行
 */
export function extractErrorsFromTail(tail: string): string[] {
  const lines = tail.split(/\r?\n/).filter(Boolean);
  const picked: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^\[错误\]/.test(t) || /^[✗❌]/.test(t)) {
      picked.push(t.replace(/^\[错误\]\s*/, ''));
    }
  }
  if (picked.length > 0) return dedupe(picked).slice(-5);
  // 兜底：抓异常行
  const exc = lines.filter(l => /(Exception| fullyQualifiedErrorId )/.test(l) && !picked.includes(l));
  if (exc.length > 0) return dedupe(exc).slice(-5);
  return [];
}

function dedupe(arr: string[]): string[] {
  return [...new Set(arr)];
}
