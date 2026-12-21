#!/usr/bin/env python3
# SC-02 osapi_map.py: OS API 映射表（KB-01 os-api-mapping/v1）校验与应用
#   check：校验映射表结构、规则引用、核心类别条目数、action/osal 字段；
#          可选核对 LOS_*/LOSCFG_* 在目标 OS 头文件、osal 字段标识符在 OSAL 头文件中真实存在
#   apply：将 osapi-scan/v1（SC-01）结果按 KB-01 principle 归类：按调用点所在层（layer_rules）选目标接口
#          （应用/中间件 POSIX→CMSIS；驱动 OS 原语 CMSIS→POSIX；驱动硬件能力 OSAL；HAL 保持；内核移植层 LOS_*），
#          标准接口没有的按族规则 tier（T1~T5）兜底；预编译库依赖的源 OS 符号汇总为适配层最小保留集，
#          另出已有 LOS_* 调用的语义复核清单（M24）、ABI 风险、符号冲突、同前缀非 OS 符号清单
# 退出码：0 成功；2 参数或文件错误；4 映射表结构非法；5 头文件中缺失标识符；6 核心类别条目数不足
import argparse
import json
import os
import re
import sys

KINDS = {"direct", "adapt", "semantic", "none"}
ACTIONS = {"liteos", "osal", "osal-gap"}
LAYERS = {"app", "driver", "hal", "arch"}
TIERS = {"T1", "T2", "T3", "T4", "T5", "L5"}
HW_CATS = {"interrupt", "critical"}
CORE = ("task", "semaphore", "mutex", "queue")
TARGET_IDENT = r"\b(?:LOS_[A-Za-z0-9_]+|LOSCFG_[A-Za-z0-9_]+|OS_SYS_MEM_ADDR)\b"
CMSIS_IDENT = r"\bos[A-Z][A-Za-z0-9]+\b"
POSIX_IDENT = r"\b(?:pthread_[a-z_]+|sem_[a-z]+|mq_[a-z]+|timer_[a-z]+|clock_[a-z]+|sched_[a-z_]+|nanosleep|usleep)\b"
NON_USE = ("def", "decl", "macro", "bin-def")
# 已有 LOS_* 调用的语义复核：接口名 → 适用的 KB-01 规则（M24）
LOS_REVIEW = [
    (r"^LOS_TaskCreate", ["M18", "M4", "M5"]), (r"^LOS_TaskPriSet$|^LOS_CurTaskPriSet$", ["M4"]),
    (r"^LOS_Queue(Read|Write|WriteHead)(Isr)?$", ["M9"]), (r"^LOS_(SemPend|MuxPend|EventRead)$", ["M16"]),
    (r"^LOS_(SemDelete|MuxDelete|QueueDelete|EventDestroy)$", ["M14"]), (r"^LOS_Event(Write|Read|Clear)$", ["M12"]),
    (r"^LOS_Swtmr", ["M13", "M31"]), (r"^LOS_Mem", ["M17"]),
]


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        print("E: 读取失败 %s: %s" % (path, e), file=sys.stderr)
        sys.exit(2)


def check_kb(kb, path):
    errs = []
    for k in ("schema", "id", "source_os", "target_os", "principle", "rules", "entries", "families"):
        if k not in kb:
            errs.append("缺少键 %s" % k)
    if errs:
        return errs, {}
    if kb["schema"] != "os-api-mapping/v1":
        errs.append("schema 应为 os-api-mapping/v1")
    ids, srcs, cats = set(), set(), {}
    for i, e in enumerate(kb["entries"]):
        tag = "%s#%d(%s)" % (os.path.basename(path), i, e.get("src", "?"))
        for k in ("id", "src", "cat", "cmsis", "posix", "action", "dst", "osal", "kind", "rules", "note"):
            if k not in e:
                errs.append("%s 缺少字段 %s" % (tag, k))
        if e.get("id") in ids:
            errs.append("%s id 重复" % tag)
        if e.get("src") in srcs:
            errs.append("%s src 重复" % tag)
        ids.add(e.get("id"))
        srcs.add(e.get("src"))
        if e.get("kind") not in KINDS:
            errs.append("%s kind 非法 %s" % (tag, e.get("kind")))
        if e.get("action") not in ACTIONS:
            errs.append("%s action 非法 %s" % (tag, e.get("action")))
        if e.get("action") == "osal" and not e.get("osal"):
            errs.append("%s action=osal 缺 osal 字段" % tag)
        if e.get("action") in ("liteos", "osal-gap") and not e.get("dst") and e.get("kind") != "none":
            errs.append("%s action=%s 缺 dst" % (tag, e.get("action")))
        for r in e.get("rules", []):
            if r not in kb["rules"]:
                errs.append("%s 引用了不存在的规则 %s" % (tag, r))
        cats[e.get("cat")] = cats.get(e.get("cat"), 0) + 1
    tr = kb.get("treatments", {})
    for f in kb.get("families", []):
        try:
            re.compile(f["pattern"])
        except (KeyError, re.error) as ex:
            errs.append("families 正则非法 %s: %s" % (f.get("pattern"), ex))
        if f.get("treatment") not in tr:
            errs.append("families treatment 未在 treatments 中定义: %s" % f.get("treatment"))
        if f.get("tier") not in TIERS:
            errs.append("families tier 非法（应为 T1~T5 或 L5）: %s %s" % (f.get("pattern", "")[:30], f.get("tier")))
    for r in kb.get("layer_rules", []):
        try:
            re.compile(r["pattern"])
        except (KeyError, re.error) as ex:
            errs.append("layer_rules 正则非法 %s: %s" % (r.get("pattern"), ex))
        if r.get("layer") not in LAYERS:
            errs.append("layer_rules 层名非法: %s" % r.get("layer"))
    return errs, cats


