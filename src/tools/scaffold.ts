import { resolveBundledSkillPath } from '../core/runtime-paths.js';
import { resolveWorktree } from '../conductor/core/paths';
import { toContent, type V2ToolContext } from './shared/result';
import { deriveToolchainPrefix } from './shared/task-context';
import { yamlParse } from './shared/proc';
import path from 'path';
import fs from 'fs';

interface ScaffoldArgs {
  socName: string;
  socVendor: string;
  prodName: string;
  prodVendor: string;
  boardName?: string;
  archType?: string;
  toolchain?: string;
  systemLevel?: string;
}

export function createTool(location: string) {
  return {
    name: 'scaffold',
    description: `生成 OpenHarmony 芯片适配工程标准目录结构。
按 OH 主线规范创建 device/soc、device/board、vendor 三层目录，并生成基础 BUILD.gn、ohos.build、config.json、Kconfig 平台体系文件。
防覆盖：已存在的文件一律保留不写；SoC 芯片目录已存在 → SoC 层整体跳过（同 SoC 挂新板只生成板级/产品层）。返回新建/跳过清单。
组件注册使用 ohos.build（L0 lite 适配惯例，非 bundle.json）；Kconfig 平台文件是 LOSCFG_SOC_COMPANY / LOSCFG_ARCH_ARM_VER 的唯一来源，缺失会导致 SoC 模块静默不编译。
生成的文件内容按 systemLevel 参数适配 L0(arm/bin/mini) 或 L2(arm64/Image/standard)。
对应 create_project 原子任务，用于新芯片/新板级/新产品的适配工程初始化。`,
    input: {
      type: 'object' as const,
      properties: {
        socName: { type: 'string', description: 'SoC 名称，如 nrf52832、rk3568' },
        socVendor: { type: 'string', description: 'SoC 厂商，如 nordic、rockchip' },
        prodName: { type: 'string', description: '产品名称，如 nrf52832、cst92f42_xts_demo。决定 vendor/<厂商>/<产品>/ 与 out/<board>/<product> 第二段' },
        prodVendor: { type: 'string', description: '产品厂商（通常与 SoC 厂商相同），如 nordic、rockchip' },
        boardName: { type: 'string', description: '板级名称，如 cst92f4x_board。决定 device/board/<厂商>/<板级>/、config.json 的 board、BOARD_* Kconfig 与 out/<board>/<product> 第一段。默认 = prodName（单板单产品时不必填）' },
        archType: { type: 'string', description: 'L0 架构串（原 cortexType，已改名）：cortex-m0/cortex-m3/cortex-m4/cortex-m7，或 rv32imac/rv32imc 等 rv32*。按前缀定 family，board_arch / Kconfig select / 工具链前缀取自 skills/oh-chipadapt-l0/arch/<family>.yml。默认 cortex-m4' },
        toolchain: { type: 'string', description: '工具链名称或可执行文件路径（TaskContext.toolchain，如 arm-none-eabi-gcc 或 /opt/toolchain/bin/arm-none-eabi-gcc）。传入则 board_toolchain/board_toolchain_path/board_toolchain_prefix 按它生成；缺省用 profile toolchain.prefix' },
        systemLevel: { type: 'string', description: '系统层级：L0=mini/liteos_m（默认），L2=standard/linux' },
      },
      required: ['socName', 'socVendor', 'prodName', 'prodVendor'],
      additionalProperties: false,
    },
    async execute(args: ScaffoldArgs, context: V2ToolContext) {
      const files: string[] = [];
      const wt = resolveWorktree({ directory: location });
      const level = args.systemLevel ?? 'L0';
      // fail-closed：只支持 L0/L2。L1 会静默走 L2 分支生成 arm64/Image 骨架（错到编译期才暴露）
      if (level !== 'L0' && level !== 'L2') {
        throw new Error(
          `scaffold: 不支持的 systemLevel="${level}"（支持 L0=mini/liteos_m、L2=standard/linux）`);
      }
      // 名称安全校验：目录名片段直接拼进 path.join，穿越名会写出 worktree
      assertSafeName('socName', args.socName);
      assertSafeName('socVendor', args.socVendor);
      assertSafeName('prodName', args.prodName);
      assertSafeName('prodVendor', args.prodVendor);
      assertSafeName('boardName', args.boardName ?? args.prodName);
      const isL0 = level === 'L0';
      // 板级名缺省 = 产品名（单板单产品是常态）；板级与产品分离时（一块板挂多个产品）显式传入
      const a: ScaffoldGenArgs = { ...args, boardName: args.boardName ?? args.prodName };
      // K1：archType 解析在一切生成之前——profile 缺失/非法值在此 fail-closed，不产出半套骨架
      const arch = resolveArch(args.archType, args.toolchain);
      context.progress?.({ status: `生成适配工程: ${a.socVendor}/${a.socName}...` });

      const upper = (s: string) => s.replace(/[-.]/g, '_').toUpperCase();

      // --- SoC 层：芯片目录已存在（主线或既有适配）→ 整体跳过（同 SoC 挂新板只生成板级/产品层）---
      const socVendorDir = path.join(wt, 'device', 'soc', a.socVendor);
      const socDir = path.join(socVendorDir, a.socName);
      const socReused = fs.existsSync(socDir);
      if (!socReused) {
        files.push(...generateSocFiles(socVendorDir, socDir, a, upper, isL0, arch));
      }

      // --- 板级/产品层：走到本任务（fresh 路径）必定生成；同名已存在文件由 writeFile 保留不覆盖 ---
      const boardVendorDir = path.join(wt, 'device', 'board', a.socVendor);
      const boardDir = path.join(boardVendorDir, a.boardName);
      files.push(...generateBoardFiles(boardVendorDir, boardDir, a, upper, arch));

      const vendorDir = path.join(wt, 'vendor', a.prodVendor, a.prodName);
      files.push(...generateVendorFiles(vendorDir, a, isL0, arch));

      // 已存在的文件保留不覆盖（见 writeFile）
      const skippedFiles = files.filter((f) => skipped.includes(f));
      const created = files.filter((f) => !skipped.includes(f));
      skipped.length = 0;

      const sections: string[] = [];
      if (created.length > 0) {
        sections.push(`已创建 ${created.length} 个文件:\n${created.map((f) => `  ${path.relative(wt, f)}`).join('\n')}`);
      }
      if (skippedFiles.length > 0) {
        sections.push(`已存在保留不覆盖 ${skippedFiles.length} 个:\n${skippedFiles.map((f) => `  ${path.relative(wt, f)}`).join('\n')}`);
      }
      if (socReused) {
        sections.push(`SoC 层已存在（device/soc/${a.socVendor}/${a.socName}/），整体复用不生成——同 SoC 挂新板只生成板级/产品层`);
      }

      return toContent({
        title: `适配工程已生成: ${a.socVendor}/${a.socName} + ${a.prodVendor}/${a.prodName}`,
        output: sections.join('\n\n') || '（无文件操作）',
        metadata: {
          dir: path.relative(wt, path.join(wt, 'device')),
          files: created.map((f) => path.relative(wt, f)),
          soc_reused: socReused,
          socName: a.socName,
          socVendor: a.socVendor,
          boardName: a.boardName,
          prodName: a.prodName,
          prodVendor: a.prodVendor,
          systemLevel: a.systemLevel ?? 'L0',
          success: true,
        },
      });
    },
  };
}

