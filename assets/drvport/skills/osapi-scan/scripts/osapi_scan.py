#!/usr/bin/env python3
# SC-01 osapi_scan.py: grep 模式扫描源 OS API 调用点，输出结构化 JSON（osapi-scan/v1）
# 同时记录对源 OS 头文件的 #include（kind=include）；用法见 --help；内置 profile：rtthread freertos cmsis-rtos2 posix ucos-ii liteos，可用 --profile-file 扩展
# 源码按正则扫描；二进制（.a/.so/.o，含 --link-map 给出的树外库）按 nm 符号表扫描未定义/已定义符号
# 退出码：0 成功；2 参数或路径错误（含缺 nm）；3 profile 非法；4 未扫描到任何源文件
import argparse
import fnmatch
import shutil
import subprocess
import json
import os
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor

SCHEMA = "osapi-scan/v1"
TOOL = "osapi_scan.py (SC-01)"

# profile 结构：symbol_regex 匹配候选符号；quick 为文件级预过滤子串（任一命中才做正则）；
# categories 按顺序取第一个命中的类别；constant_regex / type_regex 用于 kind 判定。
PROFILES = {
    "rtthread": {
        "headers": ["rtthread.h", "rtdef.h", "rthw.h", "rtdevice.h", "rtservice.h", "rtconfig.h", "rtdbg.h", "rtlibc.h", "finsh.h", "msh.h", "ulog.h", "dfs*.h"],
        "quick": ["rt_", "RT_", "INIT_", "MSH_CMD_EXPORT", "FINSH_", "LOG_"],
        "bin_symbol_regex": r"(?:rt_[A-Za-z0-9_]+|__rt_init_\w+|__fsym_\w+|__vsym_\w+|__rtmsym_\w+)",
        "symbol_regex": r"\b(?:rt_[a-z0-9_]+|RT_[A-Za-z0-9_]+|INIT_(?:BOARD|PREV|DEVICE|COMPONENT|ENV|FS|APP)_EXPORT|MSH_CMD_EXPORT(?:_ALIAS)?|FINSH_FUNCTION_EXPORT\w*|LOG_(?:D|I|W|E|RAW|HEX))\b",
        "constant_regex": r"^RT_[A-Z0-9_]+$",
        "type_regex": r"^rt_\w+_t$",
        "categories": [
            [r"^__(rt_init|fsym|vsym|rtmsym)_\w+", "init"],
            [r"^rt_(enter|exit)_critical$|^rt_critical_level$", "critical"],
            [r"^rt_hw_interrupt_(disable|enable)$|^rt_hw_local_irq_\w+$", "critical"],
            [r"^rt_(thread|schedule)\w*|^RT_THREAD_\w+|^rt_current_thread$", "task"],
            [r"^rt_sem\w*", "semaphore"],
            [r"^rt_mutex\w*", "mutex"],
            [r"^rt_(mq|messagequeue)\w*", "queue"],
            [r"^rt_(mb|mailbox)\w*", "mailbox"],
            [r"^rt_event\w*|^RT_EVENT_\w+", "event"],
            [r"^rt_timer\w*|^RT_TIMER_\w+", "timer"],
            [r"^rt_tick\w*|^RT_TICK_PER_SECOND$", "time"],
            [r"^rt_(malloc|free|realloc|calloc|malloc_align|free_align|memheap\w*|mp_\w+|smem\w*|small_mem\w*|system_heap\w*|memory_info|mempool\w*)$|^rt_mp_t$|^RT_MEM\w*", "memory"],
            [r"^rt_(hw_)?interrupt_\w+|^rt_hw_(irq|isr)\w*|^rt_(isr_handler_t|irq_desc)$", "interrupt"],
            [r"^rt_(completion|workqueue|work|ringbuffer|data_queue|pipe|wqueue|condvar|rwlock|signal)\w*", "ipc-ext"],
            [r"^rt_device\w*|^RT_DEVICE_\w+|^rt_(pin|i2c|spi|qspi|pwm|adc|dac|hwtimer|rtc|sensor|touch|serial|watchdog|can|audio|mtd\w*|sfud|sdio|mmcsd|wlan|usb\w*|alarm|pm|clk|dma|lcd|graphic|hwcrypto|rndis|link|render)\w*|^RT_(I2C|SPI|PIN|SERIAL|TOUCH|SENSOR|PWM|ADC|RTC|WDT|MTD|SFUD|USB|WLAN|AUDIO|CAN|HWTIMER|PM)_\w+", "device"],
            [r"^rt_object\w*|^RT_OBJECT_\w+|^RT_Object_\w+", "object"],
            [r"^rt_k(printf|puts)$|^rt_console\w*|^LOG_\w+$|^rt_hw_console\w*|^ulog_\w+", "log"],
            [r"^INIT_\w+|^MSH_\w+|^FINSH_\w+|^rt_components_\w+|^rt_system_\w+", "init"],
            [r"^rt_(mem(set|cpy|move|cmp)|str\w+|v?s?n?printf|sscanf|atoi|isspace)$", "libc"],
            [r"^rt_s?list_\w+|^rt_container_of$|^rt_list_entry$", "list"],
            [r"^rt_hw_\w+", "port"],
            [r"^rt_(u?int\d+|base|ubase|err|size|ssize|off|bool|time|tick|dev|uint)_t$", "basetype"],
            [r"^RT_USING_\w+|^RT_(NAME_MAX|ALIGN_SIZE|THREAD_PRIORITY_MAX|MAIN_THREAD_\w+|CONSOLE\w*|VER_NUM|VERSION\w*|SUBVERSION|REVISION)$", "config"],
            [r"^RT_ASSERT$|^RT_DEBUG\w*|^rt_(set|get)_errno$|^rt_assert\w*|^RT_(ERRNO|BACKTRACE)\w*", "debug"],
            [r"^rt_(inline|section|used|weak|noreturn|packed)$|^RT_(WEAK|UNUSED|USED|SECTION|ALIGN|ALIGN_DOWN|ARRAY_SIZE|KERNEL_\w+|CONTAINER_OF)$", "compiler"],
            [r"^RT_WAITING_\w+|^RT_IPC_FLAG_\w+|^RT_E\w+|^RT_(NULL|TRUE|FALSE)$", "constant"],
        ],
    },
    "freertos": {
        "headers": ["FreeRTOS.h", "FreeRTOSConfig.h", "task.h", "queue.h", "semphr.h", "timers.h", "event_groups.h", "stream_buffer.h", "message_buffer.h"],
        "quick": ["Task", "Queue", "Semaphore", "Timer", "EventGroup", "Port", "port", "task", "pd", "config", "Buffer", "_t"],
        "symbol_regex": r"\b(?:(?:x|v|ux|pc|pv|ul|e|l)(?:Task|Queue|Semaphore|Timer|EventGroup|StreamBuffer|MessageBuffer|Port)[A-Z]\w*|(?:task|port|pd|config|queue|sem|tmr)[A-Z][A-Z0-9_]{2,}|(?:Task|Queue|Semaphore|Timer|EventGroup|StreamBuffer|MessageBuffer)Handle_t|(?:Tick|Base|UBase|Stack)Type_t|Static(?:Task|Queue|Semaphore|Timer|EventGroup)_t|EventBits_t|TaskFunction_t|TimerCallbackFunction_t)\b",
        "constant_regex": r"^(pd|config|port|queue|sem|tmr)[A-Z][A-Z0-9_]*$",
        "type_regex": r"\w+_t$",
        "categories": [
            [r"^(task|port)(ENTER|EXIT)_CRITICAL\w*$|^(task|port)(DISABLE|ENABLE)_INTERRUPTS$|^(port)?(SET|CLEAR)_INTERRUPT_MASK\w*$|^vTask(Suspend|Resume)All$|^xTaskResumeAll$", "critical"],
            [r"^\w*TaskNotify\w*$|^\w*TaskGenericNotify\w*$", "task-notify"],
            [r"^\w*Semaphore\w*Mutex\w*$|^\w*SemaphoreGetMutexHolder\w*$|^\w*Semaphore(Take|Give)Recursive\w*$", "mutex"],
            [r"^\w*Semaphore\w*$|^sem[A-Z]\w*$", "semaphore"],
            [r"^\w*Queue\w*$|^queue[A-Z]\w*$", "queue"],
            [r"^\w*EventGroup\w*$|^EventBits_t$", "event"],
            [r"^\w*Timer\w*$|^tmr[A-Z]\w*$", "timer"],
            [r"^\w*(Stream|Message)Buffer\w*$", "stream"],
            [r"^(pv|v)Port(Malloc|Free)$|^xPort\w*HeapSize\w*$", "memory"],
            [r"^\w*Task\w*$|^task[A-Z]\w*$|^TaskFunction_t$|^StackType_t$", "task"],
            [r"^pd(MS_TO_TICKS|TICKS_TO_MS)$|^portTICK\w*$|^configTICK_RATE_HZ$|^TickType_t$", "time"],
            [r"^\w*Port\w*$|^port[A-Z]\w*$", "port"],
            [r"^(Base|UBase)Type_t$", "basetype"],
            [r"^config(USE|SUPPORT|INCLUDE|CHECK)\w*$|^INCLUDE_\w+$", "config"],
            [r"^(pd|config)[A-Z]\w*$", "constant"],
        ],
    },
    "cmsis-rtos2": {
        "headers": ["cmsis_os2.h", "cmsis_os.h"],
        "quick": ["os"],
        "symbol_regex": r"\bos(?:Kernel|Thread|Delay|Timer|EventFlags|Mutex|Semaphore|MemoryPool|MessageQueue|Wait|OK|Error|Priority|Flags)\w*\b",
        "constant_regex": r"^os(OK|Error\w*|WaitForever|Priority\w*|Flags\w*)$",
        "type_regex": r"\w+_t$",
        "categories": [
            [r"^osKernel(Lock|Unlock|RestoreLock)$", "critical"],
            [r"^osKernel\w*", "kernel"],
            [r"^osThreadFlags\w*", "task-notify"],
            [r"^osThread\w*|^osDelay\w*|^osPriority\w*", "task"],
            [r"^osSemaphore\w*", "semaphore"],
            [r"^osMutex\w*", "mutex"],
            [r"^osMessageQueue\w*", "queue"],
            [r"^osEventFlags\w*|^osFlags\w*", "event"],
            [r"^osTimer\w*", "timer"],
            [r"^osMemoryPool\w*", "memory"],
            [r"^os(OK|Error\w*|WaitForever)$", "constant"],
        ],
    },
    "posix": {
        "headers": ["pthread.h", "semaphore.h", "mqueue.h"],
        "quick": ["pthread_", "sem_", "mq_", "timer_", "clock_", "sleep", "sched_"],
        "symbol_regex": r"\b(?:pthread_\w+|sem_(?:init|destroy|wait|trywait|timedwait|post|getvalue|open|close|unlink)|mq_\w+|timer_(?:create|delete|settime|gettime)|clock_(?:gettime|settime|getres|nanosleep)|nanosleep|usleep|sleep|sched_(?:yield|get_priority_max|get_priority_min|setparam|getparam))\b",
        "constant_regex": r"^PTHREAD_[A-Z_]+$",
        "type_regex": r"^pthread_\w+_t$|^sem_t$|^mqd_t$|^timer_t$",
        "categories": [
            [r"^pthread_mutex\w*", "mutex"],
            [r"^pthread_cond\w*", "condvar"],
            [r"^pthread_rwlock\w*", "rwlock"],
            [r"^pthread_spin\w*", "critical"],
            [r"^pthread_\w+|^sched_\w+", "task"],
            [r"^sem_\w+", "semaphore"],
            [r"^mq\w+", "queue"],
            [r"^timer_\w+", "timer"],
            [r"^clock_\w+|^nanosleep$|^usleep$|^sleep$", "time"],
        ],
    },
    "ucos-ii": {
        "headers": ["ucos_ii.h", "os_cpu.h", "os_cfg.h"],
        "quick": ["OS"],
        "symbol_regex": r"\bOS(?:Task|Sem|Mutex|Q|Mbox|Flag|Tmr|Mem|Time|Start|Init|Sched|Int|Stat|Version)[A-Za-z]\w*\b|\bOS_(?:ENTER|EXIT)_CRITICAL\b|\bOS_(?:NO_ERR|ERR_\w+|TICKS_PER_SEC|CPU_SR|STK|EVENT|TCB|FLAG_GRP|TMR|MEM|OPT_\w+|FLAG_\w+|PRIO_\w+|LOWEST_PRIO)\b",
        "constant_regex": r"^OS_[A-Z0-9_]+$",
        "type_regex": r"^OS_(CPU_SR|STK|EVENT|TCB|FLAG_GRP|TMR|MEM)$",
        "categories": [
            [r"^OS_(ENTER|EXIT)_CRITICAL$|^OSSched(Lock|Unlock)$|^OSInt(Enter|Exit)$|^OS_CPU_SR$", "critical"],
            [r"^OSInt\w*", "interrupt"],
            [r"^OS_EVENT$", "object"],
            [r"^OSTask\w*|^OS_(TCB|STK|PRIO_\w+|LOWEST_PRIO)$|^OSStart$|^OSInit$|^OSStat\w*", "task"],
            [r"^OSSem\w*", "semaphore"],
            [r"^OSMutex\w*", "mutex"],
            [r"^OSQ\w*", "queue"],
            [r"^OSMbox\w*", "mailbox"],
            [r"^OSFlag\w*|^OS_FLAG_\w+", "event"],
            [r"^OSTmr\w*|^OS_TMR$", "timer"],
            [r"^OSTime\w*|^OS_TICKS_PER_SEC$", "time"],
            [r"^OSMem\w*|^OS_MEM$", "memory"],
            [r"^OS_(NO_ERR|ERR_\w+|OPT_\w+)$", "constant"],
        ],
    },
    "liteos": {
        "headers": ["los_*.h"],
        "quick": ["LOS_"],
        "symbol_regex": r"\bLOS_[A-Za-z0-9_]+\b",
        "constant_regex": r"^LOS_[A-Z0-9_]+$",
        "type_regex": r"\w+_S$",
        "categories": [
            [r"^LOS_(TaskLock|TaskUnlock|IntLock|IntUnLock|IntRestore|Spin\w*)$", "critical"],
            [r"^LOS_(Task|CurTask)\w*|^LOS_(TaskDelay|Msleep)$", "task"],
            [r"^LOS_(Sem|BinarySem)\w*", "semaphore"],
            [r"^LOS_Mux\w*", "mutex"],
            [r"^LOS_Queue\w*", "queue"],
            [r"^LOS_Event\w*", "event"],
            [r"^LOS_Swtmr\w*", "timer"],
            [r"^LOS_(Tick\w*|MS2Tick|Tick2MS|CurrNanosec|GetCpuCycle)$", "time"],
            [r"^LOS_Mem\w*", "memory"],
            [r"^LOS_Hwi\w*", "interrupt"],
            [r"^LOS_(WAIT_FOREVER|NO_WAIT|OK|NOK|ERRNO_\w+|WAITMODE_\w+)$", "constant"],
        ],
    },
}

