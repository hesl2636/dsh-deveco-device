#!/usr/bin/env python3
"""LOSCFG 宏全量校验（kernel_init 契约 command 断言调用）.

用法: python3 loscfg_check.py <target_config.h 相对路径> <vendor>

判定（退出码）:
  0 = 全部宏合法（主线/移植层域内，或 SDK porting 宏有消费者）
  1 = 存在错名（无任何消费者——编译零告警、内核静默回退默认值）
  2 = 用法/文件错误

原理: target_config.h 的 #define/#undef LOSCFG_* 宏，
  ① 在合法域（kernel/liteos_m 源码 + third_party/musl/porting/liteos_m 全文件，
     全芯片稳定）出现 → 合法；
  ② 域外 → 查本芯片适配层（device/soc/<vendor>、device/board/<vendor>、vendor/<vendor>，
     排除被检文件自身）是否有消费者（任意文本引用）→ 有 = SDK porting 宏放行；
  ③ 无消费者 = 错名。
判例（cst92f42）: LOSCFG_BASE_CORE_IPC_* 多写 CORE_ 段 → 内核回退 6/6/6 →
  mutex 池耗尽 → samgr vector 反复清空 → "failed to register feature or api"
  + 调度器后死寂。
"""
import re
import glob
import os
import sys

EXIT_OK, EXIT_BAD, EXIT_USAGE = 0, 1, 2


def read_all(pats, src_only=True):
    exts = ('.h', '.c', '.S') if src_only else ('.h', '.c', '.S', '.gn', '.gni', '.txt', '.md')
    return [f for p in pats for f in glob.glob(p, recursive=True)
            if os.path.isfile(f) and f.endswith(exts)]


def main():
    if len(sys.argv) < 3:
        print("用法: loscfg_check.py <target_config.h> <vendor>", file=sys.stderr)
        sys.exit(EXIT_USAGE)
    tc_path, vendor = sys.argv[1], sys.argv[2]
    if not os.path.isfile(tc_path):
        print(f"文件不存在: {tc_path}", file=sys.stderr)
        sys.exit(EXIT_USAGE)

    # ① 合法域（限定、全芯片稳定）：主线内核源码 + musl porting 全文件
    legal = set()
    for f in read_all(['kernel/liteos_m/**/*.h', 'kernel/liteos_m/**/*.c', 'kernel/liteos_m/**/*.S'], True) \
            + read_all(['third_party/musl/porting/liteos_m/**/*'], False):
        with open(f, errors='ignore') as fh:
            legal |= set(re.findall(r'\bLOSCFG_[A-Z0-9_]+', fh.read()))

    with open(tc_path, errors='ignore') as fh:
        tc = fh.read()
    defined = set()
    for m in re.findall(r'^#\s*(?:define|undef)\s+(LOSCFG_[A-Z0-9_]+)', tc, re.M):
        defined.add(m)

    ok = defined & legal
    unknown = sorted(defined - legal)
    if not unknown:
        print(f"OK: 全部 {len(defined)} 个 LOSCFG_ 宏均在合法域（主线内核+musl porting）")
        sys.exit(EXIT_OK)

    # ② 域外宏 → 消费者查找（本芯片适配层，排除被检文件自身）
    adapt = [f for f in read_all(
        [f'device/soc/{vendor}/**/*', f'device/board/{vendor}/**/*', f'vendor/{vendor}/**/*'], False)
        if f != tc_path]
    errors, sdk = [], []
    for m in unknown:
        pat = re.compile(rf'\b{m}\b')
        users = [f for f in adapt if pat.search(open(f, errors='ignore').read())]
        (sdk if users else errors).append(f"{m}←{os.path.relpath(users[0])}" if users else m)

    if sdk:
        print(f"WARN: SDK porting 宏（有消费者，放行）: {'; '.join(sdk)}")
    if errors:
        print(f"FAIL: 错名（无消费者，内核静默回退默认值）: {', '.join(errors)}")
        sys.exit(EXIT_BAD)
    print(f"OK: {len(ok)} 主线宏 + {len(sdk)} SDK porting 宏，无错名")
    sys.exit(EXIT_OK)


if __name__ == '__main__':
    main()