/** 名称安全校验：目录名片段禁止路径分隔符与 . / ..（防 ../ 穿越写出 worktree） */
function assertSafeName(label: string, name: string): void {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) {
    throw new Error(
      `scaffold: ${label} 含非法字符（禁止路径分隔符与 . / ..）: "${name}"`);
  }
}

interface ScaffoldGenArgs {
  socName: string; socVendor: string; prodName: string; prodVendor: string
  boardName: string          // execute() 里已兜底为 prodName，生成函数可直接用
  archType?: string
  toolchain?: string         // TaskContext.toolchain 传入值优先；缺省用 profile toolchain.prefix
  systemLevel?: string
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

// writeFile 跳过的已存在文件（execute 读取后清空；scaffold 单工程只调一次，无并发）
const skipped: string[] = [];

/** 写文件（非覆盖）：已存在则保留原样、记入 skipped；返回路径供清单展示 */
function writeFile(filePath: string, content: string): string {
  if (fs.existsSync(filePath)) {
    skipped.push(filePath);
    return filePath;
  }
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content);
  return filePath;
}

// ── arch profile（架构差异值的唯一真源是 skills/oh-chipadapt-l0/arch/<family>.yml）──
interface ArchProfile {
  variants: Record<string, { boardCpu: string; boardArch: string; selectKconfig: string }>
  board_config: { soc_arch: string; target_cpu: string }
  toolchain: { prefix: string }
  archNormalize?: Record<string, string>
}