DEFAULT_EXCLUDES = [".git", ".repo", ".svn", "output", "out", "dist", "node_modules", "toolchain", "prebuilts", "__pycache__"]
DEFAULT_EXTS = ".c,.h,.cc,.cpp,.cxx,.hpp,.hh,.S,.inc"
KEYWORDS = {"return", "if", "else", "while", "for", "switch", "case", "sizeof", "do", "goto", "defined"}
NON_USE_KINDS = ("def", "decl", "macro", "bin-def")

INCLUDE_LINE = re.compile(r"\s*#\s*include\b")
INCLUDE_NAME = re.compile(r'\s*#\s*include\s*[<"]([^>"]+)[>"]')
_STRIP_RE = re.compile(r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'', re.S)


def _blank(m):
    s = m.group(0)
    if s[0] in "\"'":
        return s[0] + re.sub(r"[^\n]", " ", s[1:-1]) + s[-1]
    return re.sub(r"[^\n]", " ", s)


def strip_code(text):
    """去掉注释与字符串内容，保持行列位置不变。"""
    return _STRIP_RE.sub(_blank, text)


def compile_profile(name, p):
    try:
        return {
            "name": name,
            "quick": list(p.get("quick", [])),
            "headers": list(p.get("headers", [])),
            "sym": re.compile(p["symbol_regex"]),
            "const": re.compile(p.get("constant_regex", r"(?!)")),
            "type": re.compile(p.get("type_regex", r"(?!)")),
            "binsym": re.compile(p.get("bin_symbol_regex") or p["symbol_regex"]),
            "cats": [(re.compile(r), c) for r, c in p.get("categories", [])],
        }
    except (KeyError, re.error, TypeError, ValueError) as e:
        raise ValueError("profile %s 非法: %s" % (name, e))


