/*
 * 基础输出（assets/debug）：十进制 / 十六进制转换，不走 printf。
 * 依赖 dbg_conf.h 的 DBG_PUTS 宏（串口 BoardUartPuts 或 RTT）。
 */
#include "dbg.h"

void DbgPuts(const char *s)
{
    if (s != 0) {
        DBG_PUTS(s);
    }
}

void DbgPutU32(uint32_t v)
{
    char buf[11];              /* 10 位十进制 + '\0' */
    int i = 10;

    buf[i] = '\0';
    do {
        buf[--i] = (char)('0' + (v % 10u));
        v /= 10u;
    } while (v != 0u);
    DbgPuts(&buf[i]);
}

void DbgPutHex(uint32_t v)
{
    static const char hex[] = "0123456789ABCDEF";
    char buf[9];               /* 8 位十六进制 + '\0' */
    int i;

    for (i = 7; i >= 0; i--) {
        buf[i] = hex[v & 0xFu];
        v >>= 4;
    }
    buf[8] = '\0';
    DbgPuts(buf);
}
