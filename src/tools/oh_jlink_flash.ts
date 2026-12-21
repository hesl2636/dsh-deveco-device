import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import { isWSL, toWindowsPath, runProcess, vsockFailureHint } from './shared/platform';
import { findJLinkToolset, type JLinkMode } from './shared/jlink';
import path from 'path';
import fs from 'fs';
import os from 'os';

/**
 * 查找默认镜像文件
 * 从 out/ohos_config.json 读取 product 名称，搜索 out/<product>/<product>/OHOS_Image.{hex,bin}
 * 未找到 ohos_config.json 时回退到 out/OHOS_Image.{hex,bin}
 */
function findDefaultImage(worktree: string): string | null {
  const ohosConfig = path.join(worktree, 'out', 'ohos_config.json');
  let productName = '';
  if (fs.existsSync(ohosConfig)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(ohosConfig, 'utf-8'));
      productName = cfg.product || cfg.product_name || '';
    } catch { /* ignore */ }
  }

  const candidates: string[] = [];
  if (productName) {
    candidates.push(path.join(worktree, 'out', productName, productName, 'OHOS_Image.hex'));
    candidates.push(path.join(worktree, 'out', productName, productName, 'OHOS_Image.bin'));
    candidates.push(path.join(worktree, 'out', productName, 'OHOS_Image.hex'));
    candidates.push(path.join(worktree, 'out', productName, 'OHOS_Image.bin'));
  }
  candidates.push(path.join(worktree, 'out', 'OHOS_Image.hex'));
  candidates.push(path.join(worktree, 'out', 'OHOS_Image.bin'));

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

function detectFlashSuccess(output: string): boolean {
  const successPatterns = [
    /Download \d+ bytes/i,
    /Flash download complete/i,
    /Target connection and flash write completed/i,
    /O\.K\./i,
    /Erase done/i,
    /Programming done/i,
    /Script processing completed/i,
  ];
  const failPatterns = [
    /ERROR:/i,
    /FAILED/i,
    /Connection refused/i,
    /Can not connect/i,
    /No connection/i,
    /Could not connect/i,
    /Timeout while connecting/i,
    /Connecting to target via JTAG failed/i,
    /Failed to connect/i,
  ];
  const hasFail = failPatterns.some((p) => p.test(output));
  const hasSuccess = successPatterns.some((p) => p.test(output));
  return hasSuccess && !hasFail;
}

export function buildJLinkScriptLines(devName: string, ifShort: string, spd: number, loadCmd: string, erase: 'auto' | 'chip'): string[] {
  const lines: string[] = [
    `device ${devName}`,
    `si ${ifShort}`,
    `speed ${spd}`,
    `jtagconf -1,-1`,
    `connect`,
  ];
  if (erase === 'chip') {
    lines.push(`erase`);
  }
  lines.push(loadCmd, 'r', 'g', 'exit');
  return lines;
}

function formatJLinkFlashResult(
  output: string, exitCode: number, imagePath: string,
  devName: string, ifShort: string, spd: number, wsl: boolean, start: number,
  jlinkMode: JLinkMode, erase: 'auto' | 'chip',
): { title: string; output: string; metadata: Record<string, unknown> } {
  const flashSuccess = detectFlashSuccess(output);
  const duration = Date.now() - start;
  return {
    title: flashSuccess ? `烧录完成: ${path.basename(imagePath)}` : `烧录可能失败`,
    output: output || (flashSuccess ? '烧录完成' : '无输出'),
    metadata: {
      exitCode,
      duration,
      image: imagePath,
      device: devName,
      interface: ifShort,
      speed: spd,
      erase,
      wsl,
      jlinkMode,
      success: flashSuccess,
      error: flashSuccess ? undefined : 'flash_failed',
    },
  };
}

interface OhJlinkFlashArgs {
  image?: string
  device?: string
  interface?: string
  speed?: number
  address?: number
  flashType?: 'hex' | 'bin'
  erase?: 'auto' | 'chip'
  /** 旧参数（兼容）：true 同 erase=auto，false 同 erase=chip */
  noErase?: boolean
}