def category_of(prof, sym):
    for rx, c in prof["cats"]:
        if rx.match(sym):
            return c
    return "other"


def after_paren(lines, ln, pos):
    """从 lines[ln][pos]（'('）找到匹配的 ')'，返回其后第一个非空白字符；最多跨 40 行。"""
    depth = 0
    for i in range(ln, min(ln + 40, len(lines))):
        seg = lines[i][pos:] if i == ln else lines[i]
        for j, ch in enumerate(seg):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    rest = seg[j + 1:]
                    for k in range(i, min(i + 40, len(lines))):
                        t = (rest if k == i else lines[k]).strip()
                        if t:
                            return t[0]
                    return ""
    return ""


def classify(prof, sym, lines, idx, start, end):
    """kind：macro 宏定义 | def 函数定义 | decl 声明 | call 调用 | type 类型使用 | const 常量 | ref 其他引用。"""
    line = lines[idx]
    if re.match(r"\s*#\s*define\s+" + re.escape(sym) + r"\b", line):
        return "macro"
    m = re.match(r"\s*\(", line[end:])
    if m:
        head_s = line[:start].strip()
        first = head_s.split()
        if head_s and re.match(r"^[A-Za-z_][\w\s\*]*$", head_s) and first[0] not in KEYWORDS:
            return "def" if after_paren(lines, idx, end + m.end() - 1) == "{" else "decl"
        return "call"
    if prof["type"].match(sym):
        return "type"
    if prof["const"].match(sym):
        return "const"
    return "ref"