interface ArchInfo {
  family: string
  boardCpu: string           // RISC-V 恒 ""（config.gni 双留空）；ARM 为 cortex 型号
  boardArch: string          // ARM 为 armv7e-m 档；RISC-V 为 archType 原样透传（骨架期写入，IK 步骤 6 可清空）
  selectKconfig: string      // Kconfig select 值（ARCH_CORTEX_M4 / ARCH_RISCV32）
  archDir: string            // 树内 arch 子目录（arm / riscv32）
  socArch: string            // soc.gni 的架构声明（arm / riscv32）
  targetCpu: string          // config.json 的 target_cpu（arm / riscv32）
  toolchainPrefix: string    // 工具链前缀（arm-none-eabi- / riscv64-unknown-elf-）
}

/** arch profile YAML 的原始结构（snake_case，只声明 scaffold 消费的字段） */
interface ArchProfileDoc {
  match?: { arch_prefixes?: string[]; arch_normalize?: Record<string, string> }
  toolchain?: { prefix?: string }
  board_config?: {
    soc_arch?: string
    target_cpu?: string
    variants?: Record<string, { board_cpu?: string; board_arch?: string; select_kconfig?: string }>
  }
}

function readArchProfile(family: string): ArchProfile {
  const profilePath = resolveBundledSkillPath('oh-chipadapt-l0', 'arch', `${family}.yml`);
  if (!fs.existsSync(profilePath)) {
    throw new Error(`scaffold: arch profile 不存在: ${profilePath}（支持 cortex-m / riscv32）`);
  }
  const doc = yamlParse(fs.readFileSync(profilePath, 'utf8')) as ArchProfileDoc | null;
  if (!doc || typeof doc !== 'object') {
    throw new Error(`scaffold: 解析 arch profile 失败: ${profilePath}（需要 bun 或 js-yaml）`);
  }
  const bc = doc.board_config ?? {};
  // YAML 侧 snake_case → ArchProfile 的 camelCase（保持 resolveArch 消费契约不变）
  const variants: ArchProfile['variants'] = {};
  for (const [key, v] of Object.entries(bc.variants ?? {})) {
    variants[key] = {
      boardCpu: v?.board_cpu ?? '',
      boardArch: v?.board_arch ?? '',
      selectKconfig: v?.select_kconfig ?? '',
    };
  }
  return {
    variants,
    board_config: { soc_arch: bc.soc_arch ?? '', target_cpu: bc.target_cpu ?? '' },
    toolchain: { prefix: doc.toolchain?.prefix ?? '' },
    archNormalize: doc.match?.arch_normalize,
  };
}

/** 读指定 profile 的 match.arch_prefixes */
function matchProfilePrefixes(family: string, archType: string): boolean {
  const profilePath = resolveBundledSkillPath('oh-chipadapt-l0', 'arch', `${family}.yml`);
  if (!fs.existsSync(profilePath)) return false;
  const doc = yamlParse(fs.readFileSync(profilePath, 'utf8')) as ArchProfileDoc | null;
  if (!doc || typeof doc !== 'object') return false;
  return (doc.match?.arch_prefixes ?? []).some((p) => p && archType.startsWith(p));
}

function detectArchFamily(archType: string): string {
  if (archType.startsWith('cortex-m')) return 'cortex-m';
  if (matchProfilePrefixes('arm9', archType)) return 'arm9';
  if (archType.startsWith('rv32')) return 'riscv32';
  throw new Error(`scaffold: 不支持的 archType="${archType}"（支持 cortex-m* / rv32*）`);
}

