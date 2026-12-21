#!/usr/bin/env python3
"""解析 JLink diag.txt，输出结构化诊断报告（自动识别 arch：ARM / RISC-V）。

用法: python3 diag_parse.py [diag.txt路径] [g_losTask地址(hex)]
示例: python3 diag_parse.py /mnt/c/Temp/diag.txt 0x20000B30

arch 识别：输出含 mcause/mepc（RISC-V CSR）→ RISC-V 分支；含 IPSR/CFSR（ARM）→ ARM 分支。
- ARM：PC/IPSR/MSP/PSP/LR + SCB 故障寄存器（0xE000ED28 等，内存映射）
- RISC-V：mepc/mcause/mtval/mstatus/sp（CSR，JLink `regs`/`reg <名>` 读）+ mcause 编码解码
- 内核变量（g_losTask 等）：两架构共用
"""
import sys
import re
from typing import Optional

def parse(filepath):
    with open(filepath, 'r', errors='replace') as f:
        text = f.read()
    mem = {}
    for line in text.split('\n'):
        line = line.strip()
        if 'J-Link>' in line:
            continue
        m = re.match(r'^([0-9A-Fa-f]{8})\s*=\s*(.+)$', line)
        if m:
            addr = int(m.group(1), 16)
            for v in m.group(2).strip().split():
                try:
                    mem[addr] = int(v, 16)
                    addr += 4
                except ValueError:
                    break
    # ARM 寄存器
    pc: Optional[int] = None
    ipsr: Optional[int] = None
    msp: Optional[int] = None
    psp: Optional[int] = None
    lr: Optional[int] = None
    # RISC-V CSR / GPR
    mcause: Optional[int] = None
    mepc: Optional[int] = None
    mtval: Optional[int] = None
    mstatus: Optional[int] = None
    sp: Optional[int] = None
    tp: Optional[int] = None
    for line in text.split('\n'):
        if 'J-Link>' in line:
            continue
        m = re.search(r'PC\s*=\s*([0-9A-Fa-f]+)', line)
        if m: pc = int(m.group(1), 16)
        m = re.search(r'IPSR\s*=\s*([0-9A-Fa-f]+)', line)
        if m: ipsr = int(m.group(1), 16)
        m = re.search(r'MSP\s*=\s*([0-9A-Fa-f]+)', line)
        if m: msp = int(m.group(1), 16)
        m = re.search(r'PSP\s*=\s*([0-9A-Fa-f]+)', line)
        if m: psp = int(m.group(1), 16)
        m = re.search(r'R14\(LR\)\s*=\s*([0-9A-Fa-f]+)', line)
        if m: lr = int(m.group(1), 16)
        # RISC-V CSR（JLink regs 输出形如 "mcause = 0x00000005"）
        for name in ('mcause', 'mepc', 'mtval', 'mstatus'):
            m = re.search(rf'\b{name}\s*=\s*(?:0x)?([0-9A-Fa-f]+)', line)
            if m:
                val = int(m.group(1), 16)
                if name == 'mcause': mcause = val
                elif name == 'mepc': mepc = val
                elif name == 'mtval': mtval = val
                elif name == 'mstatus': mstatus = val
        # 裸寄存器名（RISC-V ABI）
        m = re.match(r'^(?:sp|SP)\s*=\s*(?:0x)?([0-9A-Fa-f]+)', line)
        if m: sp = int(m.group(1), 16)
        m = re.match(r'^(?:tp|TP)\s*=\s*(?:0x)?([0-9A-Fa-f]+)', line)
        if m: tp = int(m.group(1), 16)
    return mem, pc, ipsr, msp, psp, lr, mcause, mepc, mtval, mstatus, sp, tp

EXC = {0:'Thread',2:'NMI',3:'HardFault',4:'MemManage',5:'BusFault',
       6:'UsageFault',11:'SVCall',14:'PendSV',15:'SysTick'}