def scan_file(path, rel, profs, max_line):
    try:
        if os.path.getsize(path) > 8 * 1024 * 1024:
            return rel, None, "skip-large"
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            text = f.read()
    except OSError as e:
        return rel, None, "error:%s" % e
    active = [p for p in profs if not p["quick"] or any(q in text for q in p["quick"]) or (p["headers"] and "#" in text)]
    if not active:
        return rel, [], None
    raw_lines = text.split("\n")
    code_lines = strip_code(text).split("\n")
    hits = []
    for idx, cl in enumerate(code_lines):
        if INCLUDE_LINE.match(cl):
            m = INCLUDE_NAME.match(raw_lines[idx])
            inc = m.group(1) if m else ""
            base = os.path.basename(inc)
            idir = os.path.dirname(inc).lower().replace("-", "").replace("_", "")
            for p in active:
                # 带目录的 include 只在目录名指向该 OS 时才算（"common/task.h" 是 OHOS UI 头，不是 FreeRTOS task.h）
                if idir and p["name"].lower().replace("-", "").replace("_", "") not in idir \
                        and not (p["name"] == "posix" and idir == "sys"):
                    continue
                if base and any(fnmatch.fnmatch(base, g) for g in p["headers"]):
                    hits.append({"file": rel, "line": idx + 1, "col": 1, "api": base, "os": p["name"],
                                 "category": "header", "kind": "include",
                                 "text": raw_lines[idx].strip()[:max_line]})
            continue
        for p in active:
            for m in p["sym"].finditer(cl):
                sym = m.group(0)
                hits.append({
                    "file": rel, "line": idx + 1, "col": m.start() + 1, "api": sym, "os": p["name"],
                    "category": category_of(p, sym), "kind": classify(p, sym, code_lines, idx, m.start(), m.end()),
                    "text": raw_lines[idx].strip()[:max_line],
                })
    return rel, hits, None