function resolveArch(archType?: string, toolchain?: string): ArchInfo {
  const at = archType ?? 'cortex-m4';
  const family = detectArchFamily(at);
  const profile = readArchProfile(family);
  // 变体键：RISC-V 恒一档 'riscv32'（riscv32.yml 注释"本 family 恒一档"），与 rv32imac/rv32imc 等型号无关；
  // 其余按 profile 的 match.arch_normalize 归一（cortex-m4f→cortex-m4、cortex-m0plus→cortex-m0、arm968e-s→arm9），
  // 未命中则原样匹配 variants 键（cortex-m0/m3/m4/m7、arm9）。
  const key = family === 'riscv32' ? 'riscv32' : (profile.archNormalize?.[at] ?? at);
  const variant = profile.variants[key];
  if (!variant) {
    throw new Error(`scaffold: archType "${at}" 不在 ${family}.yml variants 中（已有: ${Object.keys(profile.variants).join(', ')}）`);
  }
  // 工具链：传入值优先（TaskContext.toolchain——profile 默认前缀可能与本机实际安装不符）
  const tcName = toolchain ?? `${profile.toolchain.prefix}gcc`;
  const tcPrefix = deriveToolchainPrefix(tcName) ?? '';
  return {
    family,
    boardCpu: family === 'riscv32' ? '' : variant.boardCpu,
    boardArch: family === 'riscv32' ? at : variant.boardArch,
    selectKconfig: variant.selectKconfig,
    archDir: family === 'riscv32' ? 'riscv32' : family,
    socArch: profile.board_config.soc_arch,
    targetCpu: profile.board_config.target_cpu,
    toolchainPrefix: tcPrefix,
  };
}

// =====================================================================
// device/soc/<vendor>/ — vendor 级（BUILD.gn + Kconfig 三件套）
// + device/soc/<vendor>/<soc>/ — 芯片级（BUILD.gn + Kconfig 两件套 + soc.gni）
// =====================================================================
function generateSocFiles(socVendorDir: string, socDir: string, args: ScaffoldGenArgs, upper: (s: string) => string, isL0: boolean, arch: ArchInfo): string[] {
  const files: string[] = [];
  const socArch = isL0 ? arch.socArch : 'arm64';
  const kernelImage = isL0 ? 'bin' : 'Image';

  if (!isL0) {
    // L2: 保持旧版最小骨架（Kconfig 体系是 L0 liteos_m 专用）
    files.push(writeFile(path.join(socDir, 'BUILD.gn'), `# ${args.socVendor} ${args.socName} SoC 适配
group("${args.socName}") {
  # import_kernel 节点补充 deps
}
`));
    files.push(writeFile(path.join(socDir, 'soc.gni'), `# ${args.socName} SoC 配置变量
soc_arch = "${socArch}"
kernel_image = "${kernelImage}"
uart_baudrate = 115200
`));
    return files;
  }

  // ---------- vendor 级: device/soc/<vendor>/BUILD.gn ----------
  files.push(writeFile(path.join(socVendorDir, 'BUILD.gn'), `import("//kernel/liteos_m/liteos.gni")

module_name = get_path_info(rebase_path("."), "name")
module_group(module_name) {
  modules = [ "${args.socName}" ]
}
`));

  // ---------- vendor 级: Kconfig.liteos_m.series ----------
  // SOC_SERIES + ARCH select → LOSCFG_ARCH_ARM_VER（错了 musl 不编译 memcpy）
  // 顶层架构 select 随 family：ARM → select ARM；RISC-V → select RISCV
  const archSelect = arch.family === 'riscv32' ? 'RISCV' : 'ARM';
  files.push(writeFile(path.join(socVendorDir, 'Kconfig.liteos_m.series'), `config SOC_SERIES_${upper(args.socName)}
    bool "${args.socVendor} ${args.socName} Series"
    select ${archSelect}
    select ${arch.selectKconfig}
`));

  // ---------- vendor 级: Kconfig.liteos_m.defconfig ----------
  files.push(writeFile(path.join(socVendorDir, 'Kconfig.liteos_m.defconfig'), `rsource "*/Kconfig.liteos_m.defconfig.series"
`));

  // ---------- vendor 级: Kconfig.liteos_m.soc ----------
  files.push(writeFile(path.join(socVendorDir, 'Kconfig.liteos_m.soc'), `orsource "${args.socName}/Kconfig.liteos_m.soc"
`));

  // ---------- 芯片级: BUILD.gn ----------
  files.push(writeFile(path.join(socDir, 'BUILD.gn'), `import("//kernel/liteos_m/liteos.gni")

module_name = get_path_info(rebase_path("."), "name")
module_group(module_name) {
  # merge 模式: import_kernel 任务追加 "sdk"/"liteos_m" 子模块 + config("board_config")
  # generate 模式: import_kernel 任务追加内核适配子模块
  modules = []
}
`));

  // ---------- 芯片级: Kconfig.liteos_m.soc ----------
  files.push(writeFile(path.join(socDir, 'Kconfig.liteos_m.soc'), `choice
    prompt "${args.socName} series SoC"
    depends on SOC_SERIES_${upper(args.socName)}

config SOC_${upper(args.socName)}
    bool "${args.socName}"
    default y

endchoice
`));

  // ---------- 芯片级: Kconfig.liteos_m.defconfig.series ----------
  // SOC_COMPANY → kernel/liteos_m BUILD.gn 的 SoC deps 取值，错值则 SoC 模块静默不编译
  files.push(writeFile(path.join(socDir, 'Kconfig.liteos_m.defconfig.series'), `if SOC_${upper(args.socName)}

config SOC_COMPANY
    string
    default "${args.socVendor}"

config SOC_NAME
    string
    default "${args.socName}"

endif
`));

  // ---------- 芯片级: soc.gni ----------
  files.push(writeFile(path.join(socDir, 'soc.gni'), `# ${args.socName} SoC 配置变量
soc_arch = "${socArch}"
kernel_image = "${kernelImage}"
uart_baudrate = 115200
`));

  return files;
}