export function createTool(location: string) {
  return {
    name: 'oh_jlink_flash',
    description: `通过 JLink 烧录固件到开发板（自动探测 JLINK_HOME / 常见安装路径 / USB 透传原生 JLink）。
自动检测 out/<product>/OHOS_Image.hex|.bin 作为默认镜像（product 从 ohos_config.json 读取）。
支持 .hex / .bin 格式，可指定设备型号、接口、速率。
WSL 下通过 toWindowsPath 转换路径并使用 -CommandFile + -NoGUI 非交互模式。`,
    input: {
      type: 'object' as const,
      properties: {
        image: { type: 'string', description: '固件路径（相对 worktree），如 out/nrf52832/OHOS_Image.bin。留空时自动检测' },
        device: { type: 'string', description: 'JLink 设备型号（必填，如 HC32L19x / nRF52832_xxAA）——JLink 器件库名，常与 chip 名不同（HC32L190 芯片 → HC32L19x 器件）' },
        interface: { type: 'string', default: 'SWD', description: '调试接口: SWD / JTAG，默认 SWD' },
        speed: { type: 'number', default: 4000, description: 'JLink 速率 (kHz)，默认 4000' },
        address: { type: 'number', description: '烧录起始地址（bin 文件需要，默认 0x0）。hex 文件无需指定' },
        flashType: { type: 'string', enum: ['hex', 'bin'], description: '强制指定固件类型。未指定时根据扩展名自动判断' },
        erase: { type: 'string', enum: ['auto', 'chip'], default: 'auto', description: 'auto=按需擦除镜像覆盖的扇区（默认，板级实测 ~1.2s）；chip=整片擦除（清残留/需空片时用；本板整片擦除会 RAMCode 超时）' },
        noErase: { type: 'boolean', description: '（旧参数，兼容用）true 等价 erase=auto，false 等价 erase=chip' },
      },
      required: ['device'],
      additionalProperties: false,
    },
    async execute(args: OhJlinkFlashArgs, context: V2ToolContext) {
      const start = Date.now();
      const worktree = resolveWorktree({ directory: location });
      const wsl = isWSL();
      context.progress?.({ status: `JLink 烧录中...` });

      // 1. Find firmware image（args.image 解析后必须在 worktree 内，防 ../ 越界读/烧任意文件）
      const imagePath = args.image ? path.resolve(worktree, args.image) : findDefaultImage(worktree);

      if (args.image && imagePath && !imagePath.startsWith(path.resolve(worktree) + path.sep)) {
        return toContent({
          title: `固件路径越界`,
          output: `image 必须位于 worktree 内: ${args.image}`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'image_out_of_scope', wsl },
        });
      }

      if (!imagePath || !fs.existsSync(imagePath)) {
        return toContent({
          title: `固件文件未找到`,
          output: `固件不存在: ${imagePath || '未指定'}\n请指定 image 参数或确保 out/ 下有编译产物`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'image_not_found', wsl },
        });
      }

      // 2. Determine file type and flash command
      const ext = args.flashType || (imagePath.endsWith('.hex') ? 'hex' : 'bin');
      const flashAddr = args.address ?? 0;

      // 3. Detect JLink toolset（JLINK_HOME 优先 → 常见安装路径 → USB 透传原生 JLinkExe）
      const toolset = await findJLinkToolset();
      if (!toolset.jlinkExe) {
        return toContent({
          title: `未找到可用 JLink`,
          output: toolset.hint ?? `未找到可用的 JLink 工具。\n可设置 JLINK_HOME 指向 JLink 安装目录（含 JLink.exe 的目录）后重试。`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'jlink_not_found', wsl, jlinkMode: toolset.mode },
        });
      }
      // interop 模式：通过 vsock 调用 Windows 端 JLink.exe，固件/脚本路径需转 Windows
      // native-usb / native 模式：直接用 WSL/Linux 原生 JLinkExe，路径无需转换
      const useInterop = toolset.useWslExec;

      // 4. Build JLink script (following SKILL.md 4.1)
      // device 必填：JLink 器件库名与芯片名常不同（HC32L190→HC32L19x），任何默认值跨芯片必错
      const devName = args.device ?? '';
      if (!devName) {
        return toContent({ title: '缺少 device 参数', output: 'device 必传（JLink 器件库名，如 HC32L19x / nRF52832_xxAA）。芯片名与器件名常不同——可从 detect_jlink.py 或 JLinkDevices 数据库确认。', metadata: { success: false, error: 'device_required' } });
      }
      if (!/^[A-Za-z0-9 ._()+\-]+$/.test(devName)) {
        return toContent({ title: '非法 device 参数', output: 'device 含非法字符（仅允许字母数字、空格、点、下划线、连字符、括号、加号），已拒绝执行。', metadata: { success: false, error: 'invalid_device' } });
      }
      const ifName = args.interface ?? 'SWD';
      const spd = args.speed ?? 4000;
      const ifShort = ifName.toLowerCase() === 'swd' ? 'SWD' : 'JTAG';

      // Convert firmware path to Windows path only for interop (Windows JLink.exe)
      const firmwarePath = useInterop ? await toWindowsPath(imagePath) : imagePath;

      // JLink 脚本无标准转义语义
      if (!/^[A-Za-z0-9._/\\:\- ]+$/.test(firmwarePath)) {
        return toContent({
          title: `固件路径含非法字符`,
          output: `固件路径仅允许字母、数字、点、下划线、连字符、空格与路径分隔符: ${firmwarePath}`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'invalid_image_path', wsl },
        });
      }

      // 路径加双引号：JLink 脚本中含空格路径必须引号包裹，无空格路径加引号也兼容
      const loadCmd = ext === 'hex'
        ? `loadfile "${firmwarePath}"`
        : `loadbin "${firmwarePath}" 0x${flashAddr.toString(16)}`;

      // erase 语义：auto = 下载时按需擦除镜像覆盖的扇区（J-Link 自带），不发整片 erase 命令
      const eraseMode: 'auto' | 'chip' = args.erase ?? (args.noErase === undefined ? 'auto' : args.noErase ? 'auto' : 'chip');
      const scriptLines = buildJLinkScriptLines(devName, ifShort, spd, loadCmd, eraseMode);
      const jlinkScript = scriptLines.join('\n');

      // 5. Write script to temp file
      const scriptFile = path.join(os.tmpdir(), `jlink_flash_${Date.now()}.jlink`);
      fs.writeFileSync(scriptFile, jlinkScript);
      const scriptForTool = useInterop ? await toWindowsPath(scriptFile) : scriptFile;

      // 6. Execute JLink（runProcess 提供 interop 健康层：vsock 预检 + 自愈 + 重试）
      const jlinkArgs = useInterop
        ? ['-CommandFile', scriptForTool, '-NoGUI', '1']
        : ['-CommandFile', scriptForTool];
      const result = await runProcess(toolset.jlinkExe, jlinkArgs, {
        cwd: worktree, timeoutMs: 120000, useInterop,
      });

      // Cleanup temp script
      try { fs.unlinkSync(scriptFile) } catch { /* ignore */ }

      if (result.error === 'timeout') {
        return toContent({
          title: `JLink 烧录超时`,
          output: `JLink 在 120s 后超时终止\n脚本内容:\n${jlinkScript}`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'timeout', jlinkMode: toolset.mode },
        });
      }

      if (result.error === 'vsock_failed') {
        return toContent({
          title: `JLink 烧录失败（WSL interop 不可用）`,
          output: [result.stderr, vsockFailureHint()].filter(Boolean).join('\n'),
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'vsock_failed', wsl, jlinkMode: toolset.mode },
        });
      }

      if (result.error) {
        return toContent({
          title: `JLink 烧录失败`,
          output: `执行出错: ${result.error}\n脚本内容:\n${jlinkScript}`,
          metadata: { exitCode: -1, duration: Date.now() - start, success: false, error: 'execution_error', jlinkMode: toolset.mode },
        });
      }

      // 7. Parse output and detect success
      const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
      return toContent(formatJLinkFlashResult(output, result.exitCode, imagePath, devName, ifShort, spd, wsl, start, toolset.mode, eraseMode));
    },
  };
}
