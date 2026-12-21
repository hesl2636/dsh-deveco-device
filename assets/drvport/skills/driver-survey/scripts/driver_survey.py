#!/usr/bin/env python3
# SC-03 driver_survey.py: 待迁移驱动范围摸底，输出驱动清单、绑定硬件/芯片、驱动间依赖（driver-survey/v1）
# 驱动单元由 --unit-root DIR[:DEPTH] 指定（DIR 下第 DEPTH 层子目录各为一个单元，同名单元跨层聚合为 group）
# 带 --osapi-json 时按 KB-01 原则标记迁移动作（reuse/rewrite/adapter）
# 编译开关解析 SConscript / Kbuild Makefile / CMakeLists；Kconfig 解析 config/depends/select；.config 判定启用
# 退出码：0 成功；2 参数或路径错误；4 未发现任何驱动单元
import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict

SRC_EXT = (".c", ".h", ".cc", ".cpp", ".S", ".hpp")
BUILD_FILES = ("SConscript", "Makefile", "Kbuild", "CMakeLists.txt", "BUILD.gn")
SKIP_DIRS = {".git", ".repo", "output", "out", "toolchain", "prebuilts", "dist", "__pycache__"}
LAYOUT_DIRS = {"inc", "include", "src", "source", "sources", "lib", "libs", "port", "porting", "common"}
STRIP = re.compile(r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\\n])*"', re.S)
RX = {
    "base": re.compile(r"\b([A-Z][A-Z0-9_]*_(?:BASE|BASE_ADDR|REG_BASE|PHY_BASE))\b"),
    "irq": re.compile(r"\b([A-Z][A-Z0-9_]*_IRQn?)\b"),
    "clk": re.compile(r"\b(CLK_[A-Z][A-Z0-9_]*)\b"),
    "reset": re.compile(r"\b(RESET_[A-Z][A-Z0-9_]*)\b"),
    "compatible": re.compile(r'compatible\s*=\s*"([^"]+)"'),
    "devname": re.compile(r'\b(?:rt_device_register|rt_hw_\w+_register|rt_\w+_bus_register|rt_\w+_device_register|device_register|platform_device_register\w*)\s*\([^;{})]*?"([^"]+)"', re.S),
    "init": re.compile(r"\b((?:INIT_\w+_EXPORT|module_init|late_initcall|device_initcall|subsys_initcall|SYS_INIT))\s*\(\s*(\w+)"),
    "cmd": re.compile(r"\bMSH_CMD_EXPORT(?:_ALIAS)?\s*\(\s*(\w+)"),
    "include": re.compile(r'^\s*#\s*include\s*[<"]([^>"]+)[>"]', re.M),
    "cond": re.compile(r"^\s*#\s*(?:if|ifdef|ifndef|elif)\b(.*)$", re.M),
    "defn": re.compile(r"^(static\s+)?(?:inline\s+)?[A-Za-z_][\w\s\*]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*\{", re.M),
    "proto": re.compile(r"^[A-Za-z_][\w\s\*]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*;", re.M),
    "callsite": re.compile(r"\b([A-Za-z_]\w*)\s*\("),
}
BUS_RX = [
    ("i2c", re.compile(r"\b(rt_i2c_\w+|hal_i2c_\w+|i2c_transfer|aic_i2c_\w+)\b")),
    ("spi", re.compile(r"\b(rt_spi_\w+|rt_qspi_\w+|hal_qspi_\w+|hal_spi_\w+|spi_sync)\b")),
    ("sdio", re.compile(r"\b(sdio_\w+|mmcsd_\w+|rt_mmcsd_\w+|hal_sdmc_\w+)\b")),
    ("uart", re.compile(r"\b(rt_serial_\w+|hal_uart_\w+|aic_uart_\w+)\b")),
    ("usb", re.compile(r"\b(usbh_\w+|usbd_\w+|rt_usb\w*)\b")),
    ("gpio", re.compile(r"\b(rt_pin_\w+|hal_gpio_\w+|drv_pin_\w+)\b")),
    ("dma", re.compile(r"\b(hal_dma_\w+|aic_dma_\w+|rt_dma_\w+)\b")),
    ("pwm", re.compile(r"\b(rt_pwm_\w+|hal_pwm_\w+)\b")),
    ("adc", re.compile(r"\b(rt_adc_\w+|hal_gpai_\w+|hal_adcim_\w+|hal_psadc_\w+)\b")),
]
COMMON_CALLS = {"if", "for", "while", "switch", "return", "sizeof", "memset", "memcpy", "strlen", "printf", "main"}