def header_idents(dirs, rx, exts=(".h", ".hpp", ".inc", ".c")):
    found = set()
    for d in dirs:
        for dp, _, fns in os.walk(d):
            for fn in fns:
                if fn.endswith(exts):
                    try:
                        with open(os.path.join(dp, fn), encoding="utf-8", errors="replace") as f:
                            found.update(rx.findall(f.read()))
                    except OSError:
                        pass
    return found


def kb_target_idents(kb):
    """映射表引用的 LOS_*/LOSCFG_*；紧跟 * 的前缀写法（如 LOS_Sem*）视为通配，不核对。"""
    rx = re.compile(TARGET_IDENT)
    out = {}
    texts = [(e["id"], " ".join([e.get("dst", ""), e.get("note", "")])) for e in kb["entries"]]
    texts += list(kb["rules"].items())
    texts += [("families", " ".join(f.get("target", "") for f in kb.get("families", [])))]
    for owner, text in texts:
        for m in rx.finditer(text):
            if text[m.end():m.end() + 1] == "*":
                continue
            out.setdefault(m.group(0), set()).add(owner)
    return out


def kb_osal_idents(kb):
    out = {}
    for e in kb["entries"]:
        for t in re.findall(r"\b[A-Za-z_]\w*\b", e.get("osal", "")):
            out.setdefault(t, set()).add(e["id"])
    return out


def kb_std_idents(kb, field, rx):
    out = {}
    for e in kb["entries"]:
        for t in re.findall(rx, e.get(field, "")):
            out.setdefault(t, set()).add(e["id"])
    return out


