/**
 * 转换前预检：Node 侧镜像 gen_precheck.ps1 的 throw 点
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ErrorItem } from '../types.js';

export interface PreflightInput {
  workdir: string;
  uvprojx?: string;
  projName?: string;
}

export interface PreflightResult {
  errors: ErrorItem[];
  warnings: string[];
  resolved: {
    vendorAbs: string | null;
    buildRoot: string | null;
    projName: string | null;
  };
}

/** 递归探测 <root> 下名为 <name> 的文件 */
function findFiles(root: string, name: string): string[] {
  if (process.platform === 'win32') {
    const r = spawnSync('cmd.exe', ['/c', 'dir', '/s', '/b', path.join(root, name)], { encoding: 'utf8' });
    if (r.error || r.status !== 0) return [];
    return r.stdout.split('\n').map(s => s.trim()).filter(Boolean).sort();
  }
  const r = spawnSync('find', [root, '-name', name, '-type', 'f'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return [];
  return r.stdout.split('\n').map(s => s.trim()).filter(Boolean).sort();
}

const RESERVED_LEAVES = new Set(['out', 'build', 'gen', 'obj', 'Debug', 'Release']);

export interface OutIdentity {
  buildRoot: string | null;
  product: string | null;
  company: string | null;
  boardDir: string | null;
  productDir: string | null;
  deviceName: string | null;
}

/**
 * 读 out 身份：定位最顶层 build.ninja 并解析同级 args.gn 的产品/厂商/路径字段
 */
export function readOutIdentity(outDir: string): OutIdentity {
  const id: OutIdentity = {
    buildRoot: null, product: null, company: null,
    boardDir: null, productDir: null, deviceName: null,
  };
  if (!fs.existsSync(outDir)) return id;
  const ninjaFiles = findFiles(outDir, 'build.ninja');
  if (ninjaFiles.length === 0) return id;
  const depths = ninjaFiles.map(f => f.slice(outDir.length).split(path.sep).filter(Boolean).length);
  const minDepth = Math.min(...depths);
  const topmost = ninjaFiles.filter((_, i) => depths[i] === minDepth);
  if (topmost.length !== 1) return id;
  id.buildRoot = path.dirname(topmost[0]);
  const argsGnPath = path.join(id.buildRoot, 'args.gn');
  if (!fs.existsSync(argsGnPath)) return id;
  try {
    // args.gn 值可能折行，先拼接续行再取值
    const text = fs.readFileSync(argsGnPath, 'utf8').replace(/\r?\n\s+/g, ' ');
    const str = (key: string): string | null => {
      const m = new RegExp(`(?:^|\\s)${key}\\s*=\\s*"([^"]*)"`).exec(text);
      return m ? m[1] : null;
    };
    id.product = str('product_name');
    id.company = str('device_company');
    id.deviceName = str('device_name');
    const devicePath = str('device_path')?.replace(/\\/g, '/');
    const productPath = str('product_path')?.replace(/\\/g, '/');
    if (devicePath) {
      const m = /\/device\/board\/([^/]+)\/([^/]+)/.exec(devicePath);
      if (m) {
        id.company = id.company ?? m[1];
        id.boardDir = m[2];
      }
    }
    if (productPath) {
      const m = /\/vendor\/([^/]+)\/([^/]+)/.exec(productPath);
      if (m) {
        id.company = id.company ?? m[1];
        id.productDir = m[2];
      }
    }
  } catch {
    // args.gn 读取失败：按无身份处理，由预检/推导给出指引
  }
  return id;
}

export function preflight(input: PreflightInput): PreflightResult {
  const errors: ErrorItem[] = [];
  const warnings: string[] = [];
  const resolved: PreflightResult['resolved'] = { vendorAbs: null, buildRoot: null, projName: null };
  const { workdir } = input;

  // out：build.ninja 定位
  const outDir = path.join(workdir, 'out');
  const ninjaFiles = findFiles(outDir, 'build.ninja');
  if (ninjaFiles.length === 0) {
    errors.push({
      code: 'out_no_build_ninja',
      field: 'out',
      message:
        `out 中未找到 build.ninja：${outDir}\n` +
        '  build.ninja 是 GN 构建图入口，内核架构、target 清单、编译宏与包含路径都从它解析，缺失没有替代来源。\n' +
        '  正常产物位置：out/<板级目录>/<产品>/build.ninja（与 args.gn、project.json、OHOS_Image.map 同级）。\n' +
        '  处理：确认构建机已跑完 hb build -f，再用 --out 指向完整 out 重新暂存。',
    });
  } else {
    const depths = ninjaFiles.map(f => f.slice(outDir.length).split(path.sep).filter(Boolean).length);
    const minDepth = Math.min(...depths);
    const topmost = ninjaFiles.filter((_, i) => depths[i] === minDepth);
    if (topmost.length === 1) {
      resolved.buildRoot = path.dirname(topmost[0]);
      // config.h 检查
      if (!fs.existsSync(path.join(resolved.buildRoot, 'config.h'))) {
        errors.push({
          code: 'out_no_config_h',
          field: 'out',
          message:
            `out 构建根缺 config.h：${resolved.buildRoot}\n` +
            '  config.h 是 Kconfig 全量宏副本，LOSCFG_ARCH_CPU 的唯一真值来源；缺失时架构按 ninja 多数票\n' +
            '  推断，判不出会按 cortex-m4 猜，架构猜错会让文件裁决、编译选项、启动文件整套错位。\n' +
            '  处理：确认 hb build -f 跑完后拷贝了完整 out（不要只挑文件拷），再重新暂存。',
        });
      }
      // projName 推断：显式优先
      if (input.projName) {
        resolved.projName = input.projName;
      } else {
        const leaf = path.basename(resolved.buildRoot);
        resolved.projName = RESERVED_LEAVES.has(leaf) ? null : leaf;
      }
    } else {
      errors.push({
        code: 'out_multi_build_roots',
        field: 'out',
        message:
          `out 下发现 ${topmost.length} 个同层级构建目录（含 build.ninja），非交互模式无法选择：\n` +
          topmost.map(d => `    ${d}`).join('\n') + '\n' +
          '  处理：用 --out 指向其中一个具体的构建目录后重新执行。',
      });
    }
  }

  // 原厂 Keil 工程：--uvprojx 显式验证或 sdk/ 自动探测
  if (input.uvprojx) {
    const vend = resolveUvprojxArg(workdir, input.uvprojx);
    if (vend.err) {
      errors.push({ code: 'uvprojx_invalid', field: 'uvprojx', message: vend.err });
    } else if (vend.abs) {
      const proj = pickUvprojx(vend.abs);
      if (proj.err) {
        errors.push({ code: 'uvprojx_invalid', field: 'uvprojx', message: proj.err });
      } else if (proj.abs) {
        resolved.vendorAbs = proj.abs;
      }
    }
  } else {
    const sdkDir = path.join(workdir, 'sdk');
    const cands = findFiles(sdkDir, '*.uvprojx');
    if (cands.length === 0) {
      errors.push({
        code: 'uvprojx_missing',
        field: 'uvprojx',
        message:
          `未指定 --uvprojx，且 ${sdkDir} 下没有找到 .uvprojx\n` +
          '  请用 --sdk 暂存原厂 SDK（内含 Keil 工程），或用 --uvprojx 指定工作副本内的 .uvprojx 路径。',
      });
    } else if (cands.length === 1) {
      resolved.vendorAbs = cands[0];
    } else {
      errors.push({
        code: 'uvprojx_ambiguous',
        field: 'uvprojx',
        message:
          `sdk/ 下发现 ${cands.length} 个 Keil 工程，非交互模式无法选择：\n` +
          cands.map(c => `    ${c}`).join('\n') + '\n' +
          '  处理：用 --uvprojx 指定其中之一（相对 sdk/ 的路径或工作副本内绝对路径）。',
      });
    }
  }

  // pkg：board/soc/vendor 三层至少一层有内容
  const pkgLayers = ['board', 'soc', 'vendor'] as const;
  const found: string[] = [];
  for (const layer of pkgLayers) {
    const d = path.join(workdir, 'pkg', layer);
    if (fs.existsSync(d) && fs.readdirSync(d).some(n => n !== 'README.md')) found.push(layer);
  }
  if (found.length === 0) {
    errors.push({
      code: 'pkg_missing',
      field: 'pkg',
      message:
        `厂商适配包缺失：${path.join(workdir, 'pkg')} 下 board/soc/vendor 三层都没有内容\n` +
        '  需要的材料：target_config.h（内核配置）、board_syspara.c 或含 const 参数表的板级源（产品参数表）、\n' +
        '  以及板级与芯片层的原厂源文件。缺了这些工程照样能生成，但 param_cfg.h 全是默认值 "default"、\n' +
        '  target_config.h 落空，到 Keil 编译阶段才报缺。\n' +
        '  处理：用 --pkg 指向 OHOS 工作区（含 device/board、device/soc、vendor），board/soc/vendor 三层按 out 产物身份自动定位。',
    });
  } else if (found.length < 3) {
    warnings.push(`pkg 适配包仅 ${found.join('、')} 层有内容（board/soc/vendor 未全）`);
  }

  // projName 字符校验
  if (input.projName && /[\\/:*?"<>|]/.test(input.projName)) {
    errors.push({
      code: 'proj_name_invalid',
      field: 'proj-name',
      message: `--proj-name 含非法文件名字符：${input.projName}`,
    });
  }

  return { errors, warnings, resolved };
}

/**
 * 解析 --uvprojx 参数
 */
function resolveUvprojxArg(workdir: string, uvprojx: string): { err?: string; abs?: string } {
  const abs = path.isAbsolute(uvprojx) ? uvprojx : path.join(workdir, 'sdk', uvprojx);
  const inWorkdir = abs.startsWith(workdir + path.sep) || abs === workdir;
  if (!inWorkdir) {
    return {
      err:
        `--uvprojx 路径不在工作副本内：${abs}\n` +
        '  须为相对 sdk/ 的路径、工作副本内的绝对路径，或 --sdk 源目录内的路径（自动映射到暂存后的 sdk/）。',
    };
  }
  if (!fs.existsSync(abs)) {
    return { err: `--uvprojx 指定的路径不存在：${abs}` };
  }
  return { abs };
}

/** 取其中唯一 .uvprojx 文件 */
function pickUvprojx(abs: string): { err?: string; abs?: string } {
  const stat = fs.statSync(abs);
  if (stat.isFile()) return { abs };
  const projs = fs.readdirSync(abs).filter(n => n.endsWith('.uvprojx')).sort();
  if (projs.length === 0) {
    return { err: `--uvprojx 目录中没有 .uvprojx：${abs}` };
  }
  if (projs.length > 1) {
    return {
      err:
        `--uvprojx 目录下有 ${projs.length} 个 Keil 工程，非交互模式无法选择：\n` +
        projs.map(p => `    ${path.join(abs, p)}`).join('\n') + '\n' +
        '  处理：--uvprojx 直接指定 .uvprojx 文件路径。',
    };
  }
  return { abs: path.join(abs, projs[0]) };
}