def read(p):
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def rel(p, root):
    return os.path.relpath(p, root).replace(os.sep, "/")


def discover_units(root, specs, excludes):
    units = {}
    for spec in specs:
        d, _, depth = spec.partition(":")
        depth = int(depth or 1)
        base = os.path.join(root, d)
        if not os.path.isdir(base):
            print("E: unit-root 不存在: %s" % d, file=sys.stderr)
            sys.exit(2)
        layer = d.strip("/").split("/")[-1]
        for dp, dns, _ in os.walk(base):
            lvl = rel(dp, base).count("/") + (0 if dp == base else 1)
            dns[:] = sorted(x for x in dns if not any(x == e or rel(os.path.join(dp, x), root).startswith(e) for e in excludes))
            direct = dp != base and any(f.endswith(SRC_EXT + (".a", ".so", ".lib")) for f in os.listdir(dp))
            layout_only = dp != base and dns and all(x.lower() in LAYOUT_DIRS for x in dns)
            if lvl == depth or (lvl >= 1 and (direct or layout_only)):
                r = rel(dp, root)
                units[r] = {"id": r, "name": os.path.basename(dp), "layer": layer, "path": r, "unit_root": d.strip("/")}
                dns[:] = []
    return units


def index_tree(root):
    """全树头文件名计数（判定 include 能否唯一解析）与全部 Kconfig 符号。"""
    headers, kfiles = Counter(), []
    for dp, dns, fns in os.walk(root):
        dns[:] = [x for x in dns if x not in SKIP_DIRS]
        for f in fns:
            if f.endswith((".h", ".hpp")):
                headers[f] += 1
            elif f.startswith("Kconfig"):
                kfiles.append(os.path.join(dp, f))
    return headers, kfiles


def unit_files(root, path):
    out = []
    for dp, _, fns in os.walk(os.path.join(root, path)):
        out += [os.path.join(dp, f) for f in sorted(fns)]
    return out


def owner(units_sorted, relpath):
    for u in units_sorted:
        if relpath == u or relpath.startswith(u + "/"):
            return u
    return None


def _groups(s, syms):
    """一行条件 → 组列表：组内任一为 y 即满足（or），组间全部满足（and）。"""
    if not syms:
        return []
    return [frozenset(syms)] if " or " in s else [frozenset([x]) for x in sorted(syms)]