// =====================================================================
// device/board/<vendor>/ — vendor 级（BUILD.gn + Kconfig 两件套）
// + device/board/<vendor>/<board>/ — 板级（BUILD.gn + Kconfig 两件套 + ohos.build + config.gni + hcs）
// =====================================================================
function generateBoardFiles(boardVendorDir: string, boardDir: string, args: ScaffoldGenArgs, upper: (s: string) => string, arch: ArchInfo): string[] {
  const files: string[] = [];

  // ---------- vendor 级: BUILD.gn ----------
  // 板级名决定子目录；单板厂商直接列出。多板厂商（如 chipsea 同时有 cst92f4x_board /
  // stm32f4_board …）应改为 modules = [] + if (defined(LOSCFG_BOARD_<UPPER>)) modules += [...]
  files.push(writeFile(path.join(boardVendorDir, 'BUILD.gn'), `import("//kernel/liteos_m/liteos.gni")

module_name = get_path_info(rebase_path("."), "name")
module_group(module_name) {
  modules = [ "${args.boardName}" ]
}
`));

  // ---------- vendor 级: Kconfig.liteos_m.boards ----------
  files.push(writeFile(path.join(boardVendorDir, 'Kconfig.liteos_m.boards'), `menu "${args.socVendor} Boards"

config BOARD_${upper(args.boardName)}
    bool "${args.boardName}"
    default n

endmenu
`));

  // ---------- vendor 级: Kconfig.liteos_m.defconfig.boards ----------
  files.push(writeFile(path.join(boardVendorDir, 'Kconfig.liteos_m.defconfig.boards'), `rsource "*/Kconfig.liteos_m.defconfig.board"
`));

  // ---------- 板级: BUILD.gn ----------
  files.push(writeFile(path.join(boardDir, 'BUILD.gn'), `import("//kernel/liteos_m/liteos.gni")

module_name = get_path_info(rebase_path("."), "name")
module_group(module_name) {
  modules = [ "liteos_m" ]
}
`));

  // ---------- 板级: Kconfig.liteos_m.board ----------
  files.push(writeFile(path.join(boardDir, 'Kconfig.liteos_m.board'), `mainmenu "${args.socVendor} ${args.boardName} Board Configuration"

config BOARD_${upper(args.boardName)}
    bool "${args.boardName}"
    default y

source "../../device/soc/${args.socVendor}/Kconfig.liteos_m.series"
`));

  // ---------- 板级: Kconfig.liteos_m.defconfig.board ----------
  files.push(writeFile(path.join(boardDir, 'Kconfig.liteos_m.defconfig.board'), `if BOARD_${upper(args.boardName)}

config DEVICE_BOARD_PATH
    string
    default "device/board/${args.socVendor}/${args.boardName}"

config DEVICE_BOARD_CONFIG
    string
    default "hcs"

endif
`));

  // ---------- 板级: ohos.build（组件注册，L0 惯例，不用 bundle.json）----------
  // subsystem 名 = device_<板级名>；校验：grep '"subsystem": "device_<board>"'
  files.push(writeFile(path.join(boardDir, 'ohos.build'), `{
  "parts": {
    "device_${args.boardName}": {
      "module_list": [
        "//device/board/${args.socVendor}/${args.boardName}:${args.boardName}"
      ]
    }
  },
  "subsystem": "device_${args.boardName}"
}
`));

  // ---------- 板级: liteos_m/config.gni（合法空壳）----------
  // 这 4 个变量在 build/lite/config/BUILD.gn 的 config("board_config") 里**无 defined() 保护**，
  // 未定义即 gn gen 直接失败（Undefined identifier）。先给合法空值，内容由 import_kernel
  // （架构字段 / cflags / ld_flags / force_link_libs）与 generate_kernel_init 填。
  // board_arch：RISC-V 在骨架期即写入（arch/BUILD.gn 与 BUILDCONFIG.gn 无守卫引用）；
  //   ARM 维持既有产物——board_arch 归 import_kernel 步骤 6，保证 ARM 输出零漂移。
  // board_asmflags 有 defined() 保护（build/lite/config/BUILD.gn），归 import_kernel 步骤 6，此处不生成。
  const boardArchLine = arch.family === 'riscv32' ? `board_arch = "${arch.boardArch}"\n` : '';
  // 工具链：传入值优先（TaskContext.toolchain——profile 默认前缀可能与本机实际安装不符）；未传用 profile 默认
  // 允许传可执行文件路径：board_toolchain 填 basename，board_toolchain_path 填所在目录
  const rawToolchain = args.toolchain ?? `${arch.toolchainPrefix}gcc`;
  const tcParts = rawToolchain.split(/[\\/]/);
  const tcName = tcParts.pop() ?? rawToolchain;
  const tcPath = tcParts.join('/');
  const tcPrefix = deriveToolchainPrefix(tcName) ?? '';
  files.push(writeFile(path.join(boardDir, 'liteos_m', 'config.gni'), `# L0 板级配置骨架 —— 内容由 import_kernel / generate_kernel_init 填
# board_cflags / board_cxx_flags / board_ld_flags / board_include_dirs 被
# build/lite/config/BUILD.gn 无守卫地 += ，故此处必须先给合法空值（不能留未定义）
kernel_type = "liteos_m"
kernel_version = ""
board_cpu = "${arch.boardCpu}"
${boardArchLine}board = "${args.boardName}"
board_toolchain = "${tcName}"
use_board_toolchain = true
board_toolchain_type = "gcc"
board_toolchain_prefix = "${tcPrefix}"
board_toolchain_path = "${tcPath}"

# —— 待补：import_kernel 步骤 6 ——
board_cflags = []
board_cxx_flags = []
board_ld_flags = []
board_include_dirs = []
`));

  // ---------- 板级: liteos_m/BUILD.gn（合法空壳）----------
  // 不能用 deps = [ ":${module_name}" ] 指向尚未存在的目标：GN 会报 Unresolved dependencies
  // （且 module_name 未使用会被判 Assignment had no effect）。两个 group 是必需的——
  // 上层 device/board/<vendor>/<board>/BUILD.gn 的 module_group(modules=["liteos_m"])
  // 会把 "liteos_m" 原样当 label 用，并取 "liteos_m:public"。
  files.push(writeFile(path.join(boardDir, 'liteos_m', 'BUILD.gn'), `import("//kernel/liteos_m/liteos.gni")
import("config.gni")

if (ohos_kernel_type == "liteos_m") {
  # generate_kernel_init：新增 module_name = "bsp_config" 与 kernel_module(module_name)，
  # 把下面两个 group 的 deps 指向它，并补 config("public") 的 ldflags / libs
  group("liteos_m") {
    deps = []
  }
  group("board") {
    deps = []
  }

  config("public") {
  }
}
`));

  // ---------- 板级: HCS 配置目录 ----------
  files.push(writeFile(path.join(boardDir, 'config', 'device_info.hcs'), `// ${args.prodName} 设备信息配置
root {
  device_info {
    match_attr = "device_info";
    device0 {
      deviceName = "${args.prodName}";
    }
  }
}
`));

  return files;
}