def cmd_check(a):
    rc = 0
    tgt = header_idents(a.target_headers, re.compile(TARGET_IDENT)) if a.target_headers else None
    osal = header_idents(a.osal_headers, re.compile(r"\b[A-Za-z_]\w*\b")) if a.osal_headers else None
    cmsis = header_idents(a.cmsis_headers, re.compile(CMSIS_IDENT)) if a.cmsis_headers else None
    posix = header_idents(a.posix_headers, re.compile(POSIX_IDENT)) if a.posix_headers else None
    # CMSIS 头文件是标准接口全集，目标 OS 未必都实现：函数还要在实现源码里有定义
    cmsis_funcs = header_idents(a.cmsis_headers, re.compile(r"\b(os[A-Z][A-Za-z0-9]+)\s*\(")) if a.cmsis_headers else set()
    cmsis_impl = header_idents(a.cmsis_impl, re.compile(r"(?m)^[A-Za-z_][\w \*]*\b(os[A-Z][A-Za-z0-9]+)\s*\(")) \
        if a.cmsis_impl else None
    for p in a.kb:
        kb = load(p)
        errs, cats = check_kb(kb, p)
        core = {c: cats.get(c, 0) for c in CORE}
        acts = {}
        for e in kb.get("entries", []):
            acts[e.get("action")] = acts.get(e.get("action"), 0) + 1
        print("%s: %s → %s, entries=%d, core=%s, 核心合计=%d, actions=%s" % (
            p, kb.get("source_os"), kb.get("target_os"), len(kb.get("entries", [])), core, sum(core.values()), acts))
        for e in errs:
            print("  E: %s" % e)
        if errs:
            rc = rc or 4
            continue
        if sum(core.values()) < a.min_core:
            print("  E: 核心类别（%s）条目合计 %d < %d" % ("/".join(CORE), sum(core.values()), a.min_core))
            rc = rc or 6
        for name, have, idents in (("目标 OS", tgt, kb_target_idents(kb)), ("OSAL", osal, kb_osal_idents(kb)),
                                   ("CMSIS", cmsis, kb_std_idents(kb, "cmsis", CMSIS_IDENT)),
                                   ("POSIX", posix, kb_std_idents(kb, "posix", POSIX_IDENT))):
            if have is None:
                continue
            miss = {t: sorted(w) for t, w in idents.items() if t not in have}
            for t, w in sorted(miss.items()):
                print("  E: %s 头文件中不存在 %s（引用处 %s）" % (name, t, ",".join(w)))
            print("  %s 标识符核对：%d 个，缺失 %d 个" % (name, len(idents), len(miss)))
            if miss:
                rc = rc or 5
        if cmsis_impl is not None:
            used = kb_std_idents(kb, "cmsis", CMSIS_IDENT)
            noimpl = {t: sorted(w) for t, w in used.items() if t in cmsis_funcs and t not in cmsis_impl}
            for t, w in sorted(noimpl.items()):
                print("  E: CMSIS 函数 %s 目标 OS 未实现（引用处 %s）" % (t, ",".join(w)))
            print("  CMSIS 实现核对：%d 个函数，未实现 %d 个" % (len([t for t in used if t in cmsis_funcs]), len(noimpl)))
            if noimpl:
                rc = rc or 5
    return rc


def kconfig_symbols(scan):
    """源 OS 实现目录（扫描参数 os_impl）下 Kconfig 定义的配置符号：RT_USING_* 等属源 OS 配置项，不是产品自有。"""
    out = set()
    root = scan.get("root", "")
    rx = re.compile(r"^\s*(?:menu)?config\s+(\w+)", re.M)
    for d in scan.get("args", {}).get("os_impl", []):
        for dp, _, fns in os.walk(os.path.join(root, d)):
            for fn in fns:
                if fn.startswith("Kconfig"):
                    try:
                        with open(os.path.join(dp, fn), encoding="utf-8", errors="replace") as f:
                            out.update(rx.findall(f.read()))
                    except OSError:
                        pass
    return out