def parse_build_gates(root, units_sorted):
    """返回 unit -> set(子句)；子句为 tuple(组)，组为 frozenset(符号)。
    SCons：缩进栈 + GetDepend / depend=[...]；Kbuild：obj-$(CONFIG_X)；CMake：if(CONFIG_X) 栈。"""
    gates = defaultdict(set)
    gd = re.compile(r"GetDepend\s*\(\s*\[?([^\)\]]*)\]?\s*\)")
    path_lit = re.compile(r"['\"]([\w\.\-/\*]+)['\"]")
    for dp, dns, fns in os.walk(root):
        dns[:] = [x for x in dns if x not in SKIP_DIRS]
        for fn in fns:
            if fn not in BUILD_FILES and not fn.endswith(".mk"):
                continue
            bdir = dp
            text = read(os.path.join(dp, fn))
            file_groups = []
            for m in re.finditer(r"depend\s*=\s*\[([^\]]*)\]", text):
                file_groups += [frozenset([x]) for x in re.findall(r"['\"](\w+)['\"]", m.group(1))]
            stack = []
            for line in text.split("\n"):
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                ind = len(line) - len(line.lstrip())
                if fn == "SConscript":
                    while stack and stack[-1][0] > ind:
                        stack.pop()
                    if stack and stack[-1][0] == ind:
                        stack.pop()
                    syms = set()
                    for m in gd.finditer(s):
                        syms |= set(re.findall(r"['\"](\w+)['\"]", m.group(1)))
                    line_groups = _groups(s, syms)
                    if s.startswith(("if ", "elif ")) and line_groups:
                        stack.append((ind, line_groups))
                        line_groups = []
                    elif s.startswith("else"):
                        stack.append((ind, []))
                    cur = [g for x in stack for g in x[1]] + line_groups + file_groups
                    lits = path_lit.findall(s) if ("Glob(" in s or "SConscript(" in s or "/" in s) else []
                elif fn == "CMakeLists.txt":
                    m = re.match(r"(?i)if\s*\((.*)\)", s)
                    if m:
                        stack.append((0, _groups(m.group(1).replace("OR", " or "), re.findall(r"CONFIG_(\w+)", m.group(1)))))
                        continue
                    if re.match(r"(?i)endif", s) and stack:
                        stack.pop()
                        continue
                    cur = [g for x in stack for g in x[1]]
                    lits = re.findall(r"[\w\.\-/\*]+\.(?:c|cpp|S)|[\w\-/]+/", s)
                else:
                    m = re.match(r"obj-\$\((?:CONFIG_)?(\w+)\)\s*\+?=\s*(.*)", s)
                    if not m:
                        continue
                    cur = [frozenset([m.group(1)])]
                    lits = m.group(2).split()
                for lit in lits:
                    lit = lit.split("*")[0].rstrip("/")
                    if not lit or lit.startswith("-"):
                        continue
                    cand = os.path.normpath(os.path.join(bdir, lit))
                    r = rel(cand, root)
                    u = owner(units_sorted, r) or owner(units_sorted, os.path.dirname(r) or ".")
                    if u and cur:
                        gates[u].add(tuple(sorted(set(cur), key=sorted)))
            own = owner(units_sorted, rel(bdir, root))
            if own and file_groups:
                gates[own].add(tuple(sorted(set(file_groups), key=sorted)))
    return gates


def clause_ok(clause, cfg):
    return all(any(cfg.get(x) == "y" for x in g) for g in clause)


def parse_kconfig(files):
    syms = {}
    cur = None
    in_help = False
    for p in files:
        for line in read(p).split("\n"):
            s = line.strip()
            m = re.match(r"(?:menu)?config\s+(\w+)", s)
            if m:
                cur = syms.setdefault(m.group(1), {"prompt": "", "depends": [], "selects": [], "help": ""})
                in_help = False
                continue
            if cur is None:
                continue
            if s in ("help", "---help---"):
                in_help = True
                continue
            if in_help:
                if s and not cur["help"]:
                    cur["help"] = s[:120]
                if re.match(r"(config|menuconfig|menu|endmenu|choice|endchoice|if|endif|source)\b", s):
                    in_help = False
                else:
                    continue
            m = re.match(r'(?:bool|tristate|string|int|hex|prompt)\s+"([^"]*)"', s)
            if m and not cur["prompt"]:
                cur["prompt"] = m.group(1)
            m = re.match(r"depends\s+on\s+(.*)", s)
            if m:
                cur["depends"] += re.findall(r"\b[A-Z][A-Z0-9_]+\b", m.group(1))
            m = re.match(r"select\s+(\w+)", s)
            if m:
                cur["selects"].append(m.group(1))
    return syms


def parse_dotconfig(path):
    vals = {}
    if not path:
        return vals
    for line in read(path).split("\n"):
        m = re.match(r"(?:CONFIG_)?(\w+)=(.*)", line.strip())
        if m:
            vals[m.group(1)] = m.group(2).strip('"')
    return vals