BUILD_DIRS = {"output", "out", "build", "dist"}


def find_nm(explicit):
    for c in (explicit, os.environ.get("NM"), "nm"):
        if c and shutil.which(c):
            return shutil.which(c)
    return None


def iter_bins(root, bexts, sexts, excludes, includes, with_objs):
    """遍历树内二进制；.o 若同目录有同名源文件视为本树编译产物，默认跳过（源码扫描已覆盖）。"""
    for path, rel in iter_files(root, bexts, excludes, includes):
        if rel.endswith(".o") and not with_objs:
            stem = path[:-2]
            if any(os.path.exists(stem + e) for e in sexts):
                continue
        yield path, rel


def parse_link_map(path, root):
    """从 GNU ld map 取实际链接的 .a/.so（LOAD 行与 Archive member 行，树内构建目录产物跳过）与参与链接的 .o。"""
    libs, objs = set(), set()
    rx = re.compile(r"^(\S+\.(?:a|so))\(")
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.startswith("LOAD "):
                lib = line[5:].strip()
                if lib.endswith((".o", ".obj")):
                    objs.add(lib.replace(os.sep, "/"))
            else:
                m = rx.match(line)
                lib = m.group(1) if m else ""
            if not lib.endswith((".a", ".so")):
                continue
            p = os.path.normpath(lib if os.path.isabs(lib) else os.path.join(root, lib))
            if not os.path.isabs(lib) and not os.path.isfile(p):
                # Makefile 工程的 map 路径相对于 make 的工作目录（map 所在目录或其上一级），不是扫描根
                md = os.path.dirname(os.path.abspath(path))
                for base in (md, os.path.dirname(md)):
                    q = os.path.normpath(os.path.join(base, lib))
                    if os.path.isfile(q):
                        p = q
                        break
            rel = os.path.relpath(p, root).replace(os.sep, "/")
            if not rel.startswith("../") and rel.split("/")[0] in BUILD_DIRS:
                continue
            if os.path.isfile(p):
                libs.add(p)
    return libs, objs