def cmd_apply(a):
    scan = load(a.scan)
    if scan.get("schema") != "osapi-scan/v1":
        print("E: --scan 不是 osapi-scan/v1", file=sys.stderr)
        return 2
    kb = load(a.kb[0])
    errs, _ = check_kb(kb, a.kb[0])
    if errs:
        print("E: 映射表非法，先运行 check：%s" % errs[0], file=sys.stderr)
        return 4
    src_os = kb["source_os"]
    entries = {e["src"]: e for e in kb["entries"]}
    unavailable = set(x.strip() for s in a.unavailable for x in s.split(",") if x.strip())
    fams = [(re.compile(f["pattern"]), f) for f in kb["families"]]
    hits = scan.get("hits", [])
    bininfo = scan.get("binaries", {}).get("files", {})
    have_map = any(v.get("linked") for v in bininfo.values())

    # 源 OS 实现/适配层（扫描 --os-impl）里出现过的符号与其 Kconfig 符号 = 源 OS 真实定义
    has_impl = any("in_os_impl" in h for h in hits)
    os_known = set(h["api"] for h in hits if h.get("in_os_impl") and not h.get("binary")) | kconfig_symbols(scan)
    os_defined = set(h["api"] for h in hits if h.get("in_os_impl") and not h.get("binary")
                     and h["kind"] in ("def", "macro", "decl"))

    src_uses, bin_users, mods, by_layer = {}, {}, {}, {}
    scope = {"in_build": 0, "not_built": 0, "header_or_unknown": 0}
    known_prefix = set()
    layer_rx = [(re.compile(r["pattern"]), r["layer"]) for r in kb.get("layer_rules", [])]

    def layer_of(path):
        for rx, lay in layer_rx:
            if rx.search(path):
                return lay
        return "app"

    for h in hits:
        if h["os"] != src_os or h.get("in_os_impl") or h["kind"] in NON_USE:
            continue
        if h.get("binary"):
            bin_users.setdefault(h["api"], set()).add(h["file"])
        else:
            src_uses[h["api"]] = src_uses.get(h["api"], 0) + 1
            known_prefix.add(id(h))
            mods.setdefault(h["api"], {}).setdefault(h.get("module", "."), 0)
            mods[h["api"]][h.get("module", ".")] += 1
            lay = layer_of(h["file"])
            by_layer.setdefault(h["api"], {}).setdefault(lay, 0)
            by_layer[h["api"]][lay] += 1

    def pick(e, lay):
        """按调用方所在层选目标接口（KB-01 principle L1~L7），返回 (动作, 目标)。"""
        if lay == "hal":
            return "keep-hal", "HAL 保持（零修改红线）"
        if lay == "arch":
            return "liteos", e["dst"]
        order = ("cmsis", "posix") if lay == "driver" else ("posix", "cmsis")
        hw = e["cat"] in HW_CATS and not e["cmsis"]
        if lay == "driver" and hw and e["osal"]:
            return "osal", e["osal"]
        if not hw:
            for k in order:
                # 目标配置下声明了但实际不可用的标准函数（如 0924+newlib 的 pthread_create，KB-01 M26）跳到下一个标准
                if e.get(k) and not (set(re.findall(r"\b[A-Za-z_]\w*\b", e[k])) & unavailable):
                    return k, e[k]
        if lay == "app" and (hw or e["action"] == "liteos"):
            return "platform", "产品平台层（T4），后端 " + (e["dst"] or e["osal"])
        return e["action"], (e["osal"] if e["action"] == "osal" else e["dst"])

    def pick_family(f, lay):
        if lay == "hal":
            return "keep-hal", "HAL 保持（零修改红线）"
        return f["treatment"], f.get("target", "")

    apis, cov, plan, by_mod = [], {}, {}, {}
    for name, info in scan["apis"].items():
        if info["os"] != src_os:
            continue
        su, bu = src_uses.get(name, 0), sorted(bin_users.get(name, []))
        if not su and not bu:
            continue
        rec = {"api": name, "category": info["category"], "source_uses": su, "binary_users": bu[:30],
               "modules": dict(sorted(mods.get(name, {}).items(), key=lambda kv: -kv[1])[:15])}
        e = entries.get(name)
        fam = None
        if e:
            rec.update({"status": "mapped", "action": e["action"], "dst": e["dst"], "osal": e["osal"],
                        "cmsis": e["cmsis"], "posix": e["posix"],
                        "kind": e["kind"], "rules": e["rules"], "kb_id": e["id"]})
        elif has_impl and name not in os_known:
            rec.update({"status": "product", "action": "none"})
        else:
            fam = next((f for rx, f in fams if rx.search(name)), None)
            if fam:
                rec.update({"status": "family", "action": fam["treatment"], "target": fam.get("target", ""),
                            "tier": fam.get("tier", "")})
            else:
                rec.update({"status": "unmapped", "action": "unmapped"})
        layers = {}
        if rec["status"] in ("mapped", "family"):
            for lay, n in by_layer.get(name, {}).items():
                act, tgt = pick(e, lay) if e else pick_family(fam, lay)
                layers[lay] = {"uses": n, "action": act, "target": tgt}
        elif rec["status"] == "unmapped":
            layers = {lay: {"uses": n, "action": "unmapped", "target": ""} for lay, n in by_layer.get(name, {}).items()}
        rec["layers"] = layers
        apis.append(rec)
        c = cov.setdefault(info["category"], {"apis": 0, "uses": 0, "mapped_uses": 0, "family_uses": 0,
                                              "unmapped_uses": 0, "product_uses": 0})
        c["apis"] += 1
        c["uses"] += su
        c[rec["status"] + "_uses"] += su
        if su and rec["status"] != "product":
            for lay, v in layers.items():
                pl = plan.setdefault("%s/%s" % (lay, v["action"]), {"apis": 0, "source_uses": 0})
                pl["apis"] += 1
                pl["source_uses"] += v["uses"]
            for m, n in rec["modules"].items():
                key = (max(layers.items(), key=lambda kv: kv[1]["uses"])[1]["action"]) if layers else rec["action"]
                by_mod.setdefault(m, {}).setdefault(key, 0)
                by_mod[m][key] += n
    apis.sort(key=lambda r: (-r["source_uses"], -len(r["binary_users"]), r["api"]))
    product = set(r["api"] for r in apis if r["status"] == "product")
    for h in hits:
        if id(h) in known_prefix and h["api"] not in product:
            k = {True: "in_build", False: "not_built"}.get(h.get("in_build"), "header_or_unknown")
            scope[k] += 1
    has_build = any("in_build" in h for h in hits)

    # 适配层最小保留集：预编译库（无源码）未定义的源 OS 真实符号；给了 link map 时只算实际链接的库
    keep, keep_unlinked = {}, {}
    for r in apis:
        if not r["binary_users"] or r["status"] == "product":
            continue
        for b in r["binary_users"]:
            linked = bininfo.get(b, {}).get("linked", False)
            (keep if (linked or not have_map) else keep_unlinked).setdefault(r["api"], []).append(b)
    retained = len(keep)
    real_used = sum(1 for r in apis if r["status"] != "product")

    core_cats = CORE + ("critical",)
    core_uses = sum(cov.get(c, {}).get("uses", 0) - cov.get(c, {}).get("product_uses", 0) for c in core_cats)
    core_mapped = sum(cov.get(c, {}).get("mapped_uses", 0) for c in core_cats)
    core_handled = core_mapped + sum(cov.get(c, {}).get("family_uses", 0) for c in core_cats)

    abi_risk, conflicts, same_prefix = {}, {}, {}
    for h in hits:
        if not h.get("binary") or h.get("in_os_impl"):
            continue
        if h["os"] == a.target_profile and h["kind"] == "bin-undef":
            abi_risk.setdefault(h["file"], set()).add(h["api"])
        if h["os"] == src_os and h["kind"] == "bin-def":
            real = (h["api"] in os_defined) if has_impl else True
            (conflicts if real else same_prefix).setdefault(h["file"], set()).add(h["api"])
    # 预编译库依赖的其他 OS 接口（如 kit 库、libstdc++/libgcc 依赖 pthread_*）：同样无法改源码，需目标侧提供
    other_os = {}
    for h in hits:
        if h.get("binary") and h["kind"] == "bin-undef" and h["os"] not in (src_os, a.target_profile) \
                and (h.get("linked") or not have_map):
            other_os.setdefault(h["os"], {}).setdefault(h["file"], set()).add(h["api"])
    includes = sum(1 for h in hits if h["os"] == src_os and h["kind"] == "include" and not h.get("in_os_impl"))

    # 已有 LOS_* 调用（源码，非目标 OS 实现目录）：不改接口，逐条按规则复核（M24）
    los_review, kal_los = {}, 0
    review_rx = [(re.compile(p), r) for p, r in LOS_REVIEW]
    for h in hits:
        if h["os"] != a.target_profile or h.get("binary") or h.get("in_os_impl") or h["kind"] in NON_USE \
                or h["kind"] == "include":
            continue
        if "/kal/" in "/" + h["file"]:
            kal_los += 1        # kal 中模拟 LiteOS 的部分随 kal 删除，不复核
            continue
        rules = next((r for rx, r in review_rx if rx.search(h["api"])), None)
        if rules is None:
            continue
        v = los_review.setdefault(h["api"], {"uses": 0, "rules": rules, "files": set(), "in_build": 0})
        v["uses"] += 1
        v["files"].add(h["file"])
        v["in_build"] += 1 if h.get("in_build") else 0
    los_review = {k: dict(v, files=sorted(v["files"])[:20]) for k, v in sorted(los_review.items(), key=lambda kv: -kv[1]["uses"])}
    layer_sum = {}
    for r in apis:
        for lay, v in r.get("layers", {}).items():
            layer_sum[lay] = layer_sum.get(lay, 0) + v["uses"]

    out = {
        "schema": "osapi-map/v1", "tool": "osapi_map.py (SC-02)", "scan": os.path.abspath(a.scan),
        "kb": os.path.abspath(a.kb[0]), "kb_id": kb["id"], "source_os": src_os, "target_os": kb["target_os"],
        "principle": kb["principle"],
        "summary": {
            "symbols": len(apis), "real_os_symbols": real_used,
            "mapped": sum(1 for r in apis if r["status"] == "mapped"),
            "family": sum(1 for r in apis if r["status"] == "family"),
            "unmapped": sum(1 for r in apis if r["status"] == "unmapped"),
            "product": sum(1 for r in apis if r["status"] == "product"),
            "source_rewrite_uses": sum(v["source_uses"] for v in plan.values()),
            "rewrite_scope": scope if has_build else None,
            "source_include_lines": includes,
            "adapter_keep_symbols": retained,
            "adapter_keep_ratio": round(retained / real_used, 4) if real_used else None,
            "link_map_used": have_map, "os_impl_known": has_impl,
            "core_use_coverage": round(core_handled / core_uses, 4) if core_uses else None,
            "core_use_mapped": round(core_mapped / core_uses, 4) if core_uses else None,
            "uses_by_layer": layer_sum,
            "los_review_calls": sum(v["uses"] for v in los_review.values()),
            "kal_los_calls_dropped": kal_los,
            "unavailable_std": sorted(unavailable),
        },
        "plan": dict(sorted(plan.items(), key=lambda kv: -kv[1]["source_uses"])),
        "los_review": los_review,
        "modules": dict(sorted(by_mod.items(), key=lambda kv: -sum(kv[1].values()))),
        "adapter_keep": dict(sorted(keep.items())),
        "adapter_keep_unlinked": dict(sorted(keep_unlinked.items())),
        "other_os_binaries": {o: {k: sorted(v) for k, v in sorted(m.items())} for o, m in sorted(other_os.items())},
        "coverage": dict(sorted(cov.items(), key=lambda kv: -kv[1]["uses"])),
        "unmapped_core": [r for r in apis if r["status"] == "unmapped" and r["category"] in core_cats and r["source_uses"]],
        "abi_risk_binaries": {k: sorted(v) for k, v in sorted(abi_risk.items())},
        "symbol_conflict_binaries": {k: sorted(v) for k, v in sorted(conflicts.items())},
        "same_prefix_binaries": {k: sorted(v) for k, v in sorted(same_prefix.items())},
        "apis": apis,
    }
    with open(a.output, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")
    if a.md:
        write_md(a.md, out, kb)
    s = out["summary"]
    print("osapi_map: symbols=%d real=%d mapped=%d family=%d unmapped=%d product=%d rewrite_uses=%d includes=%d "
          "adapter_keep=%d core_coverage=%s abi_risk=%d conflicts=%d" % (
              s["symbols"], s["real_os_symbols"], s["mapped"], s["family"], s["unmapped"], s["product"],
              s["source_rewrite_uses"], s["source_include_lines"], s["adapter_keep_symbols"], s["core_use_coverage"],
              len(out["abi_risk_binaries"]), len(out["symbol_conflict_binaries"])), file=sys.stderr)
    return 0


def write_md(path, out, kb):
    s, pr = out["summary"], out["principle"]
    acts = dict(kb.get("actions", {}))
    acts.update(kb.get("treatments", {}))
    acts.update({"unmapped": "映射表与族规则未覆盖，补 KB-01 后重跑", "keep-hal": "HAL 保持原样（零修改红线）",
                 "platform": "应用层不直接调 LOS_*：放进产品平台层（T4）"})
    L = ["# OS API 迁移改写报告（%s → %s，%s）" % (out["source_os"], out["target_os"], out["kb_id"]), "",
         "## 迁移原则", "", pr["goal"], "", "按调用方所在层选接口：", ""]
    L += ["- %s %s" % (k, pr[k]) for k in sorted(pr) if re.match(r"L\d$", k)]
    L += ["", "标准接口没有对应能力时按顺序找替代：", ""]
    L += ["- %s %s" % (k, pr[k]) for k in sorted(pr) if re.match(r"T\d$", k)]
    for k in ("existing_los", "osal_vs_adapter", "status"):
        if k in pr:
            L += ["", "> " + pr[k]]
    L += ["", "## 读法", "",
          "| 状态 | 含义 |", "|---|---|",
          "| 映射表命中 | 映射表有专门条目；按调用点所在层选 POSIX / CMSIS / OSAL / LiteOS（见上面的分层） |",
          "| 按族处理 | 按命名规律整族改写（类型、宏、枚举、头文件、设备框架、初始化等），treatment 与 tier 指明改法 |",
          "| 未映射 | 源 OS 真实接口，映射表与族规则都未覆盖 |",
          "| 产品自有符号 | 同前缀但源 OS 实现与其 Kconfig 中从未出现，不属迁移范围 |",
          "", "源码调用点全部按动作改写，迁移后不保留源 OS 定义；只有预编译库（无源码）依赖的符号进入适配层最小保留集。", "",
          "## 汇总", "", "| 项 | 值 |", "|---|---|",
          "| 源 OS 前缀符号 / 其中真实 OS 符号 | %d / %d |" % (s["symbols"], s["real_os_symbols"]),
          "| 映射表命中 / 按族 / 未映射 / 产品自有 | %d / %d / %d / %d |" % (s["mapped"], s["family"], s["unmapped"], s["product"]),
          "| 源码需改写的调用点（全树） | %d |" % s["source_rewrite_uses"],
          ] + (["| 其中本产品实际编译的源文件 / 未编译的 / 头文件 | %d / %d / %d |" % (
              s["rewrite_scope"]["in_build"], s["rewrite_scope"]["not_built"], s["rewrite_scope"]["header_or_unknown"])]
              if s["rewrite_scope"] else []) + [
          "| 源码中源 OS 头文件 include 行（需全部删除） | %d |" % s["source_include_lines"],
          "| 适配层最小保留符号数（占真实 OS 符号） | %d（%s） |" % (s["adapter_keep_symbols"], s["adapter_keep_ratio"]),
          "| 核心类别覆盖率（映射表+按族 / 仅映射表） | %s / %s |" % (s["core_use_coverage"], s["core_use_mapped"]), ""]
    if not s["link_map_used"]:
        L += ["> 扫描未给 --link-map：适配层保留集按树内全部预编译库计算，可能偏大。", ""]
    if not s["os_impl_known"]:
        L += ["> 扫描未给 --os-impl：无法区分产品自有符号，符号冲突按同前缀全部列出。", ""]
    L += ["## 改写动作汇总（层/动作）", "", "| 层/动作 | 含义 | 符号数 | 调用点 |", "|---|---|---|---|"]
    for k, v in out["plan"].items():
        L.append("| %s | %s | %d | %d |" % (k, acts.get(k.split("/", 1)[-1], ""), v["apis"], v["source_uses"]))
    L += ["", "调用点按层：" + "、".join("%s %d" % kv for kv in sorted(s["uses_by_layer"].items(), key=lambda kv: -kv[1]))]
    L += ["", "## 核心接口按层的目标（调用点前 30）", "", "| 源 API | 调用点 | 层 → 目标 |", "|---|---|---|"]
    for r in [r for r in out["apis"] if r["status"] == "mapped" and r["source_uses"]][:30]:
        L.append("| %s | %d | %s |" % (r["api"], r["source_uses"], "；".join(
            "%s %d → %s" % (lay, v["uses"], v["target"] or v["action"]) for lay, v in sorted(r["layers"].items(), key=lambda kv: -kv[1]["uses"]))))
    L += ["", "## 按模块的改写量（前 25）", ""]
    keys = sorted({k for v in out["modules"].values() for k in v})
    L += ["| 模块 | " + " | ".join(keys) + " |", "|---|" + "---|" * len(keys)]
    for m, v in list(out["modules"].items())[:25]:
        L.append("| %s | " % m + " | ".join(str(v.get(k, 0)) for k in keys) + " |")
    L += ["", "## OSAL 待补接口（action=osal-gap，有调用点）", "", "| 源 API | 调用点 | 后端 LiteOS 接口 | 说明 |", "|---|---|---|---|"]
    L += ["| %s | %d | %s | %s |" % (r["api"], r["source_uses"], r["dst"] or "-", r.get("kb_id", ""))
          for r in out["apis"] if r.get("action") == "osal-gap" and r["source_uses"]] or ["| 无 | | | |"]
    L += ["", "## 适配层最小保留集（仅供无源码预编译库，L7）", ""]
    L += ["- `%s`：%s" % (k, ", ".join(os.path.basename(x) for x in v)) for k, v in out["adapter_keep"].items()] or ["- 无"]
    if out["adapter_keep_unlinked"]:
        L += ["", "树内存在但当前配置未链接的库另需（换配置时复核）：%s" % ", ".join(sorted(out["adapter_keep_unlinked"]))]
    for o, m in out["other_os_binaries"].items():
        L += ["", "## 预编译库依赖的 %s 接口（目标侧必须提供，注意 ABI，规则 M20）" % o, ""]
        L += ["- `%s`: %s" % (k if "/" not in k else k.rsplit("/", 1)[1], ", ".join(v)) for k, v in m.items()]
    L += ["", "## 已有 LOS_* 调用的语义复核清单（不改接口，按规则逐条核对，M24）", "",
          "kal 中模拟 LiteOS 的调用 %d 处随 kal 删除，不在此列。" % s["kal_los_calls_dropped"], "",
          "| LOS 接口 | 调用点 | 其中本产品编译 | 复核规则 | 文件（前 3） |", "|---|---|---|---|---|"]
    L += ["| %s | %d | %d | %s | %s |" % (k, v["uses"], v["in_build"], ",".join(v["rules"]), ", ".join(v["files"][:3]))
          for k, v in out["los_review"].items()] or ["| 无 | | | | |"]
    L += ["", "## 核心类别未映射", ""]
    L += ["- `%s`（%s，%d 处）" % (r["api"], r["category"], r["source_uses"]) for r in out["unmapped_core"]] or ["- 无"]
    L += ["", "## 未映射前 30（按调用点）", "", "| 符号 | 类别 | 调用点 |", "|---|---|---|"]
    L += ["| %s | %s | %d |" % (r["api"], r["category"], r["source_uses"]) for r in out["apis"] if r["status"] == "unmapped"][:30]
    L += ["", "## 二进制 ABI 风险（预编译库直接依赖目标 OS 符号，规则 M20）", ""]
    L += ["- `%s`: %s" % (k, ", ".join(v)) for k, v in out["abi_risk_binaries"].items()] or ["- 无"]
    L += ["", "## 二进制符号冲突（预编译库定义了源 OS/适配层也定义的符号）", ""]
    L += ["- `%s`: %s" % (k, ", ".join(v)) for k, v in out["symbol_conflict_binaries"].items()] or ["- 无"]
    L += ["", "## 同前缀非 OS 符号（预编译库自有，仅核对，不构成冲突）", ""]
    L += ["- `%s`: %s" % (k, ", ".join(v)) for k, v in out["same_prefix_binaries"].items()] or ["- 无"]
    L += ["", "## 需语义复核的高频调用（kind=semantic/none，前 30）", "",
          "| API | 调用点 | CMSIS | POSIX | OSAL | LiteOS | 规则 |", "|---|---|---|---|---|---|---|"]
    for r in [r for r in out["apis"] if r.get("kind") in ("semantic", "none") and r["source_uses"]][:30]:
        L.append("| %s | %d | %s | %s | %s | %s | %s |" % (r["api"], r["source_uses"], r["cmsis"] or "-", r["posix"] or "-",
                                                         r["osal"] or "-", r["dst"] or "-", ",".join(r["rules"])))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L) + "\n")