def exc_name(ipsr):
    if ipsr is None: return '?'
    if ipsr in EXC: return EXC[ipsr]
    if ipsr >= 16: return 'IRQ%d' % (ipsr - 16)
    return '?'

# RV32 mcause 异常编码（bit31=0）
RV_EXC = {
    0:'Instruction address misaligned', 1:'Instruction access fault',
    2:'Illegal instruction', 3:'Breakpoint (ebreak)',
    4:'Load address misaligned', 5:'Load access fault',
    6:'Store address misaligned', 7:'Store access fault',
    8:'ECALL (user)', 9:'ECALL (supervisor)', 11:'ECALL (machine)',
    15:'Store/AMO access fault',
}

# ArchTskStackInit 逐寄存器 magic（los_context.c）——崩溃时仍是 magic 的寄存器未被恢复
RV_FINGERPRINT = {
    'tp':0x02020202, 'sp':0x03030303, 's11':0x04040404, 's10':0x05050505,
    's9':0x06060606, 's8':0x07070707, 's7':0x08080808, 's6':0x09090909,
    's5':0x10101010, 's4':0x11111111, 's3':0x12121212, 's2':0x13131313,
    's1':0x14141414,
}

def print_riscv(mcause, mepc, mtval, mstatus, sp, tp):
    print('=== CPU 状态（RISC-V）===')
    if mepc is not None:
        print('mepc   = 0x%08X%s' % (mepc, '（addr2line 定位）' if mepc else ''))
    if mstatus is not None:
        mie = (mstatus >> 3) & 1
        mpp = (mstatus >> 11) & 0x3
        print('mstatus= 0x%08X (MIE=%d %s / MPP=%d)' % (
            mstatus, mie, '中断已开' if mie else '🚨中断关着', mpp))
    if sp is not None:
        hint = ''
        if sp == RV_FINGERPRINT['sp']:
            hint = ' ⚠ magic 值——任务栈帧从未建立（调度没切进来）'
        print('sp     = 0x%08X%s' % (sp, hint))
    if tp is not None and tp == RV_FINGERPRINT['tp']:
        print('tp     = 0x%08X ⚠ magic 值——任务从未执行到使用 tp' % tp)
    if mcause is None:
        print('mcause 未读到——确认诊断脚本含 reg mcause（CSR 非内存映射）')
        return
    is_int = (mcause >> 31) & 1
    code = mcause & 0x7FF
    if is_int:
        name = {7:'Machine Timer（tick 正常响应）', 11:'Machine External（PLIC）'}.get(code)
        print('mcause = 0x%08X → 中断 code=%d %s' % (mcause, code, name or ''))
    elif code == 0:
        print('mcause = 0x%08X → 无异常记录' % mcause)
    else:
        print('mcause = 0x%08X → 异常 code=%d：%s' % (mcause, code, RV_EXC.get(code, '未知')))
        if code == 2:
            print('  → Illegal instruction 常见：软浮点 ABI 混入硬浮点目标')
        if code in (5, 7) and mtval is not None:
            if mtval < 0x100:
                print('  → mtval=0x%08X（空指针解引用）' % mtval)
            else:
                print('  → mtval=0x%08X（野指针或寄存器地址错）' % mtval)
    if mtval is not None:
        print('mtval  = 0x%08X' % mtval)
    print('（完整决策树：l0/fault-tree-riscv.md）')

# g_losTask 结构标签（两架构共用）
LOS_TASK_LABELS = ['runTask','newTask','losTaskLock','swtmrTaskID',
                   'taskCBArray','taskMaxNum','taskRecycleList','(gap)',
                   'taskScheduled','cyclesPerTick','oldTickTimerBase','(gap)',
                   'sysClock','sysTickTimer','sysTimerIsInit','(gap)']