def built_sources(objs, rels):
    """把 .o 路径对应回源文件：取路径后缀匹配（output/<cfg>/a/b.o → a/b.c），返回本次构建实际编译的源文件集合。"""
    stems = {}
    for r in rels:
        base, ext = os.path.splitext(r)
        if ext in (".c", ".cc", ".cpp", ".cxx", ".S"):
            stems[base] = r
    # 平铺 obj 目录（Makefile 常见：obj/foo.o ← 任意深度的 foo.c）只能按文件名对回；同名多处时不猜
    by_name = {}
    for base, r in stems.items():
        by_name.setdefault(base.rsplit("/", 1)[-1], []).append(r)
    out = set()
    for o in objs:
        parts = o.split("/")
        parts[-1] = os.path.splitext(parts[-1])[0]
        parts[-1] = parts[-1].rsplit(".", 1)[0] if parts[-1].endswith((".c", ".cpp", ".S")) else parts[-1]
        for i in range(len(parts)):
            r = stems.get("/".join(parts[i:]))
            if r:
                out.add(r)
                break
        else:
            cands = by_name.get(parts[-1], [])
            if len(cands) == 1:
                out.add(cands[0])
    return out


def scan_bin(path, rel, profs, nm, linked):
    def run(extra):
        try:
            r = subprocess.run([nm, "-A", "-P"] + extra + [path], stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, timeout=300)
        except (OSError, subprocess.TimeoutExpired) as e:
            return None, str(e)
        return r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace").strip()
    out, err = run([])
    if out is not None and not out.strip() and path.endswith(".so"):
        out, err = run(["-D"])
    if out is None or (not out.strip() and err):
        return rel, None, "nm-error:%s" % (err or "")[:160]
    hits, seen = [], set()
    for line in out.splitlines():
        i = line.find(": ")
        if i < 0:
            continue
        head, parts = line[:i], line[i + 2:].split()
        if len(parts) < 2:
            continue
        sym, t = parts[0], parts[1]
        member = head[head.rfind("[") + 1:-1] if head.endswith("]") else ""
        undef = t == "U" or (t in "wv" and len(parts) == 2)
        for p in profs:
            if not p["binsym"].fullmatch(sym):
                continue
            kind = "bin-undef" if undef else "bin-def"
            key = (sym, member, kind)
            if key in seen:
                continue
            seen.add(key)
            hits.append({"file": rel, "member": member, "line": 0, "col": 0, "api": sym, "os": p["name"],
                         "category": category_of(p, sym), "kind": kind, "text": "nm %s" % t,
                         "binary": True, "linked": linked})
    return rel, hits, None


def _scan_bin_job(job):
    path, rel, nm, linked = job
    return scan_bin(path, rel, _W["profs"], nm, linked)


def iter_files(root, exts, excludes, includes):
    for dp, dns, fns in os.walk(root):
        rel_dir = os.path.relpath(dp, root).replace(os.sep, "/")
        keep = []
        for d in dns:
            rd = d if rel_dir == "." else rel_dir + "/" + d
            if any(fnmatch.fnmatch(d, e) or fnmatch.fnmatch(rd, e) for e in excludes):
                continue
            keep.append(d)
        dns[:] = sorted(keep)
        for fn in sorted(fns):
            if os.path.splitext(fn)[1] not in exts:
                continue
            rel = fn if rel_dir == "." else rel_dir + "/" + fn
            if any(fnmatch.fnmatch(rel, e) for e in excludes):
                continue
            if includes and not any(fnmatch.fnmatch(rel, i) for i in includes):
                continue
            yield os.path.join(dp, fn), rel


def module_of(rel, depth):
    parts = rel.split("/")[:-1]
    return "/".join(parts[:depth]) if parts else "."


_W = {}


def _init_worker(raw_profiles, names):
    _W["profs"] = [compile_profile(n, p) for n, p in zip(names, raw_profiles)]


def _scan_job(job):
    path, rel, max_line = job
    return scan_file(path, rel, _W["profs"], max_line)