def main():
    ap = argparse.ArgumentParser(description="SC-02: OS API 映射表校验与应用")
    sub = ap.add_subparsers(dest="cmd")
    c = sub.add_parser("check", help="校验映射表")
    c.add_argument("--kb", action="append", required=True, help="映射表 JSON，可多次")
    c.add_argument("--target-headers", action="append", default=[], help="目标 OS 头文件目录，核对 LOS_*/LOSCFG_*，可多次")
    c.add_argument("--osal-headers", action="append", default=[], help="OSAL 头文件目录，核对 osal 字段标识符，可多次")
    c.add_argument("--cmsis-headers", action="append", default=[], help="CMSIS-RTOS2 头文件目录（含标准 cmsis_os2.h），核对 cmsis 字段，可多次")
    c.add_argument("--cmsis-impl", action="append", default=[], help="目标 OS 的 CMSIS 实现源码目录，核对 cmsis 字段中的函数已实现，可多次")
    c.add_argument("--posix-headers", action="append", default=[], help="目标 OS 的 POSIX 实现目录，核对 posix 字段，可多次")
    c.add_argument("--min-core", type=int, default=30, help="核心类别（task/semaphore/mutex/queue）条目下限（默认 30）")
    p = sub.add_parser("apply", help="扫描结果 × 映射表 → 改写计划")
    p.add_argument("--scan", required=True, help="osapi-scan/v1 JSON（SC-01 输出，需含 hits）")
    p.add_argument("--kb", action="append", required=True, help="映射表 JSON（取第一个）")
    p.add_argument("--target-profile", default="liteos", help="扫描中目标 OS 的 profile 名（用于 ABI 风险，默认 liteos）")
    p.add_argument("--unavailable", action="append", default=[],
                   help="目标配置下不可用的标准函数（逗号分隔，可多次），如 0924+newlib：pthread_create,pthread_exit（KB-01 M26）；选层目标时跳过")
    p.add_argument("-o", "--output", required=True, help="输出 osapi-map/v1 JSON")
    p.add_argument("--md", help="同时输出 Markdown 报告")
    a = ap.parse_args()
    if a.cmd == "check":
        return cmd_check(a)
    if a.cmd == "apply":
        return cmd_apply(a)
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
