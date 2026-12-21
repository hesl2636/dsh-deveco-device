#!/usr/bin/env python3
"""串口日志网页查看器（只用标准库）。

读取 serialhub.ps1 写出的 live.log，通过 SSE 推到浏览器；发送框把命令
写进 queue/*.cmd，由 serialhub 真正写串口，所以网页不需要占用 COM 口。

  python3 bin/uart_web.py --port 8765
  http://localhost:8765/
"""

import argparse
import codecs
import os
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

# 默认落 Public 公共目录（本机实测，可用 UART_HUB_DIR 环境变量覆盖）
HUB_DIR = os.environ.get("UART_HUB_DIR", "/mnt/c/Users/Public/uartlog")
LOG = os.path.join(HUB_DIR, "live.log")
QUEUE = os.path.join(HUB_DIR, "queue")
STATUS = os.path.join(HUB_DIR, "status.txt")
ANSI = re.compile(rb"\x1b\[[0-9;?]*[ -/]*[@-~]")

PAGE = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>UART 实时日志</title>
<style>
:root{--bg:#0f1116;--fg:#d6d9de;--dim:#6b7280;--acc:#5ad1a5;--warn:#e0b341;--err:#e06c75}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;height:100vh;display:flex;flex-direction:column}
header{display:flex;gap:10px;align-items:center;padding:8px 12px;background:#151922;border-bottom:1px solid #232833;flex-wrap:wrap}
#dot{width:9px;height:9px;border-radius:50%;background:var(--err);flex:0 0 auto}
#dot.on{background:var(--acc)}
#stat{color:var(--dim);font-size:12px}
button,label,input{font-family:inherit;font-size:12px}
button{background:#1e2430;color:var(--fg);border:1px solid #2c3444;border-radius:5px;padding:4px 10px;cursor:pointer}
button:hover{border-color:var(--acc);color:var(--acc)}
button.on{border-color:var(--acc);color:var(--acc)}
input[type=text]{background:#0b0d12;color:var(--fg);border:1px solid #2c3444;border-radius:5px;padding:4px 8px}
#filter{width:160px}
#pre{flex:1;overflow:auto;padding:8px 12px;white-space:pre-wrap;word-break:break-all;line-height:1.35}
#pre .m{color:#7c8798}
#pre .e{color:var(--err)}
#pre .w{color:var(--warn)}
#pre .g{color:var(--acc)}
footer{display:flex;gap:8px;padding:8px 12px;border-top:1px solid #232833;background:#151922}
#cmd{flex:1}
</style></head><body>
<header>
  <span id="dot"></span><span id="stat">连接中…</span>
  <button id="follow" class="on">跟随:开</button>
  <input id="filter" type="text" placeholder="过滤关键词">
  <button id="clear">清屏</button>
  <a href="/log"><button>下载日志</button></a>
  <button id="top">跳末尾</button>
</header>
<div id="pre"></div>
<footer><input id="cmd" type="text" placeholder="输入 msh 命令，回车发送（↑↓ 翻历史）"><button id="send">发送</button></footer>
<script>
const pre=document.getElementById('pre'), dot=document.getElementById('dot'),
      stat=document.getElementById('stat'), followBtn=document.getElementById('follow'),
      filterEl=document.getElementById('filter'), cmdEl=document.getElementById('cmd');
let follow=true, filter='', buf=[], es=null, drop=0, hist=[], hi=0;
const MAXLINES=4000;
followBtn.onclick=()=>{follow=!follow;followBtn.classList.toggle('on',follow);followBtn.textContent='跟随:'+(follow?'开':'关');if(follow)scrollEnd();};
document.getElementById('clear').onclick=()=>{pre.textContent='';buf=[];};
document.getElementById('top').onclick=scrollEnd;
filterEl.oninput=()=>{filter=filterEl.value.trim().toLowerCase();render();};
function scrollEnd(){pre.scrollTop=pre.scrollHeight;}
function lineClass(t){
  const l=t.toLowerCase();
  if(l.startsWith('[hub'))return 'm';
  if(/hardfault|cpu exception|panic|assert|\\berror\\b|\\[e\\]/.test(l))return 'e';
  if(/\\[w\\]|warn|timeout|fail/.test(l))return 'w';
  if(/backlight on|init success|ohos_systeminit|onforeground|onresume|ready/.test(l))return 'g';
  return '';
}
function render(){
  const frag=document.createDocumentFragment();
  for(const t of buf){
    if(filter&&!t.toLowerCase().includes(filter))continue;
    const d=document.createElement('div');
    const c=lineClass(t); if(c)d.className=c;
    d.textContent=t; frag.appendChild(d);
  }
  pre.textContent=''; pre.appendChild(frag);
  if(follow)scrollEnd();
}
function push(text){
  const parts=text.split('\\n');
  if(buf.length&&parts.length){buf[buf.length-1]+=parts.shift();}
  for(const p of parts)buf.push(p.replace(/\\r$/,''));
  if(buf.length>MAXLINES){drop+=buf.length-MAXLINES;buf=buf.slice(-MAXLINES);}
  render();
}
function connect(){
  es=new EventSource('/stream');
  es.onopen=()=>{dot.classList.add('on');};
  es.onerror=()=>{dot.classList.remove('on');stat.textContent='已断开，重连中…';};
  es.onmessage=e=>{push(e.data);};
  es.onclose=()=>{dot.classList.remove('on');};
}
connect();
setInterval(async()=>{
  try{const r=await fetch('/status');const t=await r.text();
    const o=Object.fromEntries(t.trim().split('\\n').map(l=>l.split('=')));
    stat.textContent=`${o.com||'?'} open=${o.open} rx=${o.bytes}B last=${o.lastrx} 行=${buf.length}${drop?' 丢弃='+drop:''}`;
  }catch(e){}
},2000);
async function send(){
  const v=cmdEl.value.trim(); if(!v)return;
  const r=await fetch('/send?cmd='+encodeURIComponent(v),{method:'POST'});
  if(!r.ok){alert('发送失败: '+await r.text());return;}
  if(hist[hist.length-1]!==v)hist.push(v); hi=hist.length;
  cmdEl.value='';
}
document.getElementById('send').onclick=send;
cmdEl.onkeydown=e=>{
  if(e.key==='Enter'){send();return;}
  if(e.key==='ArrowUp'){e.preventDefault();if(hi>0){hi--;cmdEl.value=hist[hi]||'';}return;}
  if(e.key==='ArrowDown'){e.preventDefault();if(hi<hist.length-1){hi++;cmdEl.value=hist[hi]||'';}else{hi=hist.length;cmdEl.value='';}return;}
};
cmdEl.focus();
</script></body></html>
"""


def read_tail(path, max_bytes=64 * 1024):
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            if size > max_bytes:
                f.seek(size - max_bytes)
                f.readline()
            return f.read()
    except OSError:
        return b""


def decode(raw):
    txt = ANSI.sub(b"", raw).replace(b"\r\n", b"\n")
    return txt.decode("utf-8", "replace")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 静音
        pass

    def _send(self, code, body, ctype="text/plain; charset=utf-8", extra=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/":
            return self._send(200, PAGE, "text/html; charset=utf-8")
        if u.path == "/status":
            try:
                with open(STATUS, "r", encoding="ascii", errors="replace") as f:
                    return self._send(200, f.read())
            except OSError:
                return self._send(200, "open=0\ncom=?\n")
        if u.path == "/log":
            try:
                with open(LOG, "rb") as f:
                    data = f.read()
            except OSError:
                data = b""
            return self._send(
                200, data, "application/octet-stream",
                {"Content-Disposition": 'attachment; filename="live.log"'},
            )
        if u.path == "/stream":
            return self._stream()
        return self._send(404, "not found")

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/send":
            qs = parse_qs(u.query)
            cmd = (qs.get("cmd") or [""])[0]
            cmd = cmd.strip()
            if not cmd:
                return self._send(400, "empty cmd")
            if len(cmd.encode()) > 1536:
                return self._send(400, "cmd too long")
            try:
                os.makedirs(QUEUE, exist_ok=True)
                tmp = os.path.join(QUEUE, ".w%d.tmp" % (time.time_ns() & 0xFFFFFF))
                with open(tmp, "wb") as f:
                    f.write(cmd.encode("utf-8", "replace"))
                os.replace(tmp, os.path.join(QUEUE, "c%d.cmd" % time.time_ns()))
            except OSError as e:
                return self._send(500, str(e))
            return self._send(200, "ok")
        return self._send(404, "not found")

    def _stream(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        dec = codecs.getincrementaldecoder("utf-8")("replace")
        pos = None
        ino = None
        last_ping = time.time()
        self.wfile.flush()
        try:
            with open(LOG, "rb") as f:
                pos = self._send_initial(f, dec)
                f.seek(pos)
                while True:
                    st = os.fstat(f.fileno())
                    if st.st_size < pos:  # 日志被轮转/截断，重来
                        f.seek(0)
                        pos = 0
                        dec = codecs.getincrementaldecoder("utf-8")("replace")
                        self._emit("[hub] log rotated, re-read\n")
                    chunk = f.read(65536)
                    if chunk:
                        pos = f.tell()
                        txt = dec.decode(ANSI.sub(b"", chunk))
                        if txt:
                            self._emit(txt)
                        continue
                    if time.time() - last_ping > 15:
                        last_ping = time.time()
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                    time.sleep(0.15)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return
        finally:
            try:
                self.wfile.close()
            except Exception:
                pass

    def _send_initial(self, f, dec):
        st = os.fstat(f.fileno())
        start = 0
        if st.st_size > 48 * 1024:
            f.seek(st.st_size - 48 * 1024)
            f.readline()
            start = f.tell()
        f.seek(start)
        head = f.read()
        txt = dec.decode(ANSI.sub(b"", head))
        if txt:
            self._emit(txt)
        return start + len(head)

    def _emit(self, txt):
        out = txt.replace("\r\n", "\n")
        data = "".join("data: " + ln + "\n" for ln in out.split("\n"))
        self.wfile.write((data + "\n").encode("utf-8"))
        self.wfile.flush()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    os.makedirs(QUEUE, exist_ok=True)
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print("serving http://%s:%d/  log=%s" % (a.host, a.port, LOG), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