def main():
    ap = argparse.ArgumentParser(description="SC-01: 扫描源 OS API 调用点，输出 osapi-scan/v1 JSON")
    ap.add_argument("--root", help="扫描根目录（源码树）")
    ap.add_argument("--os", action="append", default=[], help="源 OS profile，可多次：%s" % " ".join(PROFILES))
    ap.add_argument("--profile-file", action="append", default=[], help="自定义 profile JSON（键为 profile 名，同名覆盖内置）")
    ap.add_argument("--dump-profile", help="打印 profile JSON 后退出（用于定制新 OS）")
    ap.add_argument("--exclude", action="append", default=[], help="排除 glob（目录名或相对路径），可多次")
    ap.add_argument("--no-default-excludes", action="store_true", help="不使用默认排除 %s" % ",".join(DEFAULT_EXCLUDES))
    ap.add_argument("--include", action="append", default=[], help="只扫描匹配的相对路径 glob，可多次")
    ap.add_argument("--ext", default=DEFAULT_EXTS, help="文件扩展名，逗号分隔（默认 %(default)s）")
    ap.add_argument("--os-impl", action="append", default=[], help="源 OS 实现目录（相对 root），命中标记 in_os_impl 且不计入使用汇总")
    ap.add_argument("--kinds", default="", help="只保留这些 kind（逗号分隔：call,type,const,ref,include,macro,def,decl）")
    ap.add_argument("--module-depth", type=int, default=2, help="模块聚合的目录深度（默认 2）")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4, help="并行进程数")
    ap.add_argument("--max-line", type=int, default=160, help="text 字段截断长度")
    ap.add_argument("--no-hits", action="store_true", help="不输出逐条 hits，仅汇总")
    ap.add_argument("--no-bin", action="store_true", help="不扫描二进制（.a/.so/.o 等）")
    ap.add_argument("--bin-ext", default=".a,.o,.so,.dll,.lib,.elf,.obj", help="二进制扩展名（默认 %(default)s）")
    ap.add_argument("--bin-include-objs", action="store_true", help="同目录有同名源文件的 .o 也扫描（默认跳过）")
    ap.add_argument("--link-map", action="append", default=[], help="GNU ld map 文件，取实际链接的库（含树外工具链库），可多次")
    ap.add_argument("--bin-extra", action="append", default=[], help="额外二进制文件路径（如工具链 libstdc++.a），可多次")
    ap.add_argument("--nm", help="nm 路径（默认 $NM 或 PATH 中的 nm）")
    ap.add_argument("-o", "--output", help="输出 JSON 路径（缺省 stdout）")
    a = ap.parse_args()

    profiles = dict(PROFILES)
    for pf in a.profile_file:
        try:
            with open(pf, encoding="utf-8") as f:
                profiles.update(json.load(f))
        except (OSError, ValueError) as e:
            print("E: 读取 profile 文件失败 %s: %s" % (pf, e), file=sys.stderr)
            return 3
    if a.dump_profile:
        if a.dump_profile not in profiles:
            print("E: 无此 profile: %s" % a.dump_profile, file=sys.stderr)
            return 2
        print(json.dumps({a.dump_profile: profiles[a.dump_profile]}, ensure_ascii=False, indent=2))
        return 0
    if not a.root or not os.path.isdir(a.root):
        print("E: --root 不存在或未指定", file=sys.stderr)
        return 2
    if not a.os:
        print("E: 至少指定一个 --os（可选 %s）" % " ".join(sorted(profiles)), file=sys.stderr)
        return 2
    missing = [n for n in a.os if n not in profiles]
    if missing:
        print("E: 无此 profile: %s" % ",".join(missing), file=sys.stderr)
        return 2
    try:
        for n in a.os:
            compile_profile(n, profiles[n])
    except ValueError as e:
        print("E: %s" % e, file=sys.stderr)
        return 3

    root = os.path.abspath(a.root)
    exts = set(x.strip() for x in a.ext.split(",") if x.strip())
    excludes = ([] if a.no_default_excludes else DEFAULT_EXCLUDES) + a.exclude
    kinds = set(k for k in a.kinds.split(",") if k)
    impl = [d.strip("/") + "/" for d in a.os_impl]
    t0 = time.time()
    files = list(iter_files(root, exts, excludes, a.include))
    if not files:
        print("E: 未找到可扫描的源文件", file=sys.stderr)
        return 4
    hits, skipped, files_with_hits = [], [], 0
    with ProcessPoolExecutor(max_workers=max(1, a.jobs), initializer=_init_worker,
                             initargs=([profiles[n] for n in a.os], a.os)) as ex:
        for rel, fh, err in ex.map(_scan_job, [(p, r, a.max_line) for p, r in files], chunksize=64):
            if err:
                skipped.append({"file": rel, "reason": err})
                continue
            if kinds:
                fh = [h for h in fh if h["kind"] in kinds]
            if fh:
                files_with_hits += 1
                hits.extend(fh)

    binaries = {}
    built = set()
    if not a.no_bin:
        nm = find_nm(a.nm)
        bexts = set(x.strip() for x in a.bin_ext.split(",") if x.strip())
        linked = set()
        for mp in a.link_map:
            if not os.path.isfile(mp):
                print("E: link map 不存在: %s" % mp, file=sys.stderr)
                return 2
            libs, objs = parse_link_map(mp, root)
            linked |= {os.path.realpath(x) for x in libs}  # 软链别名（如 sdk/adapter -> ../../adapter）只算一份
            built |= built_sources(objs, [r for _, r in files])
        bins = {os.path.realpath(p): r for p, r in iter_bins(root, bexts, exts, excludes, a.include, a.bin_include_objs)}
        for p in sorted(linked) + [os.path.abspath(x) for x in a.bin_extra]:
            p = os.path.realpath(p)
            if p not in bins and os.path.isfile(p):
                r = os.path.relpath(p, root).replace(os.sep, "/")
                bins[p] = p if r.startswith("../") else r
        if bins and not nm:
            print("E: 需要 nm 扫描二进制（--nm 指定或 --no-bin 跳过）", file=sys.stderr)
            return 2
        bfiles = {}
        with ProcessPoolExecutor(max_workers=max(1, a.jobs), initializer=_init_worker,
                                 initargs=([profiles[n] for n in a.os], a.os)) as ex:
            jobs = [(p, r, nm, p in linked) for p, r in sorted(bins.items())]
            for (p, _, _, is_linked), (rel, bh, err) in zip(jobs, ex.map(_scan_bin_job, jobs, chunksize=4)):
                if err:
                    skipped.append({"file": rel, "reason": err})
                    continue
                if kinds:
                    bh = [h for h in bh if h["kind"] in kinds]
                if not bh:
                    continue
                hits.extend(bh)
                und = sorted(set(h["api"] for h in bh if h["kind"] == "bin-undef"))
                dfn = sorted(set(h["api"] for h in bh if h["kind"] == "bin-def"))
                bfiles[rel] = {"linked": is_linked, "undef": len(und), "def": len(dfn),
                               "undef_apis": und, "def_apis": dfn}
        binaries = {"scanned": len(bins), "linked_from_map": len(linked), "nm": nm, "files": dict(sorted(bfiles.items()))}

    apis, modules, cats = {}, {}, {}
    for h in hits:
        h["module"] = module_of(h["file"], a.module_depth)
        if impl:
            h["in_os_impl"] = any(h["file"].startswith(d) for d in impl)
        if built and not h.get("binary") and os.path.splitext(h["file"])[1] in (".c", ".cc", ".cpp", ".cxx", ".S"):
            h["in_build"] = h["file"] in built
        e = apis.setdefault(h["api"], {"os": h["os"], "category": h["category"], "count": {},
                                       "files": set(), "defined_in": set(), "uses": 0})
        e["count"][h["kind"]] = e["count"].get(h["kind"], 0) + 1
        e["files"].add(h["file"])
        if h["kind"] in ("def", "macro", "bin-def"):
            e["defined_in"].add(h["file"])
        if h["kind"] in NON_USE_KINDS or h.get("in_os_impl"):
            continue
        e["uses"] += 1
        mc = modules.setdefault(h["module"], {})
        mc[h["category"]] = mc.get(h["category"], 0) + 1
        cats[h["category"]] = cats.get(h["category"], 0) + 1
    for e in apis.values():
        e["files"] = len(e["files"])
        e["defined_in"] = sorted(e["defined_in"])[:5]

    out = {
        "schema": SCHEMA, "tool": TOOL, "root": root, "profiles": a.os,
        "args": {"exclude": excludes, "include": a.include, "ext": sorted(exts), "os_impl": a.os_impl,
                 "kinds": sorted(kinds), "module_depth": a.module_depth},
        "stats": {"files_scanned": len(files), "files_with_hits": files_with_hits, "hits": len(hits),
                  "apis": len(apis), "skipped": len(skipped), "built_sources": len(built), "elapsed_s": round(time.time() - t0, 1),
                  "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")},
        "categories": dict(sorted(cats.items(), key=lambda kv: (-kv[1], kv[0]))),
        "apis": dict(sorted(apis.items())),
        "modules": dict(sorted(modules.items())),
        "binaries": binaries,
        "skipped": skipped,
    }
    if not a.no_hits:
        out["hits"] = sorted(hits, key=lambda h: (h["file"], h["line"], h["col"]))
    data = json.dumps(out, ensure_ascii=False, indent=1)
    if a.output:
        os.makedirs(os.path.dirname(os.path.abspath(a.output)), exist_ok=True)
        with open(a.output, "w", encoding="utf-8", newline="\n") as f:
            f.write(data + "\n")
    else:
        sys.stdout.write(data + "\n")
    s = out["stats"]
    print("osapi_scan: files=%d with_hits=%d hits=%d apis=%d skipped=%d %.1fs" % (
        s["files_scanned"], s["files_with_hits"], s["hits"], s["apis"], s["skipped"], s["elapsed_s"]), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
