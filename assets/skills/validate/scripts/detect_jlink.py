#!/usr/bin/env python3
"""检测 JLink 环境并持久化到 flash_config.json。

用法: python3 detect_jlink.py [芯片名]
  芯片名: 缺省时从 out/ohos_config.json 的 board 字段读取

检测项:
  1. JLink.exe 路径（Windows 侧，cmd.exe where + glob fallback）
  2. JLINK_DEVICE / RAM_BASE / RAM_SIZE（从 JLink 设备数据库搜索）

检测结果写入 worktree 根目录 flash_config.json（已存在则更新 JLink 字段）。
"""
import json, os, sys, re, shlex, subprocess, glob

def run(cmd, **kw):
    try:
        r = subprocess.run(cmd, capture_output=True, timeout=kw.get('timeout', 5))
        return r.stdout.decode('utf-8', errors='replace').strip(), r.returncode == 0
    except Exception:
        return "", False

def get_chip():
    raw = None
    if len(sys.argv) > 1:
        raw = sys.argv[1]
    else:
        # 从 ohos_config.json 读 board
        cfg = os.path.join(os.getcwd(), "out", "ohos_config.json")
        if os.path.exists(cfg):
            try:
                with open(cfg) as f:
                    raw = json.load(f).get("board", "")
            except Exception:
                pass
    # chip 参与数据库搜索与正则拼接：统一白名单口径（与 tools/feedback.ts assertChip 一致）
    if raw and not re.match(r'^[A-Za-z0-9_-]+$', raw):
        print(f"错误: 芯片名 {raw!r} 含非法字符", file=sys.stderr)
        sys.exit(2)
    return raw or ""

def find_jlink_exe():
    """检测 JLink.exe 路径（Windows 侧）"""
    # 1. cmd.exe where（Windows PATH）
    out, ok = run(["cmd.exe", "/c", "where", "JLink.exe"])
    if ok and out:
        path = out.splitlines()[0].strip()
        wsl, _ = run(["wslpath", path])
        if wsl and os.path.isfile(wsl):
            return wsl
    # 2. glob fallback（标准安装路径）
    for pattern in [
        "/mnt/c/Program Files/SEGGER/JLink_*/JLink.exe",
        "/mnt/c/Program Files/SEGGER/JLink/JLink.exe",
        "/mnt/c/Program Files (x86)/SEGGER/JLink_*/JLink.exe",
    ]:
        matches = glob.glob(pattern)
        if matches and os.path.isfile(matches[0]):
            return matches[0]
    return ""

def get_username():
    out, _ = run(["cmd.exe", "/c", "echo", "%USERNAME%"])
    return out.strip()

def search_device_db(chip):
    """从 JLink 设备数据库搜索匹配的设备"""
    username = get_username()
    db_dir = f"/mnt/c/Users/{username}/AppData/Roaming/SEGGER/JLinkDevices"
    if not os.path.isdir(db_dir):
        return []
    import re
    # 提取搜索前缀（去掉末尾 x）
    prefix = re.sub(r'x$', '', chip, flags=re.IGNORECASE)
    matches = []
    for root, dirs, files in os.walk(db_dir):
        for f in files:
            if f != "JLinkDevices.xml":
                continue
            path = os.path.join(root, f)
            try:
                with open(path) as fh:
                    content = fh.read()
            except Exception:
                continue
            # 查找 ChipInfo 行
            for line in content.split("\n"):
                if "ChipInfo" not in line:
                    continue
                if prefix.lower() not in line.lower():
                    continue
                name = re.search(r'Name="([^"]*)"', line)
                ram_addr = re.search(r'WorkRAMAddr="([^"]*)"', line)
                ram_size = re.search(r'WorkRAMSize="([^"]*)"', line)
                if name:
                    matches.append({
                        "jlink_device": name.group(1),
                        "ram_base": ram_addr.group(1) if ram_addr else "",
                        "ram_size": ram_size.group(1) if ram_size else "",
                    })
    return matches

def update_config(fields):
    """更新 flash_config.json（解析失败的旧配置先备份 .bak，不静默丢弃）"""
    cfg_path = os.path.join(os.getcwd(), "flash_config.json")
    config = {}
    if os.path.exists(cfg_path):
        try:
            with open(cfg_path) as f:
                config = json.load(f)
        except Exception:
            bak = cfg_path + ".bak"
            try:
                os.replace(cfg_path, bak)
                print(f"警告: flash_config.json 解析失败，旧文件已备份到 {bak}", file=sys.stderr)
            except OSError:
                pass
    for k, v in fields.items():
        if v:
            config[k] = v
    with open(cfg_path, "w") as f:
        json.dump(config, f, indent=2, ensure_ascii=False)

def read_config():
    """从 flash_config.json 读取 JLink 字段，输出 eval 可用的赋值语句。

    值经 shlex.quote 转义：flash_config.json 可被外部写入（update_config 会把
    JLinkDevices.xml 解析结果写回），文档约定 eval $(...) 消费本输出——裸单引号
    包裹防不住 eval 的再分词/再解析（值含 '; rm -rf ~; ' 时单引号边界失效）。
    """
    cfg_path = os.path.join(os.getcwd(), "flash_config.json")
    if not os.path.exists(cfg_path):
        print("echo '✗ flash_config.json 不存在，请先执行 detect_jlink.py'")
        return
    with open(cfg_path) as f:
        config = json.load(f)
    for k in ['jlink_device', 'jlink_path', 'ram_base', 'ram_size']:
        v = config.get(k, '')
        print(f"export {k.upper()}={shlex.quote(str(v))}")

def main():
    if '--read' in sys.argv:
        read_config()
        return

    chip = get_chip()
    if not chip:
        print("✗ 无法确定芯片名，请作为参数传入: python3 detect_jlink.py <chip>")
        sys.exit(1)
    print(f"芯片名: {chip}")

    # 1. JLink.exe 路径
    jlink = find_jlink_exe()
    if jlink:
        print(f"✓ JLink.exe: {jlink}")
    else:
        print("✗ 未找到 JLink.exe，请在 Windows 侧搜索实际路径")

    # 2. 设备数据库搜索
    matches = search_device_db(chip)
    fields = {"jlink_path": jlink}
    if not matches:
        print("✗ 未在 JLink 设备数据库中找到匹配（可能是内置设备或未安装设备包）")
        print("  → question 问用户 JLINK_DEVICE")
    elif len(matches) == 1:
        m = matches[0]
        fields.update(m)
        print(f"✓ JLINK_DEVICE={m['jlink_device']}  RAM_BASE={m['ram_base']}  RAM_SIZE={m['ram_size']}")
    else:
        print(f"⚠ 多个匹配，question 问用户选择：")
        for m in matches:
            ram_kb = int(m['ram_size'], 16) // 1024 if m['ram_size'] else 0
            print(f"  - {m['jlink_device']} (RAM: {ram_kb}K)")

    # 3. 持久化
    update_config(fields)
    print("✓ 已写入 flash_config.json")

if __name__ == "__main__":
    main()