// =====================================================================
// vendor/<vendor>/<product>/ — ohos.build + config.json + BUILD.gn + hals
// =====================================================================
function generateVendorFiles(vendorDir: string, args: ScaffoldGenArgs, isL0: boolean, arch: ArchInfo): string[] {
  const files: string[] = [];
  const productType = isL0 ? 'mini' : 'standard';
  const kernelType = isL0 ? 'liteos_m' : 'linux';
  const targetCpu = isL0 ? arch.targetCpu : 'arm64';

  // ---------- ohos.build（组件注册，非 bundle.json）----------
  files.push(writeFile(path.join(vendorDir, 'ohos.build'), generateVendorOhosBuild(args)));

  // ---------- config.json（L0: 必填字段 + 最小系统；组件 feature 由 generate_kernel_init 追加）----------
  files.push(writeFile(path.join(vendorDir, 'config.json'),
    generateVendorConfigJson(args, isL0, productType, kernelType, targetCpu)));

  // ---------- BUILD.gn（空 group，禁止 deps）----------
  files.push(writeFile(path.join(vendorDir, 'BUILD.gn'), `group("${args.prodName}") {
}
`));

  // ---------- hals 占位（product_adapter_dir 指向的目录必须存在）----------
  files.push(writeFile(path.join(vendorDir, 'hals', 'BUILD.gn'), `group("hals") {
}
`));

  return files;
}