def main():
    fp = sys.argv[1] if len(sys.argv) > 1 else '/mnt/c/Temp/diag.txt'
    los_addr = int(sys.argv[2], 16) if len(sys.argv) > 2 else None
    mem, pc, ipsr, msp, psp, lr, mcause, mepc, mtval, mstatus, sp, tp = parse(fp)

    is_riscv = mcause is not None or mepc is not None

    if is_riscv:
        print_riscv(mcause, mepc, mtval, mstatus, sp, tp)
    else:
        print('=== CPU 状态（ARM）===')
        print('PC   = 0x%08X' % (pc or 0))
        print('IPSR = 0x%02X (%s)' % (ipsr or 0, exc_name(ipsr)))
        print('MSP  = 0x%08X  PSP = 0x%08X' % (msp or 0, psp or 0))
        if lr:
            print('LR   = 0x%08X' % lr)
        if psp and msp and psp != msp:
            print('→ 使用 PSP (任务上下文，调度器已启动)')
        elif ipsr == 0:
            print('→ Thread 模式')

    if los_addr and los_addr in mem:
        print('\n=== 内核变量（两架构共用）===')
        sched_off = 8 * 4
        sched_val = mem.get(los_addr + sched_off)
        version_mismatch = sched_val is not None and sched_val > 1
        for i, label in enumerate(LOS_TASK_LABELS):
            addr = los_addr + i * 4
            if addr in mem:
                val = mem[addr]
                extra = ''
                if 'sysClock' in label and val:
                    extra = ' (%d MHz)' % (val // 1000000)
                if 'cyclesPerTick' in label and val:
                    extra = ' (%d)' % val
                if 'taskScheduled' in label:
                    extra = ' (%s)' % ('已启动' if val == 1 else '未启动' if val == 0 else '⚠ 异常值')
                print('  %-22s = 0x%08X%s' % (label, val, extra))
        if version_mismatch:
            print('  ⚠ taskScheduled=%d（非 0/1）——LiteOS-M 版本可能不匹配' % sched_val)
        run = mem.get(los_addr, 0)
        new = mem.get(los_addr + 4, 0)
        print('\n=== 任务调度 ===')
        print('runTask=0x%08X newTask=0x%08X %s' % (
            run, new, '⚠ 无切换' if run == new else '✓ 有切换'))

    if not is_riscv:
        print('\n=== SCB 故障寄存器（ARM）===')
        cfsr_val: Optional[int] = None
        for addr, name in [(0xE000ED28, 'CFSR'), (0xE000ED2C, 'HFSR'),
                            (0xE000ED30, 'DFSR'), (0xE000ED34, 'MMFAR'),
                            (0xE000ED38, 'BFAR')]:
            if addr in mem:
                val = mem[addr]
                extra = ''
                if name == 'HFSR':
                    if val & (1 << 30): extra += ' FORCED'
                    if val & (1 << 31): extra += ' VECTTBL'
                if name == 'CFSR':
                    cfsr_val = val
                    if val:
                        mmfsr = val & 0xFF
                        bfsr = (val >> 8) & 0xFF
                        ufsr = (val >> 16) & 0xFFFF
                        if mmfsr: extra += ' MMFSR=0x%02X' % mmfsr
                        if bfsr: extra += ' BFSR=0x%02X' % bfsr
                        if ufsr: extra += ' UFSR=0x%04X' % ufsr
                if name in ('MMFAR', 'BFAR'):
                    if name == 'MMFAR':
                        valid = cfsr_val is not None and (cfsr_val >> 7) & 1
                    else:
                        valid = cfsr_val is not None and (cfsr_val >> 15) & 1
                    if valid:
                        extra = (' (VALID：空指针)' if val == 0 else ' (VALID：可信地址)')
                    elif val:
                        extra = ' (invalid：VALID=0)'
                    else:
                        extra = ' (invalid：VALID=0)'
                print('  %-6s = 0x%08X%s' % (name, val, extra))

if __name__ == '__main__':
    main()
