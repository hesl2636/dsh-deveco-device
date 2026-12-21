#!/usr/bin/env python3
"""Candidate public-API probe for the LiteOS-M kernel-verify skill (SK-38).

Reads a git diff against a base ref and reports:
  files[]              changed files with heuristic component and interface family
  candidate_new_api[]  added public declarations in headers
  needs_confirmation[] constructs the probe cannot classify safely
  components[]         touched components
  families[]           touched interface families: los / cmsis / posix

Families follow the three landing sites:
  los    kernel/base, kernel/extended, kernel/include, testsuites/
  cmsis  compat/cmsis, testsuites/sample/cmsis
  posix  lib/posix, testsuites/sample/posix, testsuites/unittest/posix

The output is only a candidate list. Every needs_confirmation item must be
resolved by hand before an adaptation point may enter the execute branch.
"""

import argparse
import json
import os
import re
import subprocess
import sys

HEADER_EXT = (".h", ".hpp")
CONTROL_WORDS = {
    "if", "for", "while", "switch", "return", "sizeof", "do", "else",
    "case", "goto", "typeof", "alignof", "_Static_assert",
}

COMP_BY_NAME = {
    "task": "task", "sched": "task", "sem": "sem", "mux": "mux",
    "queue": "queue", "event": "event", "swtmr": "swtmr", "timer": "swtmr",
    "mem": "mem", "membox": "mem", "hwi": "hwi", "exc": "exc",
    "atomic": "atomic", "tick": "misc", "sortlink": "misc", "misc": "misc",
    "cpup": "cpup", "signal": "signal", "lms": "lms", "lmk": "lmk",
    "hpl": "hpl", "trace": "trace", "dynlink": "dynlink",
    "dynload": "dynload", "uart": "uart", "power": "power", "pm": "power",
    "cache": "cache", "lock": "mux", "mpu": "misc", "backtrace": "exc",
}

EXTENDED_DIRS = {
    "cpup", "lms", "lmk", "hpl", "trace", "dynlink", "dynload", "power",
    "signal", "cppsupport", "exchook", "backtrace",
}

FAMILY_PREFIXES = (
    ("compat/cmsis/", "cmsis"),
    ("testsuites/sample/cmsis/", "cmsis"),
    ("lib/posix/", "posix"),
    ("testsuites/sample/posix/", "posix"),
    ("testsuites/unittest/posix/", "posix"),
)

INCLUDE_GUARD = re.compile(r"^_*[A-Z0-9_]*_H_*$")
DEFINE_RE = re.compile(r"^\s*#\s*define\s+([A-Za-z_]\w*)")
CALL_RE = re.compile(r"\b([A-Za-z_]\w*)\s*\(")
ENUM_MEMBER_RE = re.compile(r"^\s*([A-Z][A-Z0-9_]*)\s*(=\s*[^,{]+)?,?\s*$")


def git(repo, *args, check=True):
    cmd = ["git", "-C", repo] + list(args)
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True)
    if check and proc.returncode != 0:
        sys.stderr.write(proc.stderr)
        raise SystemExit("git failed: %s" % " ".join(cmd))
    return proc


def family_of(path):
    p = path.replace("\\", "/")
    for prefix, family in FAMILY_PREFIXES:
        if p.startswith(prefix) or ("/" + prefix) in p:
            return family
    if p.startswith(("kernel/", "testsuites/", "arch/")) or "/kernel/" in p:
        return "los"
    return None


def component_of(path):
    base = os.path.basename(path)
    stem = base.rsplit(".", 1)[0]
    if stem in ("los_task", "los_sched"):
        return "task"
    if stem.startswith("los_"):
        return COMP_BY_NAME.get(stem[4:])
    parts = path.replace("\\", "/").split("/")
    if "extended" in parts:
        i = parts.index("extended")
        if i + 1 < len(parts) and parts[i + 1] in EXTENDED_DIRS:
            return COMP_BY_NAME.get(parts[i + 1], parts[i + 1])
    if "base" in parts:
        i = parts.index("base")
        if i + 1 < len(parts):
            return COMP_BY_NAME.get(parts[i + 1])
    if path.startswith("arch/") or "arch" in parts:
        return None
    return None


def added_lines(repo, base, path):
    diff = git(repo, "diff", "--unified=0", "--no-color", base, "--", path).stdout
    out = []
    new_line = 0
    for raw in diff.splitlines():
        if raw.startswith("@@"):
            m = re.search(r"\+(\d+)", raw)
            if m:
                new_line = int(m.group(1))
            continue
        if raw.startswith("+++") or raw.startswith("---"):
            continue
        if raw.startswith("+"):
            out.append((new_line, raw[1:]))
            new_line += 1
        elif raw.startswith(" ") or raw.startswith("\\"):
            if raw.startswith(" "):
                new_line += 1
    return out