function generateVendorOhosBuild(args: ScaffoldGenArgs): string {
  return `{
  "parts": {
    "product_${args.prodName}": {
      "module_list": [
        "//vendor/${args.prodVendor}/${args.prodName}:${args.prodName}"
      ]
    }
  },
  "subsystem": "product_${args.prodName}"
}
`;
}

function generateVendorConfigJson(
  args: ScaffoldGenArgs,
  isL0: boolean,
  productType: string,
  kernelType: string,
  targetCpu: string,
): string {
  if (isL0) {
    return generateL0ConfigJson(args, productType, kernelType, targetCpu);
  }
  // L2 保持最小骨架
  return generateL2ConfigJson(args, productType, kernelType, targetCpu);
}

/** L0 config.json subsystems 静态块（commonlibrary/hiviewdfx/startup/systemabilitymgr；kernel 项随 kernelType 插值） */
const L0_STATIC_SUBSYSTEMS = `    {
      "subsystem": "commonlibrary",
      "components": [
        { "component": "utils_lite", "features": ["utils_lite_feature_file = true"] }
      ]
    },
    {
      "subsystem": "hiviewdfx",
      "components": [
        { "component": "hilog_lite", "features": ["hilog_lite_disable_hilog_static = true"] },
        { "component": "hievent_lite", "features": [] },
        { "component": "hiview_lite", "features": [] }
      ]
    },
    {
      "subsystem": "startup",
      "components": [
        { "component": "bootstrap_lite", "features": [] },
        { "component": "init", "features": ["init_feature_begetctl_liteos = true", "init_lite_use_thirdparty_mbedtls = true"] }
      ]
    },
    {
      "subsystem": "systemabilitymgr",
      "components": [
        { "component": "samgr_lite", "features": [] }
      ]
    }`;

function generateL0ConfigJson(
  args: ScaffoldGenArgs,
  productType: string,
  kernelType: string,
  targetCpu: string,
): string {
  return `{
  "product_name": "${args.prodName}",
  "product_company": "${args.prodVendor}",
  "product_device": "${args.prodName}",
  "version": "3.0",
  "type": "${productType}",
  "ohos_version": "OpenHarmony 1.0",
  "device_company": "${args.socVendor}",
  "board": "${args.boardName}",
  "kernel_type": "${kernelType}",
  "kernel_version": "",
  "build_dir": "build",
  "target_cpu": "${targetCpu}",
  "target_os": "ohos",
  "vendor_adapter_dir": "//device/soc/${args.socVendor}",
  "product_adapter_dir": "//vendor/${args.prodVendor}/${args.prodName}/hals",
  "third_party_dir": "//third_party",
  "bin_list": [{
    "elf_name": "${args.prodName}",
    "enable": "true",
    "force_link_libs": [
      "bootstrap"
    ]
  }],
  "subsystems": [
    {
      "subsystem": "kernel",
      "components": [
        { "component": "${kernelType}", "features": [] }
      ]
    },
${L0_STATIC_SUBSYSTEMS}
  ]
}
`;
}

function generateL2ConfigJson(
  args: ScaffoldGenArgs,
  productType: string,
  kernelType: string,
  targetCpu: string,
): string {
  return `{
  "product_name": "${args.prodName}",
  "product_company": "${args.prodVendor}",
  "product_device": "${args.prodName}",
  "version": "3.0",
  "type": "${productType}",
  "device_company": "${args.socVendor}",
  "board": "${args.boardName}",
  "kernel_type": "${kernelType}",
  "kernel_version": "",
  "build_dir": "build",
  "target_cpu": "${targetCpu}",
  "target_os": "ohos",
  "subsystems": [
    {
      "subsystem": "kernel",
      "components": [
        { "component": "${kernelType}", "features": [] }
      ]
    }
  ]
}
`;
}
