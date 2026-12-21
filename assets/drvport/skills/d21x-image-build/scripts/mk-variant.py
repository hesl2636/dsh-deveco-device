#!/usr/bin/env python3
"""mk-variant.py — 从产品 defconfig 派生一份变体配置。

为什么需要它：变体 defconfig 的第一行 CONFIG_PRJ_DEFCONFIG_FILENAME 必须等于自己的文件名，
否则每次 scons 都会 re-apply 产品配置、把新开关全部重置（现象：构建「成功」但开关没生效）。
手抄容易漏，所以用脚本派生。

用法：
  mk-variant.py --base d21x_d211db-v3-nand_rt-thread_liteos_defconfig --suffix s6 \
      CONFIG_AIC_USING_EPWM=y CONFIG_AIC_EPWM_TEST=y

参数：
  --base    基线 defconfig：文件名（在 --configs 里找）或路径
  --suffix  变体后缀，只允许 [A-Za-z0-9_-]
  --configs 配置目录，默认 <cwd>/target/configs
  --force   覆盖已存在的变体

输出：目标文件路径、变体 prj 名（= 文件名去掉 _defconfig，产物目录 output/<该名>/）。
退出码：0 成功；1 基线不存在 / 变体已存在（未加 --force）；2 用法错误。
"""
import argparse
import pathlib
import re
import sys

KEY = re.compile(r"^(CONFIG_[A-Za-z0-9_]+)=")


def load(path):
    return path.read_text(encoding="utf-8").splitlines()


def main():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--suffix", required=True)
    ap.add_argument("--configs", default="target/configs")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("assign", nargs="*", help="KEY=VALUE，追加或覆盖")
    a = ap.parse_args()

    if not re.fullmatch(r"[A-Za-z0-9_-]+", a.suffix):
        print(f"坏的后缀: {a.suffix}", file=sys.stderr)
        return 2
    bad = [s for s in a.assign if "=" not in s or not KEY.match(s)]
    if bad:
        print(f"坏的赋值: {bad}", file=sys.stderr)
        return 2

    cfgd = pathlib.Path(a.configs)
    base = pathlib.Path(a.base)
    if not base.exists():
        base = cfgd / a.base
        if not base.exists() and not a.base.endswith("_defconfig"):
            base = cfgd / (a.base + "_defconfig")
    if not base.exists():
        print(f"基线不存在: {a.base}", file=sys.stderr)
        return 1

    stem = base.name[: -len("_defconfig")] if base.name.endswith("_defconfig") else base.name
    out = cfgd / f"{stem}_{a.suffix}_defconfig"
    if out.exists() and not a.force:
        print(f"已存在: {out}（要覆盖加 --force）", file=sys.stderr)
        return 1

    overrides, order = {}, []
    for s in a.assign:
        k, v = s.split("=", 1)
        if k not in overrides:
            order.append(k)
        overrides[k] = v

    keep = []
    for line in load(base):
        m = KEY.match(line)
        if not m:
            keep.append(line)
            continue
        k = m.group(1)
        if k == "CONFIG_PRJ_DEFCONFIG_FILENAME":   # 必须等于自己的文件名
            continue
        if k in overrides:                          # 旧的同名行丢掉，用新值
            continue
        keep.append(line)

    body = [f'CONFIG_PRJ_DEFCONFIG_FILENAME="{out.name}"'] + keep
    body += [f"{k}={overrides[k]}" for k in order]
    out.write_text("\n".join(body) + "\n", encoding="utf-8")

    prj = out.name[: -len("_defconfig")]
    print(f"变体配置: {out}")
    print(f"产物目录: output/{prj}/images/")
    print(f"构建: scons --apply-def={out.name} && scons -j16")
    return 0


if __name__ == "__main__":
    sys.exit(main())