def classify_header_line(text, path, line_no, component):
    stripped = text.strip()
    if not stripped or stripped.startswith(("//", "/*", "*", "*/")):
        return None
    if stripped.startswith(("#if", "#ifdef", "#ifndef", "#include", "#pragma")):
        return None
    if stripped.startswith("#"):
        m = DEFINE_RE.match(stripped)
        if not m:
            return None
        name = m.group(1)
        if INCLUDE_GUARD.match(name):
            return None
        entry = {
            "name": name, "kind": "macro", "file": path,
            "line": line_no, "component": component,
            "declaration": stripped[:160],
        }
        if stripped.endswith("\\"):
            return ("confirm", {
                "file": path, "line": line_no, "component": component,
                "reason": "multi-line macro; confirm full body and public visibility",
                "text": stripped[:160],
            })
        return ("api", entry)
    if stripped.startswith(("typedef", "enum", "struct", "union")):
        if stripped.startswith("typedef") and "(*" in stripped:
            reason = "function-pointer typedef; confirm signature and use"
        elif stripped.startswith("enum"):
            reason = "enum declaration; confirm which members are new public API"
        else:
            reason = "type/struct declaration; confirm public contract change"
        return ("confirm", {
            "file": path, "line": line_no, "component": component,
            "reason": reason, "text": stripped[:160],
        })

    if "(" in stripped:
        m = CALL_RE.search(stripped)
        if not m:
            return None
        name = m.group(1)
        if name in CONTROL_WORDS:
            return None
        if "(*" in stripped:
            return ("confirm", {
                "file": path, "line": line_no, "component": component,
                "reason": "function pointer declaration; confirm contract",
                "text": stripped[:160],
            })
        if not stripped.rstrip().endswith(";"):
            return ("confirm", {
                "file": path, "line": line_no, "component": component,
                "reason": "prototype may span lines (or is a definition); confirm",
                "text": stripped[:160],
            })
        return ("api", {
            "name": name, "kind": "function", "file": path,
            "line": line_no, "component": component,
            "declaration": stripped[:160],
        })

    m = ENUM_MEMBER_RE.match(stripped)
    if m and not stripped.endswith((";", "{", "}")):
        return ("confirm", {
            "file": path, "line": line_no, "component": component,
            "reason": "possible enum/macro member; confirm public API impact",
            "text": stripped[:160],
        })
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--repo", required=True, help="kernel repo path (contains .git)")
    ap.add_argument("--base", required=True, help="base ref/commit to diff against")
    ap.add_argument("--path", action="append", default=None,
                    help="limit diff to path (repeatable; default: kernel, "
                         "compat/cmsis, lib/posix, testsuites)")
    ap.add_argument("--change-id", default=None,
                    help="optional change id recorded in the report")
    ap.add_argument("--out", default=None,
                    help="write JSON report to this file instead of stdout")
    ap.add_argument("--family", action="append", choices=("los", "cmsis", "posix"),
                    default=None,
                    help="limit output to interface family (repeatable)")
    ap.add_argument("--json", action="store_true", help="JSON output")
    args = ap.parse_args()

    repo = os.path.abspath(args.repo)
    if not os.path.isdir(repo):
        raise SystemExit("not a directory: %s" % repo)
    git(repo, "rev-parse", "--git-dir")
    paths = args.path or ["kernel", "compat/cmsis", "lib/posix", "testsuites"]
    want = set(args.family) if args.family else None

    status_out = git(repo, "diff", "--name-status", "-M", args.base, "--", *paths).stdout
    files, api, confirm = [], [], []
    for row in status_out.splitlines():
        if not row.strip():
            continue
        cols = row.split("\t")
        status = cols[0][0]
        path = cols[-1]
        family = family_of(path)
        comp = component_of(path)
        if family in ("cmsis", "posix"):
            comp = family
        if want is not None and family not in want:
            continue
        files.append({"status": status, "path": path,
                      "component": comp, "family": family})
        if status == "D" or comp is None:
            if comp is None:
                confirm.append({
                    "file": path, "line": 0, "component": None,
                    "family": family,
                    "reason": "component not inferred from path; confirm ownership",
                    "text": "",
                })
            continue
        if not path.endswith(HEADER_EXT):
            continue
        for line_no, text in added_lines(repo, args.base, path):
            got = classify_header_line(text, path, line_no, comp)
            if got is None:
                continue
            kind, item = got
            item["family"] = family
            (api if kind == "api" else confirm).append(item)

    seen, uniq = set(), []
    for item in api:
        key = (item["name"], item["file"], item["line"])
        if key not in seen:
            seen.add(key)
            uniq.append(item)
    components = sorted({f["component"] for f in files if f["component"]})
    families = sorted({f["family"] for f in files if f["family"]})

    result = {
        "schema": "kernel-testimpl-probe/v1",
        "change_id": args.change_id,
        "repo": repo,
        "base": args.base,
        "paths": paths,
        "files": files,
        "candidate_new_api": uniq,
        "needs_confirmation": confirm,
        "components": components,
        "families": families,
    }

    if args.out:
        with open(args.out, "w") as fh:
            json.dump(result, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        print("wrote %s" % args.out)
        return
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return

    print("repo: %s" % repo)
    print("base: %s" % args.base)
    print("files:")
    for f in files:
        print("  %s %s  [%s/%s]" % (f["status"], f["path"],
                                    f["family"] or "?", f["component"] or "?"))
    print("candidate_new_api:")
    for a in uniq:
        print("  - %s (%s/%s) %s:%d" % (a["name"], a.get("family", "?"),
                                        a["kind"], a["file"], a["line"]))
    print("needs_confirmation:")
    for c in confirm:
        print("  - %s:%d %s | %s" % (c["file"], c["line"], c["reason"], c["text"]))
    print("components: %s" % (", ".join(components) or "(none)"))
    print("families: %s" % (", ".join(families) or "(none)"))
    if not uniq and not confirm:
        print("note: no public header additions detected; likely impl-only, confirm manually.")


if __name__ == "__main__":
    main()
