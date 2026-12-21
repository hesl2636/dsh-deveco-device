import fs from 'fs';
import path from 'path';
import { shell } from '../proc';

/** 通用递归扫描：match 返回 true 的文件被收集，limit 限制结果数（深度上限 8 防大目录卡死） */
function walkCollect(dir: string, match: (name: string) => boolean, limit: number): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  function walk(d: string, depth: number) {
    if (depth > 8 || results.length >= limit) {
      return; // 深度上限 + 收集够即停，避免超大目录树全量遍历
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return; // 权限受限目录跳过
    }
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'out') {
        walk(full, depth + 1);
      } else if (entry.isFile() && match(entry.name)) {
        results.push(full);
      }
    }
  }
  walk(dir, 0);
  return results.slice(0, limit);
}

/** 扫描目录下所有 HCS 文件（限制数量防卡死） */
export function globHcs(dir: string): string[] {
  return walkCollect(dir, (n) => n.endsWith('.hcs'), 20);
}

/** 扫描目录下所有源码文件（.c/.cc/.cpp/.h/.hpp，限制数量） */
export function globSource(dir: string): string[] {
  return walkCollect(dir, (n) => /\.(c|cc|cpp|h|hpp)$/.test(n), 20);
}

/** 扫描目录下所有 BUILD.gn / .gni（限制数量） */
export function globGn(dir: string): string[] {
  return walkCollect(dir, (n) => n === 'BUILD.gn' || n.endsWith('.gni'), 40);
}

/** 查找 gn 工具路径（PATH 或 prebuilts 目录） */
export async function findGn(): Promise<string | null> {
  try {
    const r = await shell`which gn`;
    if (r.exitCode === 0) {
      return 'gn';
    }
  } catch { /* ignore */ }
  const candidates = [
    path.join(process.cwd(), 'prebuilts', 'build-tools', 'linux-x86', 'bin', 'gn'),
    path.join(process.cwd(), 'prebuilts', 'build-tools', 'linux-x86_64', 'bin', 'gn'),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

/** 查找产品级 out 目录（含 args.gn），用于 gn gen --check */
export function findGnOutDir(worktree: string): string | null {
  const outRoot = path.join(worktree, 'out');
  if (!fs.existsSync(outRoot)) {
    return null;
  }
  for (const entry of fs.readdirSync(outRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const product = path.join(outRoot, entry.name);
    let subs: fs.Dirent[];
    try {
      subs = fs.readdirSync(product, { withFileTypes: true });
    } catch {
      continue; // 权限受限目录跳过
    }
    for (const sub of subs) {
      if (!sub.isDirectory()) {
        continue;
      }
      const dir = path.join(product, sub.name);
      if (fs.existsSync(path.join(dir, 'args.gn'))) {
        return dir;
      }
    }
  }
  return null;
}

/** 查找当前产品的 vendor config.json（优先匹配 ohos_config.json 记录的当前产品） */
export function globVendorConfig(worktree: string): string | null {
  const vendorRoot = path.join(worktree, 'vendor');
  if (!fs.existsSync(vendorRoot)) {
    return null;
  }

  // 优先从 ohos_config.json 读取当前产品，避免误扫其他产品
  let currentProduct = '';
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(worktree, 'out', 'ohos_config.json'), 'utf-8'));
    const cfg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    currentProduct = String(cfg.product ?? cfg.product_name ?? '').toLowerCase();
  } catch { /* 无 ohos_config.json 时回退全扫描 */ }

  const found: string[] = [];
  let vendors: fs.Dirent[];
  try {
    vendors = fs.readdirSync(vendorRoot, { withFileTypes: true });
  } catch {
    return null; // 权限受限目录跳过
  }
  for (const vendor of vendors) {
    if (!vendor.isDirectory()) {
      continue;
    }
    let products: fs.Dirent[];
    try {
      products = fs.readdirSync(path.join(vendorRoot, vendor.name), { withFileTypes: true });
    } catch {
      continue; // 权限受限目录跳过
    }
    for (const product of products) {
      if (!product.isDirectory()) {
        continue;
      }
      const cfg = path.join(vendorRoot, vendor.name, product.name, 'config.json');
      if (!fs.existsSync(cfg)) {
        continue;
      }
      if (currentProduct && product.name.toLowerCase().startsWith(currentProduct)) {
        return cfg;
      }
      found.push(cfg);
    }
  }
  return found[0] ?? null;
}

/** 查找 hc-gen 工具（L0 HCS schema 校验用），找不到返回 null */
export async function findHcGen(): Promise<string | null> {
  const candidates = ['hc-gen', 'hcgen'];
  for (const c of candidates) {
    try {
      const r = await shell`which ${c}`;
      if (r.exitCode === 0) {
        return c;
      }
    } catch { /* ignore */ }
  }
  const prebuilt = path.join(process.cwd(), 'prebuilts', 'build-tools', 'linux-x86', 'bin', 'hc-gen');
  return fs.existsSync(prebuilt) ? prebuilt : null;
}

/** 解析契约模板变量 JSON（任意值为 string，失败返回空对象） */
export function parseVars(json: string | undefined): Record<string, string> {
  if (!json) {
    return {};
  }
  try {
    const raw: unknown = JSON.parse(json);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        out[k] = String(v);
      }
      return out;
    }
  } catch { /* ignore */ }
  return {};
}