def main():
    ap = argparse.ArgumentParser(description="SC-03: 驱动范围摸底（清单/绑定硬件/依赖）")
    ap.add_argument("--root", required=True, help="源码树根目录")
    ap.add_argument("--unit-root", action="append", required=True, help="驱动单元根 DIR[:DEPTH]（相对 root），可多次")
    ap.add_argument("--exclude", action="append", default=[], help="排除的相对路径前缀")
    ap.add_argument("--config", help=".config（启用判定与板级取值）")
    ap.add_argument("--osapi-json", help="SC-01 osapi-scan/v1 输出，统计每单元源 OS API 使用")
    ap.add_argument("--source-os", help="源 OS profile 名（默认取 --osapi-json 的第一个 profile）")
    ap.add_argument("--chip-regex", default=r"(CHIP|SOC|ARCH|_V\d+X?$|VERSION)", help="条件编译中视为芯片/IP 版本绑定的符号正则")
    ap.add_argument("--min-edge", type=int, default=1, help="调用依赖边的最小调用次数")
    ap.add_argument("-o", "--output", required=True, help="输出 driver-survey/v1 JSON")
    ap.add_argument("--md", help="同时输出 Markdown 报告（含 mermaid 依赖图）")
    a = ap.parse_args()
    root = os.path.abspath(a.root)
    if not os.path.isdir(root):
        print("E: --root 不存在", file=sys.stderr)
        return 2
    units = discover_units(root, a.unit_root, a.exclude)
    if not units:
        print("E: 未发现驱动单元", file=sys.stderr)
        return 4
    usorted = sorted(units, key=len, reverse=True)
    gates = parse_build_gates(root, usorted)
    dotcfg = parse_dotconfig(a.config)
    chip_rx = re.compile(a.chip_regex)

    header_owner, defs = defaultdict(set), defaultdict(set)
    codes, protos, has_lib = {}, {}, {}
    header_paths = defaultdict(list)
    all_headers, kconfig_all = index_tree(root)
    for uid, u in units.items():
        files = unit_files(root, u["path"])
        srcs = [f for f in files if f.endswith(SRC_EXT)]
        kfiles = [f for f in files if os.path.basename(f).startswith("Kconfig")]
        text = "\n".join(read(f) for f in srcs)
        code = STRIP.sub(" ", text)
        codes[uid] = code
        for f in srcs:
            if f.endswith((".h", ".hpp")):
                header_owner[os.path.basename(f)].add(uid)
                header_paths[uid].append(rel(f, root))
        for f in srcs:
            if f.endswith((".c", ".cc", ".cpp")):
                for m in RX["defn"].finditer(STRIP.sub(" ", read(f))):
                    name = m.group(2)
                    if not m.group(1) and not name.startswith("__") and not name.isupper():
                        defs[name].add(uid)
        hdr_code = STRIP.sub(" ", "\n".join(read(f) for f in srcs if f.endswith((".h", ".hpp"))))
        protos[uid] = set(RX["proto"].findall(hdr_code))
        has_lib[uid] = any(f.endswith((".a", ".so", ".lib")) for f in files)
        ks = parse_kconfig(kfiles)
        # 类目录 Kconfig（unit_root 与单元之间的上级目录，如 peripheral/touch/Kconfig）提供板级取值与提示
        class_k = [f for f in kconfig_all
                   if os.path.dirname(rel(f, root)) not in ("", u["unit_root"])
                   and u["path"].startswith(os.path.dirname(rel(f, root)) + "/")
                   and os.path.dirname(rel(f, root)).startswith(u["unit_root"])]
        kc = parse_kconfig(class_k)
        clauses = sorted(gates.get(uid, set()), key=lambda c: [sorted(g) for g in c])
        gating = sorted(set(x for c in clauses for g in c for x in g))
        conds = Counter(t for m in RX["cond"].finditer(code) for t in re.findall(r"\b[A-Z][A-Z0-9_]+\b", m.group(1)))
        board_vals = {k: dotcfg[k] for k in ks if k in dotcfg and dotcfg[k] not in ("y", "n")}
        class_vals = {k: dotcfg[k] for k in kc if k in dotcfg and dotcfg[k] not in ("y", "n")}
        prompts = set(v["prompt"] for v in ks.values() if v["prompt"])
        prompts |= set(kc[g]["prompt"] for g in gating if g in kc and kc[g]["prompt"])
        u.update({
            "files": len(srcs), "loc": text.count("\n"),
            "libs": [rel(f, root) for f in files if f.endswith((".a", ".so", ".lib"))][:20],
            "configs": {"gating": gating, "gating_clauses": [[sorted(g) for g in c] for c in clauses][:12],
                        "defined": sorted(ks),
                        "depends": sorted(set(d for v in ks.values() for d in v["depends"]) - set(ks)),
                        "selects": sorted(set(s for v in ks.values() for s in v["selects"]))},
            "enabled": (any(clause_ok(c, dotcfg) for c in clauses) if clauses else None) if dotcfg else None,
            "hw": {
                "reg_bases": sorted(set(RX["base"].findall(code)))[:12],
                "irqs": sorted(set(RX["irq"].findall(code)))[:12],
                "clocks": sorted(set(RX["clk"].findall(code)))[:12],
                "resets": sorted(set(RX["reset"].findall(code)))[:12],
                "compatibles": sorted(set(RX["compatible"].findall(text)))[:12],
                "device_names": sorted(set(RX["devname"].findall(text)))[:12],
                "kconfig_prompts": sorted(prompts)[:12],
                "board_values": dict(sorted(board_vals.items())[:20]),
                "class_values": dict(sorted(class_vals.items())[:20]),
                "chip_variants": sorted(t for t in conds if chip_rx.search(t))[:12],
                "buses": sorted(b for b, rx in BUS_RX if rx.search(code)),
            },
            "init_funcs": sorted(set("%s(%s)" % m for m in RX["init"].findall(code)))[:12],
            "shell_cmds": sorted(set(RX["cmd"].findall(code)))[:12],
            "_includes": set(RX["include"].findall(text)),
        })

    edges = defaultdict(lambda: {"include": 0, "call": 0, "kconfig": 0, "symbols": set()})
    sym2unit = {}
    for uid, u in units.items():
        for s in u["configs"]["defined"] + u["configs"]["gating"]:
            sym2unit.setdefault(s, uid)
    for uid, u in units.items():
        for inc in u.pop("_includes"):
            base = os.path.basename(inc)
            owners = header_owner.get(base, set())
            if "/" in inc:
                owners = set(o for o in owners if any(p.endswith("/" + inc) for p in header_paths[o]))
            elif all_headers[base] != 1:
                continue  # 同名头文件在树内不唯一（如 types.h/list.h），无法确定解析到哪里
            if len(owners) == 1:
                v = next(iter(owners))
                if v != uid:
                    edges[(uid, v)]["include"] += 1
        calls = Counter(m.group(1) for m in RX["callsite"].finditer(codes[uid]))
        for fn, n in calls.items():
            owners = defs.get(fn)
            if fn in COMMON_CALLS or not owners or len(owners) != 1 or uid in owners:
                continue
            if has_lib[uid] and fn in protos[uid]:
                continue  # 调用方自带预编译库且自行声明该函数：实现在其库内，不连边
            v = next(iter(owners))
            edges[(uid, v)]["call"] += n
            if len(edges[(uid, v)]["symbols"]) < 8:
                edges[(uid, v)]["symbols"].add(fn)
        for s in u["configs"]["depends"] + u["configs"]["selects"]:
            v = sym2unit.get(s)
            if v and v != uid:
                edges[(uid, v)]["kconfig"] += 1
    edge_list = []
    for (src, dst), e in sorted(edges.items()):
        if e["include"] or e["kconfig"] or e["call"] >= a.min_edge:
            edge_list.append({"from": src, "to": dst, "include": e["include"], "call": e["call"],
                              "kconfig": e["kconfig"], "symbols": sorted(e["symbols"])})

    if a.osapi_json:
        scan = json.load(open(a.osapi_json, encoding="utf-8"))
        src_os = a.source_os or (scan.get("profiles") or [""])[0]
        per, lib_refs = defaultdict(Counter), defaultdict(set)
        # 只有源 OS 实现里出现过的符号才算依赖源 OS；同前缀的库自有符号（如 Realtek rt_md5_*）不算
        has_impl = any("in_os_impl" in h for h in scan.get("hits", []))
        os_known = set(h["api"] for h in scan.get("hits", []) if h.get("in_os_impl") and not h.get("binary"))
        for h in scan.get("hits", []):
            if h["os"] != src_os or h.get("in_os_impl"):
                continue
            o = owner(usorted, h["file"])
            if not o:
                continue
            if h.get("binary"):
                if h["kind"] == "bin-undef" and (not has_impl or h["api"] in os_known):
                    lib_refs[o].add(h["api"])
            elif h["kind"] not in ("def", "decl", "macro"):
                per[o][h["category"]] += 1
        for uid, u in units.items():
            c = per.get(uid, Counter())
            u["osapi"] = {"total": sum(c.values()), "by_category": dict(c.most_common()),
                          "lib_undef": sorted(lib_refs.get(uid, set()))[:40]}
            # 迁移动作（KB-01 principle）：reuse 与 OS 无关直接复用；rewrite 改源码去掉源 OS 定义；
            # adapter 预编译库依赖源 OS 符号，只能进适配层最小保留集
            acts = []
            if c:
                acts.append("rewrite")
            if lib_refs.get(uid):
                acts.append("adapter")
            u["migration"] = "+".join(acts) or "reuse"

    groups = defaultdict(list)
    for uid, u in units.items():
        groups[u["name"]].append(uid)
    for u in units.values():
        u["deps_out"] = sorted(set(e["to"] for e in edge_list if e["from"] == u["id"]))
        u["deps_in"] = sorted(set(e["from"] for e in edge_list if e["to"] == u["id"]))
    out = {
        "schema": "driver-survey/v1", "tool": "driver_survey.py (SC-03)", "root": root,
        "args": {"unit_root": a.unit_root, "config": a.config, "osapi_json": a.osapi_json},
        "summary": {"units": len(units), "groups": len(groups),
                    "enabled": sum(1 for u in units.values() if u["enabled"]),
                    "edges": len(edge_list),
                    "migration_enabled": dict(Counter(u.get("migration", "unknown") for u in units.values() if u["enabled"])),
                    "layers": dict(Counter(u["layer"] for u in units.values()))},
        "groups": {k: sorted(v) for k, v in sorted(groups.items())},
        "units": [units[k] for k in sorted(units)],
        "edges": edge_list,
    }
    with open(a.output, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")
    if a.md:
        write_md(a.md, out)
    s = out["summary"]
    print("driver_survey: units=%d groups=%d enabled=%d edges=%d layers=%s" % (
        s["units"], s["groups"], s["enabled"], s["edges"], s["layers"]), file=sys.stderr)
    return 0


def write_md(path, out):
    L = ["# 驱动范围摸底", "",
         "迁移动作：reuse = 与 OS 无关，直接复用；rewrite = 改源码，去掉源 OS 的接口与定义，改调 OSAL/LiteOS；"
         "adapter = 驱动以预编译库交付且库依赖源 OS 符号，这些符号进适配层；rewrite+adapter = 两者都有。", "",
         "| 项 | 值 |", "|---|---|"]
    for k, v in out["summary"].items():
        L.append("| %s | %s |" % (k, v))
    L += ["", "## 驱动清单", "",
          "| 单元 | 层 | 启用 | 迁移动作 | 文件/行 | 开关 | 绑定硬件 | 总线 | OS API | 库依赖符号 | 依赖 |",
          "|---|---|---|---|---|---|---|---|---|---|---|"]
    for u in out["units"]:
        hw = u["hw"]
        bind = ", ".join((hw["reg_bases"] + hw["irqs"] + hw["compatibles"] + hw["kconfig_prompts"])[:4]) or "-"
        bv = ", ".join("%s=%s" % kv for kv in list(hw["board_values"].items())[:2])
        L.append("| %s | %s | %s | %s | %d/%d | %s | %s | %s | %s | %s | %s |" % (
            u["id"], u["layer"], {True: "Y", False: "N", None: "?"}[u["enabled"]], u.get("migration", "-"), u["files"], u["loc"],
            ", ".join(u["configs"]["gating"][:3]) or "-", bind + ("; " + bv if bv else ""),
            ",".join(hw["buses"]) or "-", u.get("osapi", {}).get("total", "-"),
            len(u.get("osapi", {}).get("lib_undef", [])), len(u["deps_out"])))
    L += ["", "## 依赖图（include/调用/Kconfig，前 80 条按权重）", "", "```mermaid", "graph LR"]
    ranked = sorted(out["edges"], key=lambda e: -(e["call"] + 5 * e["include"] + 5 * e["kconfig"]))[:80]
    nid = {}
    for e in ranked:
        for n in (e["from"], e["to"]):
            nid.setdefault(n, "n%d" % len(nid))
    for n, i in nid.items():
        L.append('  %s["%s"]' % (i, n))
    for e in ranked:
        L.append("  %s -->|%s| %s" % (nid[e["from"]], "i%d c%d k%d" % (e["include"], e["call"], e["kconfig"]), nid[e["to"]]))
    L += ["```"]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L) + "\n")


if __name__ == "__main__":
    sys.exit(main())
