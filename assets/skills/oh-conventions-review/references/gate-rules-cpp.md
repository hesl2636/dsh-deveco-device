# 门禁规则 - C/C++

> 来源：蓝区规则集（黄区C语言门禁规则集_OAT_敏感词 - 20260126.xlsx）
> 共 545 条门禁编码规则（G.* + WordsTool + 度量类）

---

## 规则 R001 - WordsTool.52 CoreML

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R002 - WordsTool.282 不会更便宜了

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R003 - WordsTool.8 aidl

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R004 - G.STD.07-CPP 禁止使用std::string存储敏感信息

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-226 |

**修改建议**: 严禁使用string类存储敏感信息，关键字包括password、psw、pwd、passwd

### ❌ 错误示例

如下代码中，Foo函数中获取密码，保存到std::string变量password中，随后传递给VerifyPassword函数，在这个过程中，password实际上在内存中出现了两份。

```CPP
bool VerifyPassword(std::string password)
{
  ...
}
void Foo()
{
    std::string password = GetPassword();
    if (!VerifyPassword(password)) {
      ... // 错误处理
    }
    ...
}
```

---

## 规则 R005 - 所有#else、#elif、#endif和与之对应的#if、#ifdef、#ifndef预处理指令应出现在同一文件中【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.13 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-150 |

**修改建议**: 修改预处理指令在同一个文件中闭合。

### ✅ 正确示例

##### 场景1：#endif在另一个文件中
- 修复示例：

```cpp
// sample.h 开始
#if defined(__VXWORKS__)
#include "vx_config.h"
...
#endif // 符合：预处理指令在同一个文件中闭合
// sample.h 结束
```

### ❌ 错误示例

##### 场景1：#endif在另一个文件中
- 错误示例：

```cpp
// sample.h 开始
#if defined(__VXWORKS__)  // 未在相同文件中闭合该预处理块
#include "vx_config.h"

// 不符合：这里结束前，本应当有 #endif 与前面的 #if defined 形成闭合
// sample.h 结束
```

---

## 规则 R006 - 使用统一的大括号换行风格【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 建议通过格式化工具自动修复。

使用K&R风格或者Allman风格，并保持风格一致。

### ✅ 正确示例

##### 场景1：选择K&R风格，但是使用时没有保持风格一致
- 修复示例：选择并统一使用K&R风格。

```c
struct MyType {     // 符合：跟随语句放行末，前置1空格
    ...
};                  // 符合：右大括号后面紧跟分号

int Foo(int a)
{                   // 符合：函数左大括号独占一行，放行首
    if (a > 0) {    // 符合：左大括号跟随语句放行末，前置1空格
        ...
    } else {        // 符合：右大括号、"else"、以及后续的左大括号均在同一行
        ...
    }
    ...
}                   // 符合：右大括号独占一行
```

##### 场景2：选择Allman风格，但是使用时没有保持风格一致
- 修复示例：选择并统一使用Allman风格。

```c
struct MyType
{               // 符合：另起并独占一行
    ...
};
int Foo(int a)
{               // 符合：左大括另起并独占一行
    if (a > 0)
    {
        ...
    }
    else        // 符合：前后的左右大括号均独占一行，所以 'else' 也只能独占一行
    {
        ...
    }
    ...
}
```

### ❌ 错误示例

##### 场景1：选择K&R风格，但是使用时没有保持风格一致
- 错误示例：

```c
struct MyType       // 不符合
{
    ...
};

int Foo(int a) {    // 不符合
    if (a > 0)      // 不符合
    {
        ...
    } else          // 不符合
    {
        ...
    }
    ... }           // 不符合
```

##### 场景2：选择Allman风格，但是使用时没有保持风格一致
- 错误示例：

```c
struct MyType {     // 不符合
    ...
};

int Foo(int a) {    // 不符合
    if (a > 0)
    {
        ...
    } else {        // 不符合
        ...
    }
    ...
}
```

---

## 规则 R007 - WordsTool.252 独一无二

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R008 - 内存中的敏感信息使用完毕后立即清0

| 字段 | 内容 |
|------|------|
| **规则编号** | G.MEM.04 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-226 |

**修改建议**: 内存中的敏感信息使用完毕后立即清零，关键字包括password、psw、pwd、passwd

### ✅ 正确示例

如下代码示例中，为了防止信息泄露，应先清除包含敏感信息的动态内存（用'\0'字符填充空间），然后再释放它。

```c
char *secret = NULL;
/*
* 假设 secret 指向敏感信息，敏感信息的内容是长度小于SIZE_MAX个字符，
* 并且以null终止的字节字符串
*/
size_t size = strlen(secret);
char *newSecret = NULL;
newSecret = (char *)malloc(size + 1);
if (newSecret == NULL) {
    ... // 错误处理
} else {
    errno_t ret = strcpy_s(newSecret, size + 1, secret);
    ... // 处理 ret

    ... // 处理 newSecret...

    (void)memset_s(newSecret, size + 1, 0, size + 1);
    free(newSecret);
    newSecret = NULL;
}
```

### ❌ 错误示例

通常内存在释放前不需要清除内存数据，因为这样在运行时会增加额外开销，所以在这段内存被释放之后，之前的数据还是会保留在其中。如果这段内存中的数据包含敏感信息，则可能会意外泄露敏感信息。为了防止敏感信息泄露，必须先清除内存中的敏感信息，然后再释放。

在如下代码示例中，存储在所引用的动态内存中的敏感信息secret被复制到新动态分配的缓冲区newSecret，最终通过free()释放。因为释放前未清除这块内存数据，这块内存可能被重新分配到程序的另一部分，之前存储在newSecret中的敏感信息可能会无意中被泄露。

```C
char *secret = NULL;
/*
* 假设 secret 指向敏感信息，敏感信息的内容是长度小于SIZE_MAX个字符，
* 并且以null终止的字节字符串
*/
size_t size = strlen(secret);
char *newSecret = NULL;
newSecret = (char *)malloc(size + 1);
if (newSecret == NULL) {
    ... // 错误处理
} else {
    errno_t ret = strcpy_s(newSecret, size + 1, secret);
    ... // 处理 ret
    ... // 处理 newSecret...
    free(newSecret);
    newSecret = NULL;
}
...
```

---

## 规则 R009 - 禁止封装安全函数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.13 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 对安全函数做封装时，正确理解destMax的用法，不要用count替代destMax

### ❌ 错误示例

1.使用类似危险函数的接口封装安全函数，destMax与count参数使用相同参数

```C
void XXX_memcpy(void *dest, const void *src, size_t count)
{
  ...
  memcpy_s(dest, count, src, count);
  ...
}
```

2.使用函数简单封装安全函数，封装函数的接口入参类型与安全函数入参相同，但封装函数内调用安全函数时destMax与count参数使用相同参数。
```C
errno_t XXX_memcpy_s(void *dest, size_t destMax, const void *src, size_t count)
{
  ...
  memcpy_s(dest, count, src, count);
  ...
}
```

3.使用类似安全函数的名字的函数，但是参数与安全函数不同
```C
errno_t XXX_memcpy_s(void *dest, const void *src, size_t count)
{
  ...
}
```

4.将函数的名字命名为类似安全函数(函数名称内包含安全函数的名字），但实现为危险函数。
```C
errno_t XXX_memcpy_s(void *dest, size_t destmax, const void *src, size_t count)
{
  ...
  memcpy(dest, src, count);
  ...
}
```

5.用函数实现自定义不安全函数
```C
errno_t XXX_strncpy(char *dest, size_t destMax, const char *src)
{
  ...
}
```

---

## 规则 R010 - 用空格突出关键字和重要信息--类型转换【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 移除被强制转换的变量与类型之间多余的空格。

### ✅ 正确示例

##### 场景1：被强制转换的变量与类型之间存在空格
- 修复示例1：

```cpp
uint16_t number = ...
uint32_t newNumber = (uint32_t)number; // 符合
```

### ❌ 错误示例

##### 场景1：被强制转换的变量与类型之间存在空格
- 错误示例：

```cpp
uint16_t number = ...
uint32_t newNumber = (uint32_t) number; // 不符合：'(uint32_t)'和number之间存在空格
```

---

## 规则 R011 - WordsTool.231 一流

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R012 - G.EXP.38-CPP switch语句中至少有两个条件分支

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-187,1071,1076 |

**修改建议**: switch至少要有两个分支，单分支的情况可以改为if语句。

### ✅ 正确示例

如下的代码中，存在多个条件分支。

```cpp
switch (color) {
    case Color::RED:
        DoRedThing();
        break;
    case Color::GREEN:
        DoGreenThing();
        break;
    case Color::BLUE:
        DoBlueThing();
        break;
    default:
        DoDefault();
        break;
}
```

### ❌ 错误示例

如下代码中，条件分支少于两个。

```cpp
switch (color) {
    default:         // 不符合：switch是多余的
        DoDefault();
        break;
}
```

```cpp
switch (color) {
    case Color::RED:
    default:         // 不符合：switch是多余的
        DoDefault();
        break;
}
```

---

## 规则 R013 - WordsTool.190 V8

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R014 - WordsTool.222 最受欢迎

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R015 - WordsTool.109 Intellj

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R016 - WordsTool.130 low memory killer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R017 - G.EXP.35-CPP 使用nullptr作为空指针常量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1024 |

**修改建议**: 使用nullptr替换空指针常量。

### ✅ 正确示例

##### 场景1：使用定义为`((void*)0)`的`NULL`宏来表示空指针常量
- 修复示例：

```cpp
char* str = nullptr; // 符合

void(C::*pmf)() = &C::Fun;
if (pmf == nullptr) { // 符合
    ...
}
```

##### 场景2：使用常量`0`来表示空指针常量容易引起歧义。
- 修复示例：

```cpp
auto result = Find(id);
if (result == nullptr) { // 符合：Find() 返回的是“指针”
    ...
}
```
##### 场景3：使用常量`0`或定义常量`0`的`NULL`宏来表示空指针常量，导致调用的函数不符合预期。
- 修复示例：

```cpp
void F(int);
void F(int*);
F(nullptr);           // 符合： 调用 F(int*)
```

### ❌ 错误示例

##### 场景1：使用定义为`((void*)0)`的`NULL`宏来表示空指针常量
- 错误示例：

```cpp
#define NULL ((void*)0)

char* str = NULL; // 不符合：编译错误，void* 不能自动转换为 char*

void(C::*pmf)() = &C::Fun;
if (pmf == NULL) { // 不符合：编译错误，void* 不能自动转换为指向成员函数的指针
    ...
}
```

##### 场景2：使用常量`0`来表示空指针常量容易引起歧义。
- 错误示例：

```cpp
auto result = Find(id);
if (result == 0) { // 不符合：Find() 返回的是“指针”还是“整数”?
    ...
}
```
##### 场景3：使用常量`0`或定义常量`0`的`NULL`宏来表示空指针常量，导致调用的函数不符合预期。
- 错误示例：

```cpp
#define NULL (0)
void F(int);
void F(int*);
F(0);                 // 不符合： 调用 F(int)，而非 F(int*)
F(NULL);              // 不符合： 调用 F(int)，而非 F(int*)
```

---

## 规则 R018 - WordsTool.220 最高级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R019 - WordsTool.38 CarHvacManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R020 - 弱加密算法【C】

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1240 |

**修改建议**: 使用安全的加密函数

### ❌ 错误示例

使用了不安全的随机算法MD5、EVP_sha、xx_ecb、RSA_padding_add_XXX

```C
void weakEncryption_bad_01()
{
    char* ptr = xy_DES_C;
    // POTENTIAL FLAW:Insecure algorithm 'MD5' is called. It is recommended to use strong encryption algorithm.
    MD5(A, B, C);
    // POTENTIAL FLAW:Insecure algorithm 'EVP_sha' is called. It is recommended to use strong encryption algorithm.
    EVP_sha(xy_DES_C, y, z);
    // POTENTIAL FLAW:Insecure algorithm 'xx_ecb' is called. It is recommended to use strong encryption algorithm.
    xx_ecb(a, b, c);
    // POTENTIAL FLAW:Insecure algorithm 'RSA_padding_add_XXX' is called. It is recommended to use strong encryption
    // algorithm.
    RSA_padding_add_XXX(ptr, ptr);
}
```

---

## 规则 R021 - WordsTool.303 色情

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R022 - WordsTool.10 Android

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R023 - WordsTool.6 Activity

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R024 - WordsTool.117 Javap

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R025 - G.EXP.29-CPP 比较两个表达式时，左侧倾向于变化，右侧倾向于不变

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 将变量放在比较表达式左侧

### ✅ 正确示例

```cpp
if (value == MAX) {
    ...
}

if (value < MAX) {
    ...
}
```

---

## 规则 R026 - G.RES.05-CPP 当lambda会逃逸出函数外面时，禁止按引用捕获局部变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-562 |

**修改建议**: lambda 按值捕获局部变量。

### ✅ 正确示例

##### 场景1：lambda按引用捕获局部变量
- 修复示例：

```cpp
void Foo()
{
    int local = 0;
    // 符合：按值捕获 local, 在Process() 调用过程中，local 总是有效的
    threadPool.QueueWork([local] { Process(local); });
}
```

### ❌ 错误示例

##### 场景1：lambda按引用捕获局部变量
- 错误示例：

```cpp
void Foo()
{
    int local = 0;
    // 不符合：按引用捕获 local，当函数返回后，local 不再存在，因此 Process() 的行为未定义
    threadPool.QueueWork([&] { Process(local); });
}
```

---

## 规则 R027 - WordsTool.79 DropBox

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R028 - WordsTool.75 dex

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R029 - WordsTool.210 WTF

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R030 - 定义宏时，要使用完备的括号

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.02 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-783 |

**修改建议**: 函数式宏参数使用时添加括号

---

## 规则 R031 - WordsTool.83 EuiccCardController

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R032 - 含有变量自增或自减运算的表达式中禁止再次引用该变量【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.EXP.03 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-758 |

**修改建议**: 自增或自减运算提到表达式之外，单独放一行。

### ✅ 正确示例

##### 场景1：一个表达式中既有变量的递增或递减运算，也有此变量的其它运算
- 修复示例：将自增或自减运算单独放一行。

```cpp
x = b[i] + i;
i++;            // 符合： 单独一行

i--;            // 符合： 单独一行
x = Fun(i);     // 函数微重构
```

### ❌ 错误示例

##### 场景1：一个表达式中既有变量的递增或递减运算，也有此变量的其它运算
- 错误示例：

```cpp
x = b[i] + i++; // 不符合： b[i]运算跟 i++，先后顺序并不明确

Fun(i--, i);    // 不符合： 传递第2个参数时，不确定自减运算有没有发生
```

---

## 规则 R033 - WordsTool.173 SoudPool

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R034 - 指针类型"*"跟随变量或者函数名【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.10 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 修改`*`跟随变量名或者函数名。

### ✅ 正确示例

##### 场景1：指针类型*跟随类型
- 修复示例：

```cpp
int *p2;  // 符合: "*"跟随变量
struct Foo *CreateFoo(void); // 符合: "*"跟随函数名
```

##### 场景2：指针类型*左右都有空格或者都没有空格
- 修复示例：

```cpp
int *p3; // 符合
int *p4; // 符合
```

### ❌ 错误示例

##### 场景1：指针类型*跟随类型
- 错误示例：

```cpp
int* p2;  // 不符合
struct Foo* CreateFoo(void); // 不符合
```

##### 场景2：指针类型*左右都有空格或者都没有空格
- 错误示例：

```cpp
int*p3;   // 不符合："*"两边都没空格
int * p4; // 不符合："*"两边都有空格
```

---

## 规则 R035 - G.ERR.08-CPP 如果catch子句中不做任何操作，应添加注释说明原因

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-390 |

**修改建议**: 1. 如果是遗漏了catch中的操作，请添加。

2. 如果是有意的catch不做任何操作，应该添加注释说明原因。

### ✅ 正确示例

##### 场景1：这里的catch块没有任何内容。其他程序员很难判断是原作者的疏忽，还是有意什么也不做。
- 修复示例：添加注释以后，代码的意图变得明确。

```cpp
std::vector<double> results;
for (auto &data : dataSet) {
    try {
        double result = Process(data);
        results.push_back(result);
    } catch (const BadDataException &e) { // 符合：添加注释说明意图
        // 忽略错误的数据。虽然数据集没有被清理，但已有足够的好数据来计算最终结果
    }
}
```

### ❌ 错误示例

##### 场景1：这里的catch块没有任何内容。其他程序员很难判断是原作者的疏忽，还是有意什么也不做。
- 错误示例：

```cpp
std::vector<double> results;
for (auto &data : dataSet) {
    try {
        double result = Process(data);
        results.push_back(result);
    } catch (const BadDataException &e) { // 不符合：空的catch
    }
}
```

---

## 规则 R036 - 函数要简短--函数大小【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUD.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080,1124 |

**修改建议**: 函数不超过50行（非空非注释），可通过一些重构方法进行改进，修改方法如：


1. 拆分函数：将函数拆分成多个较小的函数，每个函数负责完成特定的任务。


2. 提取子函数：将函数中的一部分代码提取出来，封装成一个独立的子函数。这样可以减少主函数的代码行数，并且可以复用这个子函数。


3. 提取重复代码块：检查函数中是否有重复的代码块，如果有，可以将其提取出来，封装成一个独立的函数或者方法。


4. 使用设计模式：使用适当的设计模式可以帮助将复杂的函数拆分成更小的模块。

### ✅ 正确示例

##### 场景1：
- 修复示例1：
略

### ❌ 错误示例

##### 场景1：
- 错误示例：
略

---

## 规则 R037 - G.EXP.30-CPP 用括号明确表达式的操作顺序，避免过分依赖默认优先级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-783 |

**修改建议**: 添加括号明确表达式顺序。

### ✅ 正确示例

```cpp
if ((a & b) == 0) ...       // 符合：明确先进行逻辑位运算
x = (a & 0xFF) + b;         // 符合：明确先进行逻辑位运算
x = 1 << (2 + 3);           // 符合：明确先进行加法运算
x = (1 << 2) + 3;           // 符合：明确先进行移位运算
x = (a == b) ? a : (a – b); // 符合：使用括号提升可读性
```

对于常用、不易混淆优先级的表达式，不需要强制增加额外的括号。

```cpp
x = a + b + c;              // 符合：操作符相同，可以不加括号
x = Foo(a + b, c);          // 符合：逗号两边的表达式，不需要括号
if (a > b && c > d) ...     // 符合：逻辑表达式，根据子表达式的复杂情况选择是否加括号
```

### ❌ 错误示例

```cpp
if (a & b == 0) ...         // 不符合：涉及逻辑位运算，需要括号
x = a & 0xFF + b;           // 不符合：涉及逻辑位运算，需要括号
x = 1 << 2 + 3;             // 不符合：涉及移位运算，需要括号
x = a == b ? a : a – b;     // 不符合：操作符不同，建议括号
```

---

## 规则 R038 - 不安全函数[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-242 |

---

## 规则 R039 - G.ERR.06-CPP 禁止给函数加"throw"异常说明

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-477 |

**修改建议**: 用noexcept标记

### ✅ 正确示例

```cpp
void Foo()
{
    Bar(); // 不管Bar抛出什么异常，都可以继续抛出Foo
}
```

### ❌ 错误示例

```cpp
// warning: dynamic exception specifications are deprecated
void Foo() throw (AException, BException)
{
    // 万一Bar函数的行为变化了，抛出了除了AException和BException以外的其他异常，
    // 就会导致std::terminate而不是异常继续向上抛
    Bar();
}
```

---

## 规则 R040 - WordsTool.262 冠军

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R041 - 正确设置安全函数中的destMax参数--检查destMax和count参数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.12 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 正确设置memcpy_s、strcpy_s等函数的destMax和count参数。

### ❌ 错误示例

以下代码，destBuff跨越到不可访问内存，属于误用：

```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
memcpy_s(destBuff, 0x7fffffff, src, srcLen); // 不符合
```

destMax参数设置原则：

（为聚焦于说明destMax的用法，示例代码中省略了安全函数的返回值检查以及其他检查）

1. destBuff 为 char destBuff[BUFF_SIZE] 形式的局部变量的情况

1.1 使用时，destMax必须设置为 sizeof(destBuff) 或 BUFF_SIZE
【反例】
```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
...
memcpy_s(destBuff, 100, src, srcLen);       // 不符合
memcpy_s(destBuff, srcLen, src, srcLen);     // 不符合
```
【正例】
```c
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
char strDest[BUFF_SIZE];
...
memcpy_s(destBuff, sizeof(destBuff), src, srcLen);   // 符合
memcpy_s(destBuff, BUFF_SIZE, src, srcLen);           // 符合
sprintf_s(strDest, sizeof(strDest), "Hello, world"); // 符合
...
memset_s(strDest, BUFF_SIZE, 0, BUFF_SIZE);           // 符合
scanf_s("%s", strDest, sizeof(strDest));             // 符合
```
1.2 如果 destBuff 作为参数跨函数传递，必须将 destBuff 的实际大小作为参数进行传递

【反例】
```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, 100);   // 不符合
    ParseBuff2(destBuff);       // 不符合：必须增加destMax参数
    ...
}
int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, BUFF_SIZE, src, srcLen);         // 不符合
    memcpy_s(destBuff, sizeof(destBuff), src, srcLen); // 不符合
    memcpy_s(destBuff, 100, src, srcLen);               // 不符合
    memcpy_s(destBuff, srcLen, src, srcLen);           // 不符合
  ...
}
```

【正例】

```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, BUFF_SIZE); // 符合：传递BUFF_SIZE
    ...
}

int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, destMax, src, srcLen);   // 符合
    ...
}
```

---

## 规则 R042 - G.STD.17-CPP 禁止调用kill、TerminateProcess函数直接终止其他进程

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-459 |

**修改建议**: 禁止调用kill、TerminateProcess函数直接终止其他进程。

### ✅ 正确示例

正确的做法是通知对方进程停止，在等待一定时间内如果对方仍然未退出，再强行终止目标进程。

```C
if (isFatalStatus) {
    ...
    kill(pid, SIGUSR1); // 符合：目标进程将SIGUSR1定义为停止命令
    ...
    if (WaitForRemoteProcessExit() == TIME_OUT) {
        kill(pid, SIGKILL); // 目标进程在限定时间内仍然未退出，强行结束目标进程
    }
}
```

### ❌ 错误示例

```C
if (inFatalStatus) {
    ...
    kill(pid, SIGKILL);     // 不符合：直接调用kill强行结束目标进程
}
```

---

## 规则 R043 - WordsTool.27 Bionic

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R044 - G.STD.01-CPP 使用新的标准头文件

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 用C++标准头文件`<cxxx>`替换C标准头文件`<xxx.h>`。

举例如下

| C标准头文件 | C++标准头文件 |

| ------- | ------- |

| stdlib.h | cstdlib |

| time.h | ctime |

| math.h | cmath |

| stdio.h | cstdio |

| ... | ... |

### ✅ 正确示例

##### 场景1：在C++代码中使用C标准头文件
- 修复示例：

```cpp
#include <cstdlib>  // 符合：使用C++标准库头文件
```

### ❌ 错误示例

##### 场景1：在C++代码中使用C标准头文件
- 错误示例：

```cpp
#include <stdio.h>  // 不符合：使用C标准头文件
...
```

---

## 规则 R045 - WordsTool.119 JD-Eclipse

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R046 - WordsTool.113 Jad

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R047 - 循环必须安全退出【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CTL.03 |
| **问题级别** | 🟢 提示 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-570,571,835 |

**修改建议**: 确保循环能够正常退出，不出现死循环的情况。

### ✅ 正确示例

##### 场景1：循环变量没有被更新，导致循环无法终止
- 修复示例：循环变量i自增，确保循环能够正常退出

```cpp
void TestCaseGood01()
{
    int i = 0;
    int n = 10;
    while (i < n) {
        /* do something */
        i++; // 符合
    }
}
```

##### 场景2：循环控制变量的类型小于循环上限，可能导致整型回绕，造成死循环
- 修复示例：循环条件变量使用同类型

```cpp
void TestCaseGood02()
{
    unsigned int ui = 9999;
    // 符合：uc和ui使用相同类型
    for (unsigned int uc = 0; uc < ui; uc++) {
        ...
    }
}
```
##### 场景3：循环恒成立时，没有break或return语句，导致循环无法终止
- 修复示例：循环恒成立场景，有合适的break语句

```cpp
void TestCaseGood03()
{
    for (;;) {
        ...
        if (...) {
            break; // 符合
        }
    }
}
```

### ❌ 错误示例

##### 场景1：循环变量没有被更新，导致循环无法终止
- 错误示例：while循环中，循环变量i没有被更新

```cpp
void TestCaseBad01()
{
    int i = 0;
    int n = 10;
    // 不符合：while循环中，循环变量i没有被更新
    while (i < n) {
        /* do something */
    }
}
```

##### 场景2：循环控制变量的类型小于循环上限，可能导致整型回绕，造成死循环
- 错误示例：for循环条件uc<ui中，uc类型小于ui类型

```cpp
void TestCaseBad02()
{
    unsigned int ui = 9999;
    // 不符合：uc类型小于ui类型，uc递增的最大值也还是小于ui，导致死循环
    for (unsigned char uc = 0; uc < ui; uc++) {
        ...
    }
}
```
##### 场景3：循环恒成立时，没有break或return语句，导致循环无法终止
- 错误示例：

```cpp
void TestCaseBad03()
{
    // 不符合：循环无终止条件
    for (;;) {
        ...
    }
}
```

---

## 规则 R048 - 整型表达式比较或赋值为一种更大类型之前必须用这种更大类型对它进行求值【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INT.04 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-192,843 |

**修改建议**: 当组合表达式的运算结果赋值给比它更大类型，或者与比它更大类型进行运算时，应显式转换其中一个操作数为较大的类型。

### ✅ 正确示例

##### 场景1：算术运算（加法）表达式的值可能在结果被赋值给较大的数据类型之前溢出
- 修复示例：

```c
int OverflowBeforeIntegerWidenCombinationGoodCase01()
{
    uint64_t a = 0xffffffffU;
    uint64_t b = 1;
    uint64_t c = 2;
    /* POTENTIAL FLAW GOOD: 最佳做法是修改变量类型，保持表达式中的操作数类型一致 */
    uint64_t x = a + b + c;
    return 0;
}

int OverflowBeforeIntegerWidenCombinationGoodCase02()
{
    uint32_t a = 0xffffffffU;
    uint32_t b = 1;
    uint64_t c = 2;
    /* POTENTIAL FLAW GOOD: 将这个整数表达式中的一个操作数显式转换为较大的整数类型 */
    uint64_t y = (uint64_t)a + (uint64_t)b + c;
    return 0;
}
```

##### 场景2：算术运算（乘法）表达式的值可能在结果被赋值给较大的数据类型之前溢出
- 修复示例：
```c
int OverflowBeforeIntegerWidenGoodCase01(void)
{
    uint64_t a = 0x10000000;
    /* POTENTIAL FLAW GOOD: 最佳做法是修改变量类型，保持表达式中的操作数类型一致 */
    uint64_t b = a * 0xab;
    printf("b = %llX\n", b);
    return 0;
}

int OverflowBeforeIntegerWidenGoodCase02(void)
{
    uint32_t a = 0x10000000;
    /* POTENTIAL FLAW GOOD: uint32_t类型变量a乘法之前已经强转为uint64_t类型 */
    uint64_t b = (uint64_t)a * 0xab;
    printf("b = %llX\n", b);
    return 0;
}
 ```

##### 场景3：算术运算（乘法）表达式的值可能在结果与较大的数据类型比较之前溢出
- 修复示例：
```c
void OverflowBeforeIntegerWidenGoodCase03()
{
    uint64_t x = 2147483648;
    uint64_t y = 2;
    uint64_t z = 0;
    /* POTENTIAL FLAW GOOD: 最佳做法是修改变量类型，保持表达式中的操作数类型一致 */
    if ((x * y) < z) {
        x = 0;
        y = 0;
    }
}

void OverflowBeforeIntegerWidenGoodCase03()
{
    uint32_t x = 2147483648;
    uint32_t y = 2;
    uint64_t z = 0;
    /* POTENTIAL FLAW GOOD: 将这个整数表达式中的一个操作数显式转换为较大的整数类型 */
    if (((uint64_t)x * (uint64_t)y) < z) {
        x = 0;
        y = 0;
    }
}
 ```

### ❌ 错误示例

##### 场景1：算术运算（加法）表达式的值可能在结果被赋值给较大的数据类型之前溢出
- 错误示例：

```c
int OverflowBeforeIntegerWidenCombinationBadCase01()
{
    uint32_t a = 0xffffffffU;
    uint32_t b = 1;
    uint64_t c = 2;
    /* POTENTIAL FLAW: 表达式 a + b + c 等同于表达式 (a + b) + c ，计算组合表达式 (a + b) 时先发生整数回绕 */
    uint64_t x = a + b + c;
    return 0;
}
```

##### 场景2：算术运算（乘法）表达式的值可能在结果被赋值给较大的数据类型之前溢出
- 错误示例：

```c
int OverflowBeforeIntegerWidenBadCase07()
{
    uint32_t a = 0x10000000;
    /* POTENTIAL FLAW: uint32_t类型乘法赋值和uint64_t类型 */
    uint64_t b = a * 0xab;
    printf("b = %llX\n", b);
    return 0;
}
 ```

##### 场景3：算术运算（乘法）表达式的值可能在结果与较大的数据类型比较之前溢出
- 错误示例：

```c
// @scene 两个int型变量做乘法之后与longlong类型变量做<比较
void OverflowBeforeIntegerWidenBadCase03()
{
    uint32_t  x = 2147483648;
    uint32_t  y = 2;
    uint64_t z = 0;
    /* POTENTIAL FLAW: x * y 超过了目标平台的 unsigned 类型允许的最大值（2^32    1，即 4,294,967,295） */
    if ((x * y) < z) {
        x = 0;
        y = 0;
    }
}
 ```

---

## 规则 R049 - WordsTool.136 monkeyrunner

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R050 - 只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数--检查安全函数定义是否在安全函数库中【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.15 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要自定义安全函数。

### ✅ 正确示例

##### 场景1：自定义安全函数。
- 修复示例：不能自定义安全函数，只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数。

```c
略
```

### ❌ 错误示例

##### 场景1：自定义安全函数。
- 错误示例：

```c
// 不符合：自定义安全函数
void Memcpy_s(void *dest, unsigned int destMax, const void *src, unsigned int count)
{
    if (destMax == 0 || destMax > SECUREC_MEM_MAX_LEN) {
        return;
    }
    if (dest == NULL || src == NULL) {
        return;
    }
    if (count > destMax) {
        return;
    }
    if (dest == src) {
        return;
    }
    if (((uint32_t)dest > (uint32_t)src && (uint32_t)dest < (uint32_t)((uint8_t *)src + count)) ||
        ((uint32_t)src > (uint32_t)dest && (uint32_t)src < (uint32_t)((uint8_t *)dest + count))) {
        return;
    }
    memcpy(dest, src, count);
    return;
}
```

---

## 规则 R051 - WordsTool.258 领导者

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R052 - 禁止使用realloc()函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.09 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用realloc函数

### ✅ 正确示例

使用malloc()函数代替realloc()函数

```c
// 使用malloc()函数代替realloc()函数
char *newPtr = (char *)malloc(NEW_SIZE);
if (newPtr == NULL) {
  ... // 错误处理
}

errno_t ret = memcpy_s(newPtr, NEW_SIZE, oldPtr, oldSize);
... // 校验ret，确保安全函数执行成功

... // 返回前，释放oldPtr
```

### ❌ 错误示例

如下代码示例中，使用realloc不当导致内存泄漏。

代码中希望对ptr的空间进行扩充，当realloc()分配失败的时候，会返回NULL。但是参数中的ptr的内存是没有被释放的，如果直接将realloc()的返回值赋给ptr，那么ptr原来指向的内存就会丢失，造成内存泄漏

```C
// 当realloc()分配内存失败时会返回NULL，导致内存泄漏
char *ptr = (char *)realloc(ptr, NEW_SIZE);
if (ptr == NULL) {
  .. // 错误处理
}
```

---

## 规则 R053 - WordsTool.30 Build flavor

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R054 - WordsTool.176 STM

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R055 - G.FMT.14-CPP 指针类型"*"和引用类型"&"只跟随类型或变量名--指针类型

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: "*"和"&"按要求跟随类型或者名称。

### ✅ 正确示例

##### 场景1：选用的风格是跟随变量名或函数名，但是实际开发时跟随类型
- 修复示例：

```cpp
int *p2;                        // 符合："*"跟随变量名
struct Foo *CreateFoo(void);    // 符合: "*"跟随函数名
```

##### 场景2：选用的风格是跟随类型，但是实际开发时跟随变量名或函数名
- 修复示例：

```cpp
int i = 0;
int* p = &i;        // 符合："*"跟随类型
Foo* CreateFoo();   // 符合："*"跟随类型
```

##### 场景3：指针符号左右都有空格或者都没有空格
- 修复示例1：选用跟随变量名或函数名风格的规则并遵从。

```cpp
int *p3; // 符合
int *p4; // 符合
const char *const VERSION = "V100"; // 符合：向右跟随关键字（可选"*"两边都有空格的风格）
```

- 修复示例2：选用跟随类型风格的规则并遵从。

```cpp
int* p3; // 符合
int* p4; // 符合
const char* const VERSION = "V100"; // 符合：跟随类型（可选"*"两边都有空格的风格）
```

### ❌ 错误示例

##### 场景1：选用的风格是跟随变量名或函数名，但是实际开发时跟随类型
- 错误示例：

```cpp
int* p2;                        // 不符合
struct Foo* CreateFoo(void);    // 不符合
```

##### 场景2：选用的风格是跟随类型，但是实际开发时跟随变量名或函数名
- 错误示例：

```cpp
int i = 0;
int *p = &i;        // 不符合
Foo *CreateFoo();   // 不符合
```

##### 场景3：指针符号左右都有空格或者都没有空格
- 错误示例：

```cpp
int*p3;                             // 不符合：两边都没空格
int * p4;                           // 不符合：两边都有空格
const char*const VERSION = "V100";  // 不符合：两边都没空格
```

---

## 规则 R056 - WordsTool.277 免抽检

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R057 - G.ERR.02-CPP 抛异常时，抛对象本身，而不是指向对象的指针

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-401,755 |

**修改建议**: 抛出对象本身而非指针。

### ✅ 正确示例

##### 场景1：抛出对象的指针
- 修复示例：

```cpp
try {
    if (SomeFunction()) {
        throw SomeException("reason 1"); // 符合：抛出对象本身
    } else {
        throw SomeException("reason 2"); // 符合：抛出对象本身
    }
} catch (const SomeException& e) {
    ...                                  // 符合：这里可以确定不需要delete
}
```

### ❌ 错误示例

##### 场景1：抛出对象的指针
- 错误示例：

```cpp
static SomeException exc1("reason 1");

try {
    if (SomeFunction()) {
        throw &exc1;                         // 不符合：这是静态对象的指针，不应该delete
    } else {
        throw new SomeException("reason 2"); // 不符合：这是动态分配的，应该delete
    }
} catch (const SomeException* e) {
    delete e;                                // 不符合：这里不能确定是否需要delete
}
```

---

## 规则 R058 - WordsTool.115 Java Crash

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R059 - WordsTool.51 ConnectionServiceAdapter

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R060 - 禁止封装安全函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.13 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 对安全函数做封装时，正确理解destMax的用法，不要用count替代destMax

### ✅ 正确示例

##### 场景1：使用类似不安全函数的接口封装安全函数，destMax与count参数使用相同参数。
- 修复示例：禁止定义和使用不正确的封装或自实现安全函数，请使用安全函数。

```c
略
```

##### 场景2：使用函数简单封装安全函数，封装函数的接口入参类型与安全函数入参相同，但封装函数内调用安全函数时destMax与count参数使用相同参数。
- 修复示例：禁止定义和使用不正确的封装或自实现安全函数，请使用安全函数。

```c
略
```
##### 场景3：使用#define重命名安全函数并且destMax与count两个参数一致，导致安全函数失效的情况。
- 修复示例：禁止定义和使用不正确的封装或自实现安全函数，请使用安全函数。

```c
略
```
##### 场景4：使用类似安全函数接口的宏，重定义安全函数，destMax与count参数使用相同参数。
- 修复示例：禁止定义和使用不正确的封装或自实现安全函数，请使用安全函数。

```c
略
```

### ❌ 错误示例

##### 场景1：使用类似不安全函数的接口封装安全函数，destMax与count参数使用相同参数。
- 错误示例：

```c
void *XXX_memcpy(void *dest, const void *src, size_t count)
{
    ...
    memcpy_s(dest,  count,  src, count); // 不符合：destMax与count参数相同
    ...
}
```

##### 场景2：使用函数简单封装安全函数，封装函数的接口入参类型与安全函数入参相同，但封装函数内调用安全函数时destMax与count参数使用相同参数。
- 错误示例：

```c
errno_t XXX_memcpy_s(void *dest, size_t destMax, const void *src, size_t count)
{
    ...
    memcpy_s(dest,  count,  src, count); // 不符合：destMax与count参数相同
    ...
}
```
##### 场景3：使用#define重命名安全函数并且destMax与count两个参数一致，导致安全函数失效的情况。
- 错误示例：

```c
#define XXX_memcpy(dst, src, count) memcpy_s(dst, count, src, count) // 不符合：destMax与count参数相同
```
##### 场景4：使用类似安全函数接口的宏，重定义安全函数，destMax与count参数使用相同参数。
- 错误示例：

```c
#define XXX_memcpy_s(dst, destMax, src, count) memcpy_s(dst, count, src, count) // 不符合：destMax与count参数相同
```

---

## 规则 R061 - 禁止使用内存操作类不安全函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.21 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-242 |

**修改建议**: 使用安全函数替代危险函数。

### ✅ 正确示例

##### 场景1：使用不安全函数。
- 修复示例：  使用安全函数替代对应的不安全函数。

```c
void RiskyFuncGood(const char* src)
{
    char dest[16];
    // 符合：推荐使用安全函数，增加destMax参数，对目的缓冲区做保护
    errno_t ret = memcpy_s(dest, sizeof(dest), src, strlen(src));
    if (ret != EOK) {
        return;
    }
    ...
}
```

### ❌ 错误示例

##### 场景1：使用不安全函数。
- 错误示例：

```c
void RiskyFuncBad(const char* src)
{
    char dest[16];
    // 不符合：使用危险函数，目的缓冲区未做保护，若src的长度大于16，则会造成dest拷贝越界
    memcpy(dest, p, strlen(src));
}
```

---

## 规则 R062 - G.FMT.13-CPP case/default语句相对switch缩进一层

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 按要求进行缩进。

### ✅ 正确示例

```cpp
switch (var) {
    case CASE1:         // 符合：缩进
        DoSomething1(); // 符合：缩进
        break;
    case CASE2: {       // 符合：带大括号格式
        DoSomething2();
        break;
    }
    ...
    default:
        break;
}
```

### ❌ 错误示例

```cpp
switch (var) {
case CASE1:             // 不符合：case 未缩进
    DoSomething1();
    break;
...
default:                // 不符合：default 未缩进
    break;
}
```

---

## 规则 R063 - WordsTool.264 遥遥领先

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R064 - WordsTool.306 病毒

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R065 - WordsTool.227 最新科技

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R066 - 确保枚举常量映射到唯一值【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INT.09 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-462 |

**修改建议**: 1、不提供显式的整数赋值。

2、如果第一个枚举值不需要从0开始的话，只对第一个成员赋值，其它成员不提供显示的整数赋值。

3、如果枚举类型的多个成员确实需要分配相同的值，需要提供显式的整数赋值，并写一条注释，解释为什么这样做。

### ✅ 正确示例

##### 场景1：两个枚举常量为相同值
- 修复示例1：

```cpp
enum class LocalType1 { // 符合：枚举值从0开始，不提供显式的整数赋值
    LOCAL1_TYPE0,
    LOCAL1_TYPE1,
    LOCAL1_TYPE2,
    LOCAL1_TYPE3,
    LOCAL1_TYPE4,
    LOCAL1_TYPE5,
    LOCAL1_TYPE_END
};
```

- 修复示例2：

```cpp
enum class LocalType1 { // 符合：如果第一个枚举值不需要从0开始的话，只对第一个成员赋值，其它成员不提供显示的整数赋值
    LOCAL1_TYPE1 = 1,
    LOCAL1_TYPE2,
    LOCAL1_TYPE3,
    LOCAL1_TYPE4,
    LOCAL1_TYPE5,
    LOCAL1_TYPE_END
};
```

### ❌ 错误示例

##### 场景1：两个枚举常量为相同值
- 错误示例：

```cpp
enum class LocalType1 { // 不符合，LOCAL1_TYPE2和LOCAL1_TYPE5值相同，LOCAL1_TYPE3和LOCAL1_TYPE_END值相同
    LOCAL1_TYPE1 = 1,
    LOCAL1_TYPE2,
    LOCAL1_TYPE3,
    LOCAL1_TYPE4 = 1,
    LOCAL1_TYPE5,
    LOCAL1_TYPE_END
};
```

---

## 规则 R067 - G.FMT.14-CPP 指针类型"*"和引用类型"&"只跟随类型或变量名--引用类型

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 1. 确认选用的规则是跟随类型还是跟随变量名或函数名，根据确认结果修改。


2. 可通过格式化工具修复问题，可配置是**跟随类型**或**跟随变量名或函数名**。

### ✅ 正确示例

##### 场景1：选用的风格是`跟随变量名或函数名`，但是实际开发时`跟随类型`
- 修复示例：

```cpp
int &r;                         // 符合："&"跟随变量名
struct Foo &CreateFoo(void);    // 符合: "&"跟随函数名
```

##### 场景2：选用的风格是`跟随类型`，但是实际开发时`跟随变量名或函数名`
- 修复示例：

```cpp
int& r = i;         // 符合："&"跟随类型
int&& rr = i + 10;  // 符合："&"跟随类型
int*& rp = p;       // 符合："&"跟随类型
Foo& GetFoo();      // 符合："&"跟随类型
```
##### 场景3：引用符号左右都有空格或者都没有空格
- 修复示例1：选用**跟随变量名或函数名**风格的规则并遵从。

```cpp
int &r1; // 符合
int &r2; // 符合
```
- 修复示例2：选用**跟随类型**风格的规则并遵从。

```cpp
int& r1; // 符合
int& r2; // 符合
```

### ❌ 错误示例

##### 场景1：选用的风格是`跟随变量名或函数名`，但是实际开发时`跟随类型`
- 错误示例：

```cpp
int& r;                         // 不符合
struct Foo& CreateFoo(void);    // 不符合
```

##### 场景2：选用的风格是`跟随类型`，但是实际开发时`跟随变量名或函数名`
- 错误示例：

```cpp
int &r = i;         // 不符合
int &&rr = i + 10;  // 不符合
int *&rp = p;       // 不符合
Foo &GetFoo();      // 不符合
```
##### 场景3：引用符号左右都有空格或者都没有空格
- 错误示例：
```cpp
int&r1;   // 不符合：两边都没空格
int & r2; // 不符合：两边都有空格
```

---

## 规则 R068 - WordsTool.152 WordsTool.1PKEraserTool

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R069 - WordsTool.232 国家级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R070 - 定义宏时，要使用完备的括号【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.02 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-783 |

**修改建议**: 在宏定义中加上括号，如：

```c

#define SQUARE(x) x * x // 不符合

```

改为

```c

#define SQUARE(x) ((x) * (x)) // 符合

```

### ✅ 正确示例

##### 场景1：宏参数未添加括号
- 修复示例：

```cpp
#define MAX_OF(x, y) (x) > (y) ? (x) : (y)  // 符合
```

##### 场景2：宏参数在赋值语句中未添加括号
- 修复示例：
```cpp
#define UPDATE_VALUE(value, a, b) (value = (a) + (b))   // 符合：a, b 需要括号；而 value 可以不加括号
```
##### 场景3：宏定义中的负数未添加括号
- 修复示例：
```cpp
#define ANOTHER_CONST (-1)  // 符合: 负数需要使用括号
```

### ❌ 错误示例

##### 场景1：宏参数未添加括号
- 错误示例：

```cpp
#define MAX_OF(x, y)  x > y ? x : y         // 不符合
```

##### 场景2：宏参数在赋值语句中未添加括号
- 错误示例：
```cpp
#define UPDATE_VALUE(value, a, b) value = a + b         // 不符合
```
##### 场景3：宏定义中的负数未添加括号
- 错误示例：
```cpp
#define ANOTHER_CONST -1    // 不符合
```

---

## 规则 R071 - WordsTool.249 首次

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R072 - WordsTool.141 MyScript

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R073 - 指向资源句柄或描述符的变量，在资源释放后立即赋予新值【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.VAR.05 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-416 |

**修改建议**: 对于局部变量，调用closesocket、free、close、delete等函数释放资源后，需要重新赋值后再继续使用；对于全局变量，释放后在函数结束前需要被重新赋值

### ✅ 正确示例

##### 场景1：单个函数内，使用被释放的资源（指针）
- 修复示例1：应确保局部变量资源释放后，其无效值不被再次使用。

```c
void UseP(int32_t *p);

void GoodCase01(int32_t coreNum)
{
    int32_t *intP = (int32_t *)malloc(coreNum * sizeof(int32_t));
    if (intP == NULL) {
        return;
    }
    ...
    free(intP);
    // 符合: 指针指向的资源被释放后，不再使用
}
```

- 修复示例2：应确保局部变量资源释放后，其无效值不被再次使用。如果还需使用，请在使用前重新赋值。

```c
void UseP(int32_t *p);

void GoodCase01(int32_t coreNum)
{
    int32_t *intP = (int32_t *)malloc(coreNum * sizeof(int32_t));
     if (intP == NULL) {
        return;
    }
    ...
    free(intP);
    // 符合: 指针指向的资源被释放后，立即赋空
    intP = NULL;
    ...
    if (intP != NULL) {
        UseP(intP); // 指针使用前保证非空
    }
}
```
##### 场景2：单个函数内，使用被释放的资源（socket描述符）
- 修复示例1：应确保局部变量资源释放后，其无效值不被再次使用。

```c
void UseSocket(SOCKET s);

void GoodCase02()
{
    SOCKET s = INVALID_SOCKET;
    ... // 创建并使用套接字
    closesocket(s);
    // 符合: 套接字关闭后，不再使用
}
```
- 修复示例2：应确保局部变量资源释放后，其无效值不被再次使用。如果还需使用，请在使用前重新赋值。

```c
void UseSocket(SOCKET s);

void GoodCase02()
{
    SOCKET s = INVALID_SOCKET;
    ... // 创建并使用套接字
    closesocket(s);
    // 符合: 还需要再次使用套接字，需要重新创建和初始化套接字
    s = INVALID_SOCKET;
    ... // 重新创建套接字
    UseSocket(s);
}
```
##### 场景3：全局性的资源（指针）被释放后未重新赋值
- 修复示例1：全局变量的资源句柄或描述符被释放后应该立即重新赋值。

```c
int32_t *g_intP;

void GoodCase03()
{
    if (g_intP == NULL) {
        return;
    }
    ...
    free(g_intP);
    // 符合: 全局变量指向的资源被释放后，立即被赋空
    g_intP = NULL;
}
```
##### 场景4：全局性的资源（socket描述符）被释放后未重新赋值
- 修复示例1：全局变量的资源句柄或描述符被释放后应该立即重新赋值。

```c
SOCKET g_socket = INVALID_SOCKET;

void GoodCase04()
{
    ... // 创建并使用套接字
    closesocket(g_socket);
    // 符合: 全局变量指向的资源被释放后，立即重新赋值。
    g_socket = INVALID_SOCKET;
    ... // 重新创建套接字
}
```

### ❌ 错误示例

##### 场景1：单个函数内，使用被释放的资源（指针）
- 错误示例：

```c
void UseP(int32_t *p);

void BadCase01(int32_t coreNum)
{
    int32_t *intP = (int32_t *)malloc(coreNum * sizeof(int32_t));
    if (intP == NULL) {
        return;
    }
    ...
    free(intP);
    // 不符合: 指针指向的资源被释放后，指针没有被重新赋值，直接使用
    UseP(intP);
}
```

##### 场景2：单个函数内，使用被释放的资源（socket描述符）
- 错误示例：

```c
void UseSocket(SOCKET s);

void BadCase02()
{
    SOCKET s = INVALID_SOCKET;
    ... // 创建并使用套接字
    closesocket(s);
    // 不符合: 使用已关闭的套接字
    UseSocket(s);
}
```
##### 场景3：全局性的资源（指针）被释放后未重新赋值
- 错误示例：

```c
int32_t *g_intP;

void BadCase03()
{
    if (g_intP == NULL) {
        return;
    }
    ...
    // 不符合: 全局变量指向的资源被释放后未重新赋值
    free(g_intP);
}
```
##### 场景4：全局性的资源（socket描述符）被释放后未重新赋值
- 错误示例：

```c
SOCKET g_socket = INVALID_SOCKET;

void BadCase04()
{
    ... // 创建并使用套接字
    // 不符合: 全局变量指向的资源被释放后未重新赋值
    closesocket(g_socket);
}
```

---

## 规则 R074 - WordsTool.224 最高搭载

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R075 - WordsTool.185 traceview

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R076 - G.CLS.05-CPP 移动构造函数和移动赋值操作符应该同时声明

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 同时声明移动构造函数和移动赋值操作符，包括自定义实现、`=default`和`=delete`。

### ✅ 正确示例

##### 场景1：只声明了移动构造函数，没有声明移动赋值操作符
- 修复示例1：有些情况下，移动构造函数和移动赋值操作符以`相同的方式`来进行处理

```cpp
// 符合
class Foo {
public:
    ...
    Foo(Foo&& other) noexcept;
    Foo& operator=(Foo&& other) noexcept;
    ...
};
```

- 修复示例2：有些情况下，移动构造函数和移动赋值操作符以`不同的方式`来进行处理

```cpp
// 符合：移动构造函数和移动赋值操作符同时声明
class Foo {
public:
    ...
    // 如果编译器不能隐式生成移动赋值操作符，可以只实现移动构造函数，并将移动赋值操作符显式定义为`=delete`
    Foo(Foo&& other) noexcept;
    Foo& operator=(Foo&&) = delete;
    ...
};
```

### ❌ 错误示例

##### 场景1：只声明了移动构造函数，没有声明移动赋值操作符
- 错误示例：

```cpp
// 不符合：只声明了移动构造函数，没有声明移动赋值操作符
class Foo {
public:
    ...
    Foo(Foo&& other) noexcept;
    ...
};
```

---

## 规则 R077 - WordsTool.165 ReleaseAndSwap

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R078 - WordsTool.139 multidex

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R079 - WordsTool.261 之王

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R080 - 禁止把带副作用的表达式作为参数传递给函数式宏【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.04 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 不要将带副作用的表达式作为宏的参数。

### ✅ 正确示例

##### 场景1：递增表达式作为宏参数
- 修复示例：

```cpp
#define ADD_TWICE(x, y) ((x) + ((x) + (y)) + (y))

int Fun(int a, int b)
{
    a++;
    return ADD_TWICE(a, b); // 符合
}
```

##### 场景2：递减表达式作为宏参数
- 修复示例：

```cpp
#define SQUARE(a) ((a) * (a))

int Fun(int a)
{
    a--;
    return SQUARE(a); // 符合
}
```

### ❌ 错误示例

##### 场景1：递增表达式作为宏参数
- 错误示例：

```cpp
#define ADD_TWICE(x, y) ((x) + ((x) + (y)) + (y))

int Fun(int a, int b)
{
    return ADD_TWICE(a++, b); // 不符合：a++有副作用
}
```

##### 场景2：递减表达式作为宏参数
- 错误示例：

```cpp
#define SQUARE(a) ((a) * (a))

int Fun(int a)
{
    return SQUARE(a--); // 不符合：a--有副作用
}
```

---

## 规则 R081 - WordsTool.256 领袖品牌

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R082 - WordsTool.195 VMS

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R083 - WordsTool.4 AAudio

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R084 - G.FMT.05-CPP 行宽不超过120个字符

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 在合适的位置换行。

---

## 规则 R085 - WordsTool.217 最快

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R086 - 只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数--检查安全函数定义是否在安全函数库中

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.15 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要自定义安全函数。

### ❌ 错误示例

在下面的拷贝安全函数实现中，由于不恰当的进行了类转换，因此缺乏在64位系统上的可移植性，同时，该函数的返回值也不兼容C11标准中的安全拷贝函数memcpy_s。

```C
#define SECUREC_MEM_MAX_LEN (0x7fffffffUL)
void MemcpySafe(void *dest, unsigned int destMax, const void *src, unsigned int count)
{
  if (destMax == 0 || destMax > SECUREC_MEM_MAX_LEN ) {
    return;
 }
  if (dest == NULL || src == NULL) {
    return;
 }
  if (count > destMax) {
    return;
 }
  if (dest == src) {
    return;
 }
  if (((uint32_t)dest > (uint32_t)src &&
    (uint32_t)dest < (uint32_t)(void *)((uint8_t *)src + count)) ||
   ((uint32_t)src > (uint32_t)dest &&
    (uint32_t)src < (uint32_t)(void *)((uint8_t *)dest + count))) {
    return;
 }
  memcpy(dest, src, count);
}
```

---

## 规则 R087 - 断言必须使用宏定义，且只能在调试版本中生效【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 断言必须使用宏定义，且只能在调试版本中生效。

### ✅ 正确示例

##### 场景1：使用自定义断言宏时，在发布版本中使用打印替换断言。
- 修复示例：使用自定义断言宏时，在发布版本中不能使用打印。

```cpp
#ifdef DEBUG
#define ASSERT(f)  assert(f)
#else
#define ASSERT(f)  ((void)0)    // 符合
#endif
```

##### 场景2：在代码中直接使用assert()。
- 修复示例：在代码中不应直接使用assert()，应该使用自定义断言宏。
```cpp
// 例如以下宏定义
#ifdef DEBUG
#define ASSERT(f)  assert(f)
#else
#define ASSERT(f)  ((void)0)
#endif

int Foo(int *array, size_t size)
{
    ASSERT(array != NULL);  // 符合
    ...
}
```

### ❌ 错误示例

##### 场景1：使用自定义断言宏时，在发布版本中使用打印替换断言。
- 错误示例：在发布版本中使用打印替换断言，生成了实际代码，是不正确的设计。

```C
#ifdef DEBUG
#define ASSERT(f)  assert(f)
#else
#define ASSERT(f)  do { \
    if (!(f)) { \
        printf("Error in function=%s, Line=%d\n", __FUNCTION__, __LINE__); \    // 不符合
    } \
} while (0)
#endif
```

##### 场景2：在代码中直接使用assert()。
- 错误示例：
```C
int Foo(int *array, size_t size)
{
    assert(array != NULL);  // 不符合
    ...
}
```

---

## 规则 R088 - WordsTool.279 机关推荐

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R089 - WordsTool.33 canvasViewDidBeginUsingTool

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R090 - WordsTool.291 真皮

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R091 - WordsTool.312 地震

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R092 - WordsTool.21 AudioFocus

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R093 - WordsTool.24 BarringActive

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R094 - G.FMT.06-CPP 换行时将操作符留在行末，新行缩进一层或进行同类对齐--数据初始化换行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求进行对齐。

### ✅ 正确示例

##### 场景1：数组初始化时同一层级没有缩进对齐
- 修复示例：

```cpp
int a[][2] = {
    {1, 2},        // {1, 2}和 {3, 4}、{5, 6}是同一层级
    {3, 4},        // 符合：同一层级缩进对齐
    {5, 6}         // 符合：同一层级缩进对齐
};
```

##### 场景2：数组初始化时嵌套层级相对上一层级未缩进4空格
- 修复示例：

```cpp
int a[][2] = {
    {1, 2},    // 符合：相对上一层级缩进4空格
    {3, 4},
    {5, 6}
};
```

### ❌ 错误示例

##### 场景1：数组初始化时同一层级没有缩进对齐
- 错误示例：

```cpp
int a[][2] = {
    {1, 2},        // {1, 2}和 {3, 4}、{5, 6}是同一层级
        {3, 4},    // 不符合：同一层级没有缩进对齐
            {5, 6} // 不符合：同一层级没有缩进对齐
};
```

##### 场景2：数组初始化时嵌套层级相对上一层级未缩进4空格
- 错误示例：

```cpp
int a[][2] = {
{1, 2},        // 不符合：相对上一层级未缩进4空格
{3, 4},
{5, 6}
};
```

---

## 规则 R095 - WordsTool.140 MYFITNESSPAL

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R096 - WordsTool.101 HWC

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R097 - WordsTool.205 libomp

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R098 - WordsTool.99 HoldAndAnswer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R099 - WordsTool.153 places

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R100 - 禁止用断言检测程序在运行期间可能导致的错误，可能发生的错误要用错误处理代码来处理

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 不要在发布版本上使用assert检查程序运行过程中发生的错误。

### ✅ 正确示例

下面代码演示了如何重构上面的错误代码

```C
FILE *fp = fopen(path, "r");
if (fp == NULL) {
    ... // 错误处理
}
char *str = (char *)malloc(MAX_LINE);
if (str == NULL) {
    ... // 错误处理
}
ReadLine(fp, str);
char *p = strstr(str, "age=");
if (p == NULL) {
    ... // 错误处理
}
char *end = NULL;
long age = strtol(p + 4, &end, 10);
if (age <= 0) {
    ... // 错误处理
}
```

### ❌ 错误示例

以下代码的所有ASSERT的用法都是错误的。例如，错误的使用ASSERT宏来验证内存分配是否成功，因为内存的可用性取决于系统的整体状态，并且在程序运行的任何时候都可能耗尽，所以必须以具有韧性的方式来妥善处理并将程序从内存耗尽中恢复。因此，使用ASSERT宏来验证内存分配是否成功将是不合适的，因为这样做可能导致进程突然终止，从而开启了拒绝服务攻击的可能性。

```C
FILE *fp = fopen(path, "r");
ASSERT(fp != NULL);  // 不符合：文件有可能打开失败
char *str = (char *)malloc(MAX_LINE);
ASSERT(str != NULL); // 不符合：内存有可能分配失败
ReadLine(fp, str);
char *p = strstr(str, "age="");
ASSERT(p != NULL);  // 不符合：文件中不一定存在该字符串
char *end = NULL;
long age = strtol(p + 4, &end, 10);
ASSERT(age > 0);   // 不符合：文件内容不一定符合预期
```

---

## 规则 R101 - WordsTool.171 SmsManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R102 - WordsTool.110 Intent

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R103 - WordsTool.63 CXCallUpdate

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R104 - WordsTool.254 金牌

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R105 - WordsTool.7 adb

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R106 - 用空格突出关键字和重要信息--二元表达式【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 二元操作符左右两边需要有一个空格，请补齐。


建议通过格式化工具自动修复。

### ✅ 正确示例

##### 场景1：二元操作符至少一边没加空格
- 修复示例1：二元操作符两边加上空格

```cpp
c = a + b;      // 符合
```

### ❌ 错误示例

##### 场景1：二元操作符至少一边没加空格
- 错误示例：

```cpp
c = a+b;        // 不符合：'+' 左右没有空格
c = a +b;       // 不符合：'+' 右边没有空格
c = a+ b;       // 不符合：'+' 左边没有空格
```

---

## 规则 R107 - G.ERR.07-CPP 在构造函数的函数级try-catch的catch块内，不能使用基类以及成员变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 在构造函数的函数级try-catch的catch块内，不要使用基类以及成员变量。

### ✅ 正确示例

##### 场景1：构造函数的函数级try-catch的catch块内使用成员变量
- 修复示例：虽然基类和成员都不能访问，但参数还是可以访问的

```cpp
class Bar {
    int y;
    Evil evil;
public:
    Bar(int newX, int newY) try : Foo(newX), y(newY), evil(666) {
        ...
    } catch (...) {
        // 符合：可以访问函数参数
        Log("Error happened when constructing Bar with", newX, "and", newY);
        throw;
    }
};
```

### ❌ 错误示例

##### 场景1：构造函数的函数级try-catch的catch块内使用成员变量
- 错误示例：

```cpp
class Evil {
public:
    Evil(int n)
    {
       throw SomeException();
    }
};

class Foo {
protected:
    int x;
public:
    Foo(int newX) : x(newX)
    {
    }
};

class Bar : public Foo {
    int y;
    Evil evil;
public:
    Bar(int newX, int newY)
    try : Foo(newX), y(newY), evil(666) {
        ...
    } catch (...) {
        Use(x);     // 不符合：x已经被破坏
        Use(y);     // 不符合：y已经被破坏
        Use(evil);  // 不符合：evil还没完成构造
        throw;
    }
};
```

---

## 规则 R108 - WordsTool.230 TOP.1

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R109 - WordsTool.146 NuPlayer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R110 - G.EXP.26-CPP 整型表达式比较或赋值为一种更大类型之前必须用这种更大类型对它进行求值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-190 |

**修改建议**: 当组合表达式的运算结果赋值给比它更大类型，或者与比它更大类型进行运算时，应显式转换其中一个操作数为较大的类型。

### ✅ 正确示例

如下的一种解决方案，是显式转换变量 a 和 b 的类型为  uint64_t 类型：

```C
uint32_t a = 0xffffffffU;
uint32_t b = 1;
uint64_t c = 2;
uint64_t x = static_cast<uint64_t>(a) + static_cast<uint64_t>(b) + c;
uint64_t y = (static_cast<uint64_t>(a) + static_cast<uint64_t>(b)) + c;
uint64_t z = static_cast<uint64_t>(a) + c + static_cast<uint64_t>(b);
uint64_t t = static_cast<uint64_t>(a) + (static_cast<uint64_t>(b) + c);
uint64_t m = static_cast<uint64_t>(a) + static_cast<uint64_t>(b) * c;
```

最佳做法是修改变量 a 和 b 的类型为  uint64_t 类型，保持表达式中的操作数类型一致（如果表达式的数值不可信，应先校验其范围防止无符号整数回绕）。
```C
uint64_t a = 0xffffffffU;
uint64_t b = 1;
uint64_t c = 2;
uint64_t x = a + b + c;
uint64_t y = a + c + b;
uint64_t z = a + (b + c);
uint64_t t = a + b * c;
```

### ❌ 错误示例

在以二进制补码表示整数的系统中：

- 表达式  a + b + c 等同于表达式  (a + b) + c ，计算组合表达式  (a + b) 时先发生整数回绕，其结果为0，再与c相加后得到 x 的值为2。

- 表达式  static_cast<uint64_t>(a + b) + c ，计算组合表达式 (a + b) 时先发生整数回绕，其结果为0，然后再转换  uint64_t 类型并与 c 相加后得到 y 的值为2

- 表达式  a + c + b 等同于表达式  (a + c) + b ，与前面表达式不同点在于，计算 a + c 时发生了隐式类型转换，将 a 隐式提升到了  uint64_t 类型后在进行计算，因此最后 z 的值是正确的，但是该代码依赖表达式计算顺序，不利于维护和阅读，应禁止使用该技巧。类似的，t 和 m 的值虽然正确，但是依赖表达式优先级，应禁止使用该技巧。

```C
uint32_t a = 0xffffffffU;
uint32_t b = 1;
uint64_t c = 2;
uint64_t x = a + b + c;             // 结果非预期, x的值为2
uint64_t y = static_cast<uint64_t>(a + b) + c;   // 结果非预期, y的值为2
uint64_t z = a + c + b;             // 结果正确，但是依赖表达式顺序，禁止使用该技巧
uint64_t t = a + (b + c);            // 结果正确，但是依赖表达式优先级，禁止使用该技巧
uint64_t m = a + b * c;             // 结果正确，但是依赖表达式优先级，禁止使用该技巧
```

---

## 规则 R111 - 头文件的扩展名只使用.h，不使用非习惯用法的扩展名，如.inc【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INC.02 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: 修改头文件扩展名为.h。

### ✅ 正确示例

##### 场景1：头文件扩展名为.inc
- 修复示例：

```c
// sample.h 开始
// 符合

// sample.h 结束
```

### ❌ 错误示例

##### 场景1：头文件扩展名为.inc
- 错误示例：头文件扩展名为.inc

```c
// sample.inc 开始
// 不符合

// sample.inc 结束
```

---

## 规则 R112 - WordsTool.238 极品

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R113 - WordsTool.188 UsbManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R114 - G.RES.10-CPP 使用std::make_shared 而不是new 创建std::shared_ptr

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 使用`make_shared`创建`shared_ptr`。

### ✅ 正确示例

##### 场景1：使用std::shared_ptr
- 修复示例：

```cpp
void Foo()
{
    std::unique_ptr<int> p1 = std::make_shared<int>(); // 符合
}

std::unique_ptr<Base> GetPointer()
{
    return std::make_shared<Base>(); // 符合
}
```

### ❌ 错误示例

##### 场景1：使用std::shared_ptr
- 错误示例：

```cpp
void Foo()
{
    std::unique_ptr<int> p1 = std::shared_ptr<int>(new int());  // 不符合
}

std::shared_ptr<Base> GetPointer()
{
    return std::shared_ptr<Base>(new Base); // 不符合
}
```

---

## 规则 R115 - WordsTool.54 CreateMultiparty

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R116 - WordsTool.105 InCallAdapter

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R117 - WordsTool.124 Kotlin

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R118 - 无LICENSE文件

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.5 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R119 - 必须检查安全函数返回值，并进行正确的处理

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-252 |

**修改建议**: 需要对安全函数的返回值进行检查，并在返回错误状态时，做出相应的错误处理。

### ✅ 正确示例

```C
bool ParseBuff(unsigned char *destBuff, size_t destMax)
{
    unsigned char *src = ...
    size_t srcLen = ...
    if (destBuff == NULL || destMax == 0) {
        return false; // 返回失败
    }
    errno_t ret = memcpy_s(destBuff, destMax, src, srcLen);
    if (ret != EOK) {
        Log("memcpy_s failed, err = %d\n", err);
        return false; // 返回失败
    }
    ...
    return true;
}
```

### ❌ 错误示例

安全函数memcpy_s可能拷贝失败，未检查返回值

```C
BOOL ParseBuff(BYTE* destBuff, size_t destMax, BYTE* src, size_t srcLen)
{
    errno_t err = EOK;
    if (destBuff == NULL || destMax == 0) {
        return FALSE; // 返回失败
    }
    memcpy_s(destBuff, destMax, src, srcLen); // 未检查返回值
    return TRUE;
}
```

---

## 规则 R120 - G.CNS.01-CPP 禁止使用小写字母“l”作为数值型字面量后缀

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1107 |

**修改建议**: 小写"l"替换成大写"L"。

### ✅ 正确示例

如下代码中，通过使用大写字母 `L` 而不是小写字母 `l` 来消除视觉上的错觉。

```cpp
constexpr long long BARRETT_REDUCTION = 0xFF6511LL;
constexpr long double MAX_DEGREE = 180.0L;
```

### ❌ 错误示例

如下代码中，常量的值分别是 `0xFF6511`和`180.0`，但是视觉上像是 `0xFF651111`和`180.01`。

```cpp
constexpr long long BARRETT_REDUCTION = 0xFF6511ll;
constexpr long double MAX_DEGREE = 180.0l;
```

---

## 规则 R121 - WordsTool.214 安卓

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R122 - WordsTool.73 DefaultDialerManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R123 - G.RES.11-CPP new和delete配对使用，new[]和delete[]配对使用

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-762 |

**修改建议**: 使用相应的delete操作符

### ✅ 正确示例

```cpp
class C {
public:
    C(size_t len) : arr(new int[len]) {}

    ~C()
    {
        delete[] arr;
    }

private:
    int* arr;
};
```

### ❌ 错误示例

```cpp
class C {
public:
    C(size_t len) : arr(new int[len]) {}

    ~C()
    {
        delete arr;                       // 不符合：此处应使用delete[]
    }

private:
    int* arr;
};
```

---

## 规则 R124 - WordsTool.207 mingw

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R125 - WordsTool.125 liblog

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R126 - G.CMT.04-CPP 不写空有格式的函数头注释

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1116 |

**修改建议**: 补充内容或者删除空有格式的注释。

### ✅ 正确示例

函数头注释统一放在函数声明或定义上方，并选择使用如下风格之一：

**使用`//`**

```cpp
// 单行函数头
int Fun1();

// 多行函数头
// 第二行
int Fun2();
```

**使用 `/*  */`**

```cpp
/* 单行函数头 */
int Fun1();

/*
 * 单行或多行函数头
 * 第二行
 */
int Fun2();
```

函数头注释内容**可选**，其内容不限于：功能说明、返回值、性能约束、用法、内存约定、可重入的要求等等。

### ❌ 错误示例

下面的函数头注释存在两个问题，应避免出现类似的注释：

- 参数、返回值，空有格式没内容
- 注释中的函数名信息冗余

```cpp
/*
 * 函数名：WriteData
 * 功能：写入字符串
 * 参数：
 * 返回值：
 */
int WriteData(const unsigned char* buf, size_t len);
```

---

## 规则 R127 - G.NAM.03-CPP 使用统一的命名风格

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟢 提示 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: 根据提示信息验证代码风格。

### ✅ 正确示例

##### 场景1：全局变量命名没有g_前缀
- 修复示例1：

```cpp
int g_variable;                 // 符合：全局变量，带g_前缀的小驼峰

SomeClass g_someObject{};       // 符合：全局对象，带g_前缀的小驼峰

static int g_blockCount = 0;    // 符合：文件作用域中的全局变量，带g_前缀的小驼峰

namespace Utils {
int g_fileCount = 0;            // 符合：命名空间中的全局变量，带g_前缀的小驼峰
}
```

##### 场景2：选择驼峰命名风格，但是使用时没有遵循
- 修复示例1：遵循驼峰命名风格。
```cpp
namespace FileUtils {                       // 符合：命名空间使用“大驼峰”
...
}

class SomeClass {                           // 符合：类类型使用“大驼峰”
    void SetData();                         // 符合：成员函数使用“大驼峰”
    ...
    std::string m_msg;                      // 符合：类成员变量使用“小驼峰”
};

struct StrType {                            // 符合：结构体类型使用“大驼峰”
    int typeMember;                         // 符合：结构体中字段使用“小驼峰”
};

void Compare(int leftVal, int rightVal);    // 符合：函数大驼峰，参数小驼峰

char * const VERSION = "V100";              // 符合：常量用全大写下划线分割
```

### ❌ 错误示例

##### 场景1：全局变量命名没有g_前缀
- 错误示例：

```cpp
int Global_variable = 7;    // 不符合

SomeClass G_someObject{};   // 不符合

static int blockCount = 0;  // 不符合

namespace Utils {
int file_Count = 0;         // 不符合
}
```

##### 场景2：选择驼峰命名风格，但是使用时没有遵循
- 错误示例：

```cpp
namespace FILEUTILS {                       // 不符合
...
}

class Some_Class {                          // 不符合
    void set_data();                        // 不符合
    ...
    std::string Msg;                        // 不符合
};

struct strType {                            // 不符合
    int Type_Member;                        // 不符合
};

void compare(int left_val, int right_val);  // 不符合

char * const version = "V100";              // 不符合
```

---

## 规则 R128 - WordsTool.138 Morpho

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R129 - goto语句只能向下跳转【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CTL.06 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1075 |

**修改建议**: 1. 除了必须使用goto的场景（如在函数末尾进行错误处理）外，不应使用goto语句，可使用结构化的控制语句（如if、for、while等）来实现程序逻辑。

2. 必须使用goto的场景，goto语句不要向上跳转，只能向下跳转。

### ✅ 正确示例

##### 场景1：使用向上跳转的goto语句
- 修复示例：

```c
void Func(void)
{
    int loopCnt = 0;

    while(loopCnt++) {
        if (loopCnt == MAX_COUNT) {
            goto LOOP2; // 符合：只能向下跳转
        }
        ...
    }
    ...

LOOP2:
    ...
}
```

### ❌ 错误示例

##### 场景1：使用向上跳转的goto语句
- 错误示例：

```c
void Func(void)
{
    int loopCnt = 0;

LOOP1:
    loopCnt++;
    if (loopCnt < MAX_COUNT) {
        goto LOOP1;     // 不符合：向上跳转
    } else {
        ...
    }
    ...

}
```

---

## 规则 R130 - WordsTool.90 FirstBeat

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R131 - G.CNS.03-CPP 对于不会修改成员变量的成员函数应使用const修饰

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-471 |

**修改建议**: 设计意图上，对于不需要修改成员变量的成员函数都应使用const修饰。

### ✅ 正确示例

##### 场景1：函数本意是不需要修改成员变量，但未加const保护
- 修复示例1：在函数声明中添加const

```c
++
class Foo {
public:
    ...
    void PrintValue() const  // 符合
    {
        std::cout << value;
    }
    int GetValue() const    // 符合
    {
        return value;
    }
private:
    int value;
};
```

### ❌ 错误示例

##### 场景1：函数本意是不需要修改成员变量，但未加const保护
- 错误示例：

```c
++
class Foo {
public:
    ...
    void PrintValue()  // 不符合
    {
        std::cout << value;
    }
    int GetValue()    // 不符合
    {
        return value;
    }
private:
    int value;
};
```

---

## 规则 R132 - WordsTool.200 profiler

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R133 - WordsTool.180 Telecom

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R134 - WordsTool.179 Talkback

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R135 - WordsTool.88 Fernflower

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R136 - WordsTool.257 世界领先

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R137 - case/default 语句相对 switch 缩进一层【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.09 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 建议通过格式化工具自动修复。

case/default语句相对switch缩进一层，case中的语句相对case缩进一层。

### ✅ 正确示例

##### 场景1：case/default语句相对switch未缩进一层
- 修复示例：

```cpp
switch (var) {
    case CASE1:         // 符合：缩进
        DoSomething1(); // 符合：缩进
        break;
    case CASE2: {       // 符合：带大括号格式
        DoSomething2();
        break;
    }
    ...
    default:
        break;
}
```

### ❌ 错误示例

##### 场景1：case/default语句相对switch未缩进一层
- 错误示例：

```cpp
switch (var) {
case CASE1:             // 不符合：case 未缩进
    DoSomething1();
    break;
...
default:                // 不符合：default 未缩进
    break;
}
```

---

## 规则 R138 - WordsTool.91 flutter

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R139 - WordsTool.42 CarSensor

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R140 - WordsTool.60 CXAction

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R141 - 代码注释置于对应代码的上方或右边【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CMT.02 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1113 |

**修改建议**: 将注释放置于代码`上一行`或`右边`。

1. 当注释内容不长时，可考虑置于对应代码右边。

2. 如果注释内容超过行宽，或者注释内容多行时，可考虑将注释置于代码上一行。可通过工具格式化。注释符与代码之间留有1个空格。

### ✅ 正确示例

##### 场景1：注释符与代码之间没有空格
- 修复示例：

```c
++
int x; // 符合：注释符与代码之间至少留有1个空格

int y; /* 符合：注释符与代码之间至少留有1个空格 */
```

##### 场景2：注释位于代码中间
- 修复示例1：
```c++
int y = 1; // 注释          // 符合：注释位于代码右侧
```
- 修复示例2：
```c++
int y = 1; /* 注释 */       // 符合：注释位于代码右侧
```

- 修复示例3：
```c++
/*
 * 注释
 * 第二行
 */
int y = 1;                  // 符合：注释位于代码上方
```

### ❌ 错误示例

##### 场景1：注释符与代码之间没有空格
- 错误示例：

```c
++
int x;// 不符合：注释符与代码之间无空格

int y;/* 不符合：注释符与代码之间无空格 */
```

##### 场景2：注释位于代码中间
- 错误示例：

```c++
int y /* 注释 */ = 1;       // 不符合：注释位于代码中间
```

---

## 规则 R142 - WordsTool.122 jetpack

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R143 - 用空格突出关键字和重要信息--三元条件表达式【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 条件表达式`问号`和`冒号`左右两边需要有一个空格，请补齐。


建议通过格式化工具自动修复。

### ✅ 正确示例

##### 场景1：条件表达式中问号两边没有空格
- 修复示例1：给问号两边都加上空格

```cpp
c = (a > b) ? a : b;        // 符合
```

##### 场景2：条件表达式中冒号两边没有空格
- 修复示例1：给冒号两边都加上空格

```cpp
c = (a > b) ? a : b;        // 符合
```

### ❌ 错误示例

##### 场景1：条件表达式中问号两边没有空格
- 错误示例：

```cpp
c = (a > b)?a : b;          // 不符合：'?' 左右没有空格
c = (a > b) ?a : b;         // 不符合：'?' 右边没有空格
c = (a > b)? a : b;         // 不符合：'?' 左边没有空格
```

##### 场景2：条件表达式中冒号两边没有空格
- 错误示例：

```cpp
c = (a > b) ? a:b;          // 不符合：':' 左右没有空格
c = (a > b) ? a :b;         // 不符合：':' 右边没有空格
c = (a > b) ? a: b;         // 不符合：':' 左边没有空格
```

---

## 规则 R144 - WordsTool.236 顶尖

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R145 - G.FUN.07-CPP 不要使用std::move返回函数局部变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-562 |

**修改建议**: 返回函数局部变量时，不要使用 std::move()。

### ✅ 正确示例

##### 场景1：使用`std::move`返回函数局部变量
- 修复示例：

```cpp
SomeType Fun()
{
    SomeType result;
    ...
    return result;            // 符合： 编译器可以优化为直接在返回位置构造result
}
```

### ❌ 错误示例

##### 场景1：使用`std::move`返回函数局部变量
- 错误示例：

```cpp
SomeType Fun()
{
    SomeType result;
    ...
    return std::move(result); // 不符合： 阻止了返回值优化
}
```

---

## 规则 R146 - WordsTool.215 ADT

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R147 - WordsTool.196 VNDK

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R148 - WordsTool.112 ios CoreData

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R149 - WordsTool.97 harmonyos

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R150 - G.EXP.08-CPP 确保对象在使用之前已被初始化

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-456,457 |

**修改建议**: 变量使用前进行初始化

### ✅ 正确示例

##### 场景1：函数内的代码块中的变量读取前未经初始化
- 修复示例：

```cpp
void Func()
{
    int x = 0;
    ^{int y = x;} (); // 符合
}
```

##### 场景2：二元操作符操作数未初始化
- 修复示例：

```cpp
int32_t Func()
{
    int32_t val;
    if (conditionErr) {
        printf(...);
        return 0;
    } else {
        val = GetValue();
    }
    return val + 1; // 符合：加法运算的左操作数已初始化
}
```

##### 场景3：函数返回值未初始化
- 修复示例：

```cpp
int Func()
{
    int x = OUTPUT_ERROR;
    ...
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    return x; // 符合：返回的已被初始化
}
```

##### 场景4：解引用空指针
- 修复示例：

```cpp
struct A {
    int32_t member;
};

void Func()
{
    A *p = new(std::nothrow) A;
    if (p == nullptr) {
        return;
    }
    ...
    std::cout << p->member << std::endl; // 符合
    delete p;
    p = nullptr; // 指针释放后被置空
    ...
}
```

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    A *a = nullptr;
    ... // 指针a赋值操作
    if (a != nullptr) {
        int32_t x = a->Get(); // 符合：解引用之前已判空
    }
}
```

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    A *a = new(std::nothrow) A;
    if (a == nullptr) {
        return;
    }
    ...
    int32_t x = a->Get(); // 符合：解引用之前已判空
    ...
}
```

##### 场景5：一元操作符的操作数读取之前未初始化
- 修复示例：

```cpp
int Func()
{
    bool x = true;
    bool y = !x; // 符合
}
```

##### 场景6：赋值的右操作数未初始化
- 修复示例：

```cpp
void Func()
{
    int x = OUTPUT_ERROR;
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    ...
    int y = x; // 符合
}
```

##### 场景7：数组索引可能未初始化
- 修复示例：

```cpp
void Func(int arr[], uint32_tarrLen)
{
    uint32_t index;

    if (conditionErr) {
        printf(...);
        return;    // 异常分支返回
    } else {
        index = GetIndex();
    }

    int val = arr[index]; // 符合：此处数组索引已初始化
}
```

##### 场景8：条件语句中变量未初始化
- 修复示例：

```cpp
void Func()
{
    bool x = false;
    ...
    if (cond) {
        x = IsExit();
    }
    if (x) { ... } // 符合
}
```

### ❌ 错误示例

##### 场景1：函数内的代码块中的变量读取前未经初始化
- 错误示例：

```cpp
void Func()
{
    int x;
    ^{int y = x;} (); // 不符合：x未初始化
}
```

##### 场景2：二元操作符操作数未初始化
- 错误示例：

```cpp
int32_t Func()
{
    int32_t val;
    if (conditionErr) {
        printf(...);
    } else {
        val = GetValue();
    }
    return val + 1; // 不符合：加法运算的左操作数可能未初始化
}
```

##### 场景3：函数返回值未初始化
- 错误示例：

```cpp
int Func()
{
    int x;
    ...
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    return x; // 不符合：返回的x可能未初始化
}
```

##### 场景4：解引用空指针
- 错误示例：

```cpp
struct A {
    int32_t member;
};

void Func()
{
    A *p = new(std::nothrow) A;
    if (p == nullptr) {
        return;
    }
    ...
    delete p;
    p = nullptr; // 指针释放后被置空
    ...
    std::cout << p->member << std::endl; // 不符合：解引用空指针
}
```

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    A *a = nullptr;
    int32_t x = a->Get(); // 不符合：解引用空指针
    ...
}
```

##### 场景5：一元操作符的操作数读取之前未初始化
- 错误示例：

```cpp
int Func()
{
    bool x;
    bool y = !x; // 不符合：x未初始化
}
```

##### 场景6：赋值的右操作数未初始化
- 错误示例：

```cpp
void Func()
{
    int x;
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    ...
    int y = x; // 不符合：x可能未初始化
}
```

##### 场景7：数组索引可能未初始化
- 错误示例：

```cpp
void Func(int arr[], uint32_t arrLen)
{
    uint32_t index;

    if (conditionErr) {
        printf(...);
    } else {
        index = GetIndex();
    }

    int val = arr[index]; // 不符合：此处数组索引可能未初始化
}
```

##### 场景8：条件语句中变量未初始化
- 错误示例：

```cpp
void Func()
{
    bool x;
    ...
    if (cond) {
        x = IsExit();
    }
    if (x) { ... } // 不符合：x可能未初始化
}
```

---

## 规则 R151 - WordsTool.147 openjdk

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R152 - G.CLS.04-CPP 拷贝构造函数和拷贝赋值操作符应该同时声明

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 同时声明拷贝构造函数和拷贝赋值操作符，包括自定义实现、=default和=delete。

### ✅ 正确示例

##### 场景1：只声明了拷贝构造函数，没有声明拷贝赋值操作符
- 修复示例1：最常见的情况，拷贝构造函数和拷贝赋值操作符以`相同的方式`来进行处理

```cpp
// 符合：拷贝构造函数和拷贝赋值操作符同时声明
class Foo {
public:
    ...
    Foo(const Foo& other);
    Foo& operator=(const Foo& other);
    ...
};
```

- 修复示例2：其他的情况，拷贝构造函数和拷贝赋值操作符以`不同的方式`来进行处理

```cpp
// 符合：拷贝构造函数和拷贝赋值操作符同时声明
class Foo {
public:
    ...
    // 在以面向对象方式设计的对象体系，对象只能克隆和使用引用传递，不能赋值
    // 此时，删除拷贝赋值操作符（=delete），但仍声明拷贝构造函数
    Foo(const Foo& other);
    Foo& operator=(const Foo&) = delete;
    ...
};
```

### ❌ 错误示例

##### 场景1：只声明了拷贝构造函数，没有声明拷贝赋值操作符
- 错误示例：

```cpp
// 不符合：只声明了拷贝构造函数，没有声明拷贝赋值操作符
class Foo {
public:
    ...
    Foo(const Foo& other);
    ...
};
```

---

## 规则 R153 - 宏的名称不应与关键字相同

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.07 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 修改宏的名称。

### ❌ 错误示例

```c
// 不符合：改变了int的行为，导致后面包含标准头文件时，程序出现未定义的行为
#define int OTHER_TYPE
#include <stdlib.h>

// 不符合：重定义关键字
#define while(x) for (; (x);)
```

---

## 规则 R154 - G.STD.05-CPP 确保用于字符串操作的缓冲区有足够的空间容纳字符数据和结束符，并且字符串以null结束符结束

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-119 |

**修改建议**: 1. 使用itoa/ltoa函数需确保目的缓冲区有足够的长度存储转换后的字符串，防止溢出；
2. 使用realpath函数的第二个参数应为系统提供的PATH_MAX或_PC_PATH_MAX，不能使用自定义的宏。linux环境：PATH_MAX的定义在/usr/include/linux/limits.h；windows环境：MAX_PATH的定义在minwindef.h (visual studio 2017)

### ✅ 正确示例

使用安全函数实现整数转换为10进制形式的字符串。

```C
char buf[BUFFER_SIZE] = {0};
std::cin.width(sizeof(buf) - 1); // 注意需要缓冲区长度-1，以留出字符串末尾'\0'的空间
std::cin >> buf;
```

```C
void Foo(std::istream& in)
{
    char buffer[BUFFER_SIZE];
    if (!in.read(buffer, sizeof(buffer)) { // 注意in.read()不能保证'\0'结尾
        ... // 错误处理
        return;
    }
    std::string str(buffer, in.gcount()); // 让std::string构造函数，只读取指定长度的字符内容
    ...
}
```

```C
void Foo(std::istream& in)
{
    std::string s;
    in.width(MAX_NEED_SIZE);
    in >> s;    // 符合：已经限制读取的最大长度
    ...
}
```

### ❌ 错误示例

```C
char buf[BUFFER_SIZE];
std::cin >> buf;
```

```C
void Foo(std::istream& in)
{
    char buffer[BUFFER_SIZE];
    if (!in.read(buffer, sizeof(buffer))) { // 注意：in.read()不能保证'\0'结尾
      ... // 错误处理
        return;
    }
    std::string str(buffer);    // 不符合：字符串没有结尾的'\0'
    ...
}
```

```C
void Foo(std::istream& in)
{
    std::string s;
    in >> s;     // 不符合：没有限制待读取的长度，可能导致资源消耗或攻击
    ...
}
```

---

## 规则 R155 - 不要向sizeof传递有副作用的操作数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.EXP.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 禁止通过对指针变量进行sizeof操作来获取数组大小。

### ✅ 正确示例

##### 场景1：将指针当做数组进行sizeof操作时，返回的是指针的内存大小，而不是指针指向对象的大小。
- 修复示例1：使用buffer缓冲区申请时，设置的内存大小。

```c
#define SIZE 1000

void TestGoodCase1()
{
    char path[MAX_PATH];
    char *buffer = (char *)malloc(SIZE);
    ...
    memset(path, 0, sizeof(path));

    // 符合：使用申请buffer缓冲区的大小
    memset(buffer, 0, SIZE);
}
```

##### 场景2：在sizeof的操作数内，对变量进行赋值或自增自减的操作。
- 修复示例1：在sizeof操作数外对变量做赋值或者自增自减。

```c
#define INIT_NUM 1000

void TestGoodCase2()
{
    int32_t data = INIT_NUM;
    data++;
    size_t size = sizeof(data);             // 符合
    printf("%zu\n", size);
}
```

### ❌ 错误示例

##### 场景1：将指针当做数组进行sizeof操作时，返回的是指针的内存大小，而不是指针指向对象的大小。
- 错误示例：

```c
#define SIZE 1000

void TestBadCase1()
{
    char path[MAX_PATH];
    char *buffer = (char *)malloc(SIZE);
    ...
    memset(path, 0, sizeof(path));

    // 不符合：错误使用指针的内存大小
    memset(buffer, 0, sizeof(buffer));
}
```

##### 场景2：在sizeof的操作数内，对变量进行赋值或自增自减的操作。
- 错误示例：

```c
#define INIT_NUM 1000

void TestBadCase2()
{
    int32_t data;
    size_t size1 = sizeof(data = INIT_NUM); // 不符合：这里data没有被赋值
    size_t size2 = sizeof(data++);          // 不符合：这里data不会自增
    printf("%zu, %zu\n", size1, size2);
}
```

---

## 规则 R156 - WordsTool.276 质量检测

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R157 - WordsTool.87 FastApp

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R158 - WordsTool.55 CTCall/CXCall

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R159 - 确保除法和余数运算不会导致除零错误(被零除)【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INT.03 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-369 |

**修改建议**: 如果除数为外部变量，则需要在使用前进行非零校验

### ✅ 正确示例

如下代码示例中，添加numB是否为0的校验，防止除零错误。

```c
int numA = ... // 来自外部数据
int numB = ... // 来自外部数据
int result = 0;
if ((numB == 0) || ((numA == INT_MIN) && (numB == -1))) {
    ... // 错误处理
}
result = numA / numB;
...
```

### ❌ 错误示例

有符号整数类型的除法运算如果限制不当，会导致溢出。如下示例对有符号整数进行的除法运算做了防止溢出限制，确保不会导致溢出，但不能防止有符号操作数numA和numB之间的除法过程中出现除零错误。

```C
int numA = ... // 来自外部数据
int numB = ... // 来自外部数据
int result = 0;
if ((numA == INT_MIN) && (numB == -1)) {
  ... // 错误处理
}
result = numA / numB; // 可能出现除零错误
...
```

---

## 规则 R160 - 非纯ASCII码源文件使用 UTF-8 编码【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.01 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-174 |

**修改建议**: 使用UTF-8编码格式。

---

## 规则 R161 - WordsTool.172 SmsMessage

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R162 - 函数式宏要简短

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.06 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

**修改建议**: 减少函数式宏的复杂度或者改成函数。

### ✅ 正确示例

```c
// 符合: 将函数式宏改为函数
void BubbleSort(int arr[], int n)
{
    int i, j;
    for (i = 0; i < n - 1; i++) {
        for (j = 0; j < n - i - 1; j++) {
            if (arr[j] > arr[j + 1]) {
                int temp = arr[j];
                arr[j] = arr[j + 1];
                arr[j + 1] = temp;
            }
        }
    }
}
```

### ❌ 错误示例

```c
// 不符合: 函数式宏超过10行
#define BUBBLESORT(arr, n)                \
    int i, j;                             \
    for (i = 0; i < n - 1; i++) {         \
        for (j = 0; j < n - i - 1; j++) { \
            if (arr[j] > arr[j + 1]) {    \
                int temp = arr[j];        \
                arr[j] = arr[j + 1];      \
                arr[j + 1] = temp;        \
            }                             \
        }                                 \
    }
```

---

## 规则 R163 - 必须检查安全函数返回值，并进行正确的处理【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-252 |

**修改建议**: 需要对安全函数的返回值进行检查，并在返回错误状态时，做出相应的错误处理。

### ✅ 正确示例

##### 场景1：未对memcpy_s的返回值进行校验
- 修复示例：

```cpp
bool ParseBuff(unsigned char *destBuff, size_t destMax)
{
    unsigned char *src = ...
    size_t srcLen = ...
    if (destBuff == nullptr || destMax == 0) {
        return false; // 返回失败
    }
    errno_t ret = memcpy_s(destBuff, destMax, src, srcLen); // 符合：增加返回值校验
    if (ret != EOK) {
        Log("memcpy_s failed, ret = %d\n", ret);
        return false; // 返回失败
    }
    ...
    return true;
}
```

##### 场景2：未对memset_s的返回值进行校验
- 修复示例：
```cpp
bool GoodCase2(char *destBuff, size_t destMax, size_t count)
{
    if (destBuff == nullptr || destMax == 0 || count == 0) {
        return false; // 返回失败
    }
    // 符合：对安全函数的返回值进行校验
    errno_t rc = memset_s(destBuff, destMax, 0, count);
    if (rc != EOK) {
        return false;
    }
    return true;
}
```

### ❌ 错误示例

##### 场景1：未对memcpy_s的返回值进行校验
- 错误示例：

```cpp
bool ParseBuff(unsigned char *destBuff, size_t destMax)
{
    unsigned char *src = ...
    size_t srcLen = ...
    if (destBuff == nullptr || destMax == 0) {
        return false; // 返回失败
    }
    memcpy_s(destBuff, destMax, src, srcLen); // 不符合：未校验安全函数返回值
    ...
    return true;
}
```

##### 场景2：未对memset_s的返回值进行校验
- 错误示例：
```cpp
bool BadCase02(char *destBuff, size_t destMax, size_t count)
{
    if (destBuff == nullptr || destMax == 0 || count == 0) {
        return false; // 返回失败
    }

    // 不符合：未检查安全函数返回值
    memset_s(destBuff, destMax, 0, count);

    return true;
}
```

---

## 规则 R164 - WordsTool.48 CommandsInterface

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R165 - WordsTool.11 ANR

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R166 - WordsTool.96 GsmCdmaCall

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R167 - WordsTool.142 Nbaio

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R168 - WordsTool.85 EuiccController

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R169 - 处理函数的返回值【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.01 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-252,253,754 |

**修改建议**: 1. 对返回值进行及时、正确的处理。

2. 如果调用者有意不处理返回值，在经过充分考虑之后，可用`(void)`显式忽略掉。

### ✅ 正确示例

##### 场景1：未处理malloc函数返回值
- 修复示例：

```c
char *p = (char *)malloc(SOME_SIZE);
if (p == NULL) {    // 符合: 对返回值进行合法性检查
    ...
    return ...;
}
// 符合: 此处符合可省略memset_s返回值检查的例外场景，可以显式忽略掉返回值的检查
(void)memset_s(p, SOME_SIZE, 0, SOME_SIZE);
```

##### 场景2：未处理fopen函数返回值
- 修复示例：

```c
FILE *fp = fopen(filePath, "r");
if (fp == NULL) {               // 符合: 对返回值进行合法性检查
    ...
    return ...;
}
char ch = fgetc(fp);
...
fclose(fp);
```

### ❌ 错误示例

##### 场景1：未处理malloc函数返回值
- 错误示例：

```c
char *p = (char *)malloc(SOME_SIZE);
memset_s(p, SOME_SIZE, 0, SOME_SIZE);   // 不符合: 未检查返回值 p 的合法性就直接使用。
```

##### 场景2：未处理fopen函数返回值
- 错误示例：

```c
FILE *fp = fopen(filePath, "r"); // 不符合：未检查返回值的合法性
char ch = fgetc(fp);
...
fclose(fp);
```

---

## 规则 R170 - WordsTool.289 万能

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R171 - WordsTool.202 clang

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R172 - WordsTool.18 Asset Studio

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R173 - WordsTool.233 全球级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R174 - G.FUN.02-CPP 函数的所有声明必须与定义具有一致的参数名

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-474,628,843 |

**修改建议**: 声明和定义保持一致

### ✅ 正确示例

保持声明和定义一致。

```cpp
// Fun.h
void Fun1(int num);
void Fun2(int num, int count);
```

```cpp
// Fun.cpp
void Fun1(int num)
{
    ...
}

void Fun2(int num, int count)
{
    ...
}
```

### ❌ 错误示例

```cpp
// Fun.h
void Fun1(int);  // 不符合：缺少参数名，应修改为void Fun1(int num)

// 不符合：参数名不匹配，应修改为 void Fun2(int num, int count)
void Fun2(int count, int num);
// Fun.cpp
void Fun1(int num)
{
    ...
}

void Fun2(int num, int count)
{
    ...
}
```

---

## 规则 R175 - WordsTool.120 JD-GUI

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R176 - 禁止读取未经初始化的变量【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.VAR.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-457 |

**修改建议**: 1. 应该始终在读取变量之前对其进行初始化。

2. 指针解引用前应确保已初始化且非空。

3. 一元操作符的操作数在被读取之前要求具有符合预期的确定值。

### ✅ 正确示例

##### 场景1：二元操作符操作数未初始化
- 修复示例：

```cpp
int32_t Func()
{
    int32_t val;
    if (conditionErr) {
        printf(...);
        return 0;
    } else {
        val= GetValue();
    }
    return val + 1; // 符合：加法运算的左操作数已初始化
}
```

##### 场景2：函数内的代码块中的变量读取前未经初始化
- 修复示例：

```cpp
void Func()
{
    int x = 0;
    ^{int y = x;} (); // 符合
}
```

##### 场景3：一元操作符的操作数读取之前未初始化
- 修复示例：

```cpp
int Func()
{
    bool x = true;
    bool y = !x; // 符合
}
```

##### 场景4：条件语句中变量未初始化
- 修复示例：

```cpp
void Func()
{
    bool x = false;
    ...
    if (cond) {
        x = IsExit();
    }
    if (x) { ... } // 符合
}
```

##### 场景5：赋值的右操作数未初始化
- 修复示例：

```cpp
void Func()
{
    int x = OUTPUT_ERROR;
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    ...
    int y = x; // 符合
}
```

##### 场景6：解引用空指针
- 修复示例：

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    struct A *a = NULL;
    ... // 指针a赋值操作
    if (a != NULL) {
        int32_t x = a->Get(); // 符合：解引用之前已判空
    }
}
```

- 修复示例：

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    struct A *a = (struct A *)malloc(sizeof(struct A));
    if (a == NULL) {
        return;
    }
    ...
    int32_t x = a->Get(); // 符合：解引用之前已判空
    ...
}
```
- 修复示例：

```cpp
struct A {
    int32_t member;
};

void Func()
{
    struct A *p = (struct A *)malloc(sizeof(struct A));
    if (p == NULL) {
        return;
    }
    ...
    printf("%d", p->member); // 符合
    free(p);
    p = NULL; // 指针释放后被置空
    ...
}
```

##### 场景7：函数返回值未初始化
- 修复示例：

```cpp
int Func()
{
    int x = OUTPUT_ERROR;
    ...
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    return x; // 符合：返回的已被初始化
}
```

##### 场景8：数组索引可能未初始化
- 修复示例：

```cpp
void Func(int arr[], uint32_tarrLen)
{
    uint32_t index;

    if (conditionErr) {
        printf(...);
        return;    // 异常分支返回
    } else {
        index = GetIndex();
    }

    int val = arr[index]; // 符合：此处数组索引已初始化
}
```

### ❌ 错误示例

##### 场景1：二元操作符操作数未初始化
- 错误示例：

```cpp
int32_t Func()
{
    int32_t val;
    if (conditionErr) {
        printf(...);
    } else {
        val = GetValue();
    }
    return val + 1; // 不符合：加法运算的左操作数可能未初始化
}
```

##### 场景2：函数内的代码块中的变量读取前未经初始化
- 错误示例：

```cpp
void Func()
{
    int x;
    ^{int y = x;} (); // 不符合：x未初始化
}
```

##### 场景3：一元操作符的操作数读取之前未初始化
- 错误示例：

```cpp
int Func()
{
    bool x;
    bool y = !x; // 不符合：x未初始化
}
```

##### 场景4：条件语句中变量未初始化
- 错误示例：

```cpp
void Func()
{
    bool x;
    ...
    if (cond) {
        x = IsExit();
    }
    if (x) { ... } // 不符合：x可能未初始化
}
```

##### 场景5：赋值的右操作数未初始化
- 错误示例：

```cpp
void Func()
{
    int x;
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    ...
    int y = x; // 不符合：x可能未初始化
}
```

##### 场景6：解引用空指针
- 错误示例：

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    A *a = NULL;
    int32_t x = a->Get(); // 不符合：解引用空指针
    ...
}
```

- 错误示例：

```cpp
struct A {
    int32_t Get();
};

void Func()
{
    A *a = (struct A *)malloc(sizeof(struct A));
    int32_t x = a->Get(); // 不符合：解引用空指针
    ...
}
```

- 错误示例：

```cpp
struct A {
    int32_t member;
};

void Func()
{
    struct A *p = (struct A *)malloc(sizeof(struct A));
    if (p == NULL) {
        return;
    }
    ...
    free(p);
    p = NULL; // 指针释放后被置空
    ...
    printf("%d", p->member); // 不符合：解引用空指针
}
```

##### 场景7：函数返回值未初始化
- 错误示例：

```cpp
int Func()
{
    int x;
    ...
    if (cond) {
        x = OUTPUT_FORMAT;
    }
    return x; // 不符合：返回的x可能未初始化
}
```

##### 场景8：数组索引可能未初始化
- 错误示例：

```cpp
void Func(int arr[], uint32_t arrLen)
{
    uint32_t index;

    if (conditionErr) {
        printf(...);
    } else {
        index = GetIndex();
    }

    int val = arr[index]; // 不符合：此处数组索引可能未初始化
}
```

---

## 规则 R177 - WordsTool.104 InboundSmsTracker

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R178 - 许可证兼容性

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.2 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R179 - WordsTool.154 play-services

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R180 - 确保字符串存储有足够的空间容纳字符数据和null结束符【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.STR.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-119 |

**修改建议**: 1. 使用itoa/ltoa函数需确保目的缓冲区有足够的长度存储转换后的字符串，防止溢出；
2. 使用realpath函数的第二个参数应为系统提供的PATH_MAX或_PC_PATH_MAX，不能使用自定义的宏。linux环境：PATH_MAX的定义在/usr/include/linux/limits.h；windows环境：MAX_PATH的定义在minwindef.h (visual studio 2017)。

### ✅ 正确示例

##### 场景1：itoa/ltoa不正确使用
- 修复示例：申请的缓冲区长度大于等于对应进制的最大范围

```c
++
  void StringOverflowGood01()
  {
      int num = 15;
      // itoa: 10进制的最大范围为10的12次幂，2进制的最大范围为2的33次幂
      // 8进制的最大范围为8的12次幂，16进制的最大范围为16的9次幂
      char str[12] = {0}; // 符合
      itoa(num, str, 10);

      // ltoa：10进制的最大范围为10的21次幂，2进制的最大范围为2的65次幂
      // 8进制的最大范围为8的23次幂，16进制的最大范围为16的17次幂
      char *str1 = new char[21]; // 符合
      ltoa(num, str1, 10);
      ... // new申请的内存使用完后立即释放
  }
```

##### 场景2：realpath不正确使用
- 修复示例：

  ```c
  void StringOverflowGood02(const char* path)
  {
      char* resolvedPath = new char[PATH_MAX]; // 符合
      // realpath函数的存储缓冲区长度是由PATH_MAX常量申请而来
      realpath(path, resolvedPath);
      ... // new申请的内存使用完后立即释放
  }
  ```

### ❌ 错误示例

##### 场景1：itoa/ltoa不正确使用
- 错误示例：变量`str`、`str1`缓冲区长度不足，可能会溢出

```c
++
  void StringOverflowBad01()
  {
      int num = 15;
      char str[8] = {0};
      // POTENTIAL FLAW:The memory space allocated by str does not reach the maximum storage length and may overflow.
      itoa(num, str, 10);

      char *str1 = new char[8];
      // POTENTIAL FLAW:The memory space allocated by str does not reach the maximum storage length and may overflow.
      ltoa(num, str1, 10);
      ... // new申请的内存使用完后立即释放
  }
```

##### 场景2：realpath不正确使用
- 错误示例：`resolvedPath`缓冲区大小不是用系统提供的`PATH_MAX`或`_PC_PATH_MAX`申请

  ```c++
  void StringOverflowBad02(const char* path)
  {
      char* resolvedPath = new char[100];
      // POTENTIAL FLAW:The memory space allocated by resolvedPath is not defined by the PATH_MAX constant, or is
      // configured by the _PC_PATH_MAX system value, and may overflow.
      realpath(path, resolvedPath);
      ... // new申请的内存使用完后立即释放
  }
  ```

---

## 规则 R181 - WordsTool.35 canvasViewDidFinishRendering

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R182 - 禁用rand函数产生用于安全用途的伪随机数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-338 |

**修改建议**: 1. 加解密场景必须使用安全随机数（非加解密场景可按误报处理）；
2. IPSI组件的CRYPT_random，须确保开启了NIST SP 800-90A标准的DRBG后才可使用。

### ✅ 正确示例

在类Unix平台上，可以使用/dev/random文件得到随机数。需要注意的是，设备刚启动时，由于硬件输入的熵可能不足，读取该接口可能产生阻塞问题。

### ❌ 错误示例

程序员期望生成一个唯一的不可被猜测的HTTP会话ID，但该ID是通过调用rand()函数产生的数字随机数，它的ID是可猜测的，并且随机性有限。

---

## 规则 R183 - G.EXP.12-CPP 禁止逐位操作非trivially copyable 对象

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 使用构造函数或赋值构造函数来进行初始化或赋值。

### ✅ 正确示例

##### 场景1：用memcpy_s复制了非trivially copyable对象
- 修复示例：

```cpp
class Point {
public:
    virtual void Fun() {};
    ...

private:
    int x = 0;
    int y = 0;
};

void Foo()
{
    Point a;
    Point b = a; // 符合
    ...
}
```

### ❌ 错误示例

##### 场景1：用memcpy_s复制了非trivially copyable对象
- 错误示例：

```cpp
class Point {
public:
    virtual void Fun() {};
    ...

private:
    int x = 0;
    int y = 0;
};

void Foo()
{
    Point a;
    Point b;
    memcpy(&a, &b, sizeof(Point)); // 不符合：复制了非trivially copyable对象
    ...
}
```

---

## 规则 R184 - 用空格突出关键字和重要信息--函数名【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 函数参数列表的小括号与函数名之间不加空格，移除多余的空格。


建议通过格式化工具自动修复。

### ✅ 正确示例

##### 场景1：函数名后面多空格
- 修复示例1：移除函数名后的空格

```cpp
int main(int argc, char **argv);          // 符合
```

### ❌ 错误示例

##### 场景1：函数名后面多空格
- 错误示例：

```cpp
int main (int argc, char **argv);          // 不符合：main 和 ( 之间有空格
```

---

## 规则 R185 - WordsTool.221 最低价

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R186 - G.EXP.22-CPP 确保除法和余数运算不会导致除零错误(被零除)

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-369 |

**修改建议**: 如果除数为外部变量，则需要在使用前进行非零校验。

### ✅ 正确示例

##### 场景1：变量除数被赋值零
- 修复示例：作为除数前，进行非零校验

```cpp
#include <stdlib.h>

size_t ReadByte()
{
    return 0;
}

void TestGoodCase01()
{
    size_t a = ReadByte();
    // POTENTIAL FLAW GOOD: 对变量进行非0校验
    if (a == 0) {
        return;
    }
    size_t b = 1000 / a;
}
```

##### 场景2：变量除数未被赋值零
202206及以前版本，默认扫描这种场景。202209及以后版本，需要配置模型，打开开关，才扫描这种场景。
- 修复示例：作为除数前，进行非零校验

```cpp
#include <stdlib.h>
#include <stdint.h>

void Getbh(int32_t *p, int32_t len);

void TestGoodCase02(int32_t c, int32_t e)
{
    int32_t a = (rand() - 1);
    // POTENTIAL FLAW GOOD: 对变量进行非0校验
    if (a != 0) {
        int32_t b = 1000 / a;
    }

    // POTENTIAL FLAW GOOD: 对变量进行非0校验
    bool t = (c != 0) && (100 / c);
    // POTENTIAL FLAW GOOD: 对变量进行非0校验
    e = e != 0 ? 100 / e : 0;

    int32_t d = 0;
    Getbh(&d, 2);
    // POTENTIAL FLAW GOOD: 对变量进行非0校验
    if (d == 0) {
        return;
    }
    d = 100 % d;
}
```

### ❌ 错误示例

##### 场景1：变量除数被赋值零
- 错误示例：

```cpp
#include <stdlib.h>

size_t ReadByte()
{
    return 0;
}

void TestBadCase01()
{
    size_t a = ReadByte();
    // POTENTIAL FLAW: 变量值必定是0
    size_t b = 1000 / a;
}
```

##### 场景2：变量除数未被赋值零
202206及以前版本，默认扫描这种场景。202209及以后版本，需要配置模型，打开开关，才扫描这种场景。
- 错误示例：
-
```cpp
#include <stdlib.h>
#include <stdint.h>

void Getbh(int32_t *p, int32_t len);

void TestBadCase02(int32_t c, int32_t e)
{
    int32_t a = (rand() - 1);
    int32_t b = 1000 / a; // POTENTIAL FLAW: 函数的返回值未做校验

    int32_t t = 100 / c;  // POTENTIAL FLAW: 函数入参使用前未做校验
    e = 100 / e;          // POTENTIAL FLAW: 函数入参使用前未做校验

    int32_t d = 0;
    Getbh(&d, 2);
    d = 100 % d;          // POTENTIAL FLAW: 带有&符号的函数参数未做校验
}
```

---

## 规则 R187 - 不要在子作用域中重用变量名【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.VAR.02 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 修改变量名，保证两个作用域中变量不重名。

### ✅ 正确示例

##### 场景1：两个作用域中使用相同的变量名
- 修复示例：优化变量名，做到清晰表达变量含义，且保证变量名的唯一性。

```cpp
#define MAX_MESSAGE_LEN 100
#define CUSTOMIZED_SIZE 80
void Func(const char *str)
{
    char message[MAX_MESSAGE_LEN];
    ...
    if (str != NULL) {
        char customMsg[CUSTOMIZED_SIZE]; // 符合
        ...
        int ret = sprintf_s(customMsg, sizeof(customMsg), "Error: %s\n", str);
        ...
    }
    ...
}
```

### ❌ 错误示例

##### 场景1：两个作用域中使用相同的变量名
- 错误示例：

```cpp
#define MAX_MESSAGE_LEN 100
#define CUSTOMIZED_SIZE 80
void Func(const char *str)
{
    char message[MAX_MESSAGE_LEN];
    ...
    if (str != NULL) {
        char message[CUSTOMIZED_SIZE];  // 不符合：使用了与外层相同的变量名
        ...
        // MAX_MESSAGE_LEN 使用错误
        int ret = sprintf_s(message, MAX_MESSAGE_LEN, "Error: %s\n", str);
        ...
    }
    ...
}
```

---

## 规则 R188 - G.STD.13-CPP 调用格式化输入/输出函数时，使用有效的格式字符串--格式化类型不匹配

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-628 |

**修改建议**: 确保format函数参数类型和实际类型一致。

### ✅ 正确示例

如下代码中，使用%hhx确保格式串与相应的实参类型严格匹配。

```c
unsigned char macAddr[6];
...
// macStr中的数据格式为 e2:42:a4:52:1e:33
int ret = sscanf_s(macStr, "%hhx:%hhx:%hhx:%hhx:%hhx:%hhx\n",
                  &macAddr[0], &macAddr[1],
                  &macAddr[2], &macAddr[3],
                  &macAddr[4], &macAddr[5]);
...
```

注：在C++中不推荐使用sscanf, sprintf等C库函数，可以替换为：std::istringstream, std::ostringstream, std::stringstream等。

### ❌ 错误示例

如下代码中，格式化输入一个整数到macAddr变量中，但是macAddr为unsigned char类型，而%x对应的是unsigned int类型参数，函数执行完成后会发生写越界。

```C
unsigned char macAddr[6];
...
// macStr中的数据格式为 e2:42:a4:52:1e:33
int ret = sscanf_s(macStr, "%x:%x:%x:%x:%x:%x\n",
                  &macAddr[0], &macAddr[1],
                  &macAddr[2], &macAddr[3],
                  &macAddr[4], &macAddr[5]);
...
```

---

## 规则 R189 - G.RES.06-CPP 避免lambda表达式使用默认捕获模式

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-477 |

**修改建议**: 明确写出lambda需要捕获的变量。

### ✅ 正确示例

##### 场景1：使用默认按值捕获模式捕获变量
- 修复示例：

```cpp
class Foo {
public:
    auto Fun()
    {
        int value = 1;
        auto lambda = [value, this]() { data += value; }; // 符合
    }
}
```

##### 场景2：使用默认按引用捕获模式捕获变量
- 修复示例：

```cpp
int Foo()
{
    int data = 10;
    int *p = &data;
    auto lambda = [value = *p]() { std::cout << value << endl; }; // 符合

    lambda();

    p = nullptr;

    lambda(); // 还是输出10

    return 0;
}
```

### ❌ 错误示例

##### 场景1：使用默认按值捕获模式捕获变量
- 错误示例：

```cpp
class Foo {
public:
    auto Fun()
    {
        int value = 1;
        auto lambda = [=]() { data += value; }; // 不符合
    }
}
```

##### 场景2：使用默认按引用捕获模式捕获变量
- 错误示例：

```cpp
int Foo()
{
    int data = 10;
    int *p = &data;
    auto lambda = [&]() { std::cout << *p << endl; }; // 不符合

    lambda();

    p = nullptr;

    lambda(); // 导致空指针解引用

    return 0;
}
```

---

## 规则 R190 - WordsTool.250 首款

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R191 - WordsTool.74 devtools

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R192 - 循环必须安全退出

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CTL.03 |
| **问题级别** | 🟢 提示 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-570,571,835 |

**修改建议**: 确保循环能够正常退出，不出现死循环的情况。

### ✅ 正确示例

重新设计函数，通过提供服务退出条件，并在资源释放函数ReleaseServiceResource内释放服务循环前申请的资源。

```C
bool ParseMsg(unsigned char *msg, size_t msgLen)
{
    ...
    if (msg->type == EXIT_MESSAGE_TYPE) {
        return false;
    } else {
        return true;
    }
}

void DoService(void)
{
    ...
    size_t size = 0;
    unsigned char *pMsg = NULL;
    bool doRunServiceFlag = true; // 服务退出条件
    CreateServiceResource(); // 分配服务资源
    while (doRunServiceFlag) {
        pMsg = ReceiveMsg(&size);
        if (pMsg != NULL) {
            doRunServiceFlag = ParseMsg(pMsg, size);
            FreeMsg(pMsg);
        }
        size = 0;
    }
    ReleaseServiceResource(); // 释放服务资源
}
```

### ❌ 错误示例

以下代码，在一个大循环内，ReceiveMsg函数内申请资源，接收外部数据。ParseMsg函数内处理数据，但没有退出条件，会导致循环前申请的资源无法释放，该程序没有安全退出。

```C
...
void DoService(void)
{
    ...
    size_t size = 0;
    unsigned char *pMsg = NULL;
    CreateServiceResource(); // 分配服务资源
    while (true) {
        pMsg = ReceiveMsg(&size);
        if (pMsg != NULL) {
            ParseMsg(pMsg, size);
            FreeMsg(pMsg);
        }
        size = 0;
    }
}
```

---

## 规则 R193 - WordsTool.150 PhoneAccountHandle

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R194 - WordsTool.199 zidaneAAPT

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R195 - WordsTool.118 jdec

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R196 - WordsTool.206 musl

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R197 - WordsTool.114 Jadx

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R198 - WordsTool.244 超级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R199 - WordsTool.156 Procyon-decompiler

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R200 - WordsTool.32 bytecode-viewer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R201 - WordsTool.80 DumpSys

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R202 - G.CLS.11-CPP 在派生类中重写虚函数时禁止重新定义缺省参数值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 在派生类中重写虚函数时不重新定义缺省参数值。

### ✅ 正确示例

##### 场景1：在派生类中重写虚函数时重新定义缺省参数值。
- 修复示例：

```cpp
class Base {
public:
    virtual ~Base() = default;
    virtual void Display(const std::string& text = "Base!") const
    {
        std::cout << text << std::endl;
    }
};

class Derived : public Base {
public:
    // 符合
    void Display(const std::string& text) const override
    {
        std::cout << text << std::endl;
    }
};
```

### ❌ 错误示例

##### 场景1：在派生类中重写虚函数时重新定义缺省参数值。
- 错误示例：

```cpp
class Base {
public:
    virtual ~Base() = default;
    virtual void Display(const std::string& text = "Base!") const
    {
        std::cout << text << std::endl;
    }
};

class Derived : public Base {
public:
    // 不符合：重新定义缺省参数值
    void Display(const std::string& text = "Derived!") const override
    {
        std::cout << text << std::endl;
    }
};

int main()
{
    std::unique_ptr<Base> b = std::make_unique<Derived>();
    std::unique_ptr<Derived> d = std::make_unique<Derived>();

    b->Display();  // 程序输出结果: Base! 而期望输出：Derived!
    d->Display();  // 程序输出结果: Derived!
    return 0;
}
```

---

## 规则 R203 - WordsTool.201 libcore

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R204 - WordsTool.155 PrivateChat

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R205 - G.FMT.16-CPP 用空格突出关键字和重要信息--三元条件表达式

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：条件表达式中问号两边没有空格
- 修复示例1：给问号两边都加上空格

```cpp
c = (a > b) ? a : b;        // 符合
```

##### 场景2：条件表达式中冒号两边没有空格
- 修复示例1：给冒号两边都加上空格
```cpp
c = (a > b) ? a : b;        // 符合
```

### ❌ 错误示例

##### 场景1：条件表达式中问号两边没有空格
- 错误示例：

```cpp
c = (a > b)?a : b;          // 不符合：'?' 左右没有空格
c = (a > b) ?a : b;         // 不符合：'?' 右边没有空格
c = (a > b)? a : b;         // 不符合：'?' 左边没有空格
```

##### 场景2：条件表达式中冒号两边没有空格
- 错误示例：

```cpp
c = (a > b) ? a:b;          // 不符合：':' 左右没有空格
c = (a > b) ? a :b;         // 不符合：':' 右边没有空格
c = (a > b) ? a: b;         // 不符合：':' 左边没有空格
```

---

## 规则 R206 - WordsTool.226 最强

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R207 - 头文件必须用#define保护，防止重复包含【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INC.06 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1041 |

**修改建议**: 1. 不要使用`#pragma once`来防止头文件被重复包含，要使用`#define`。

2. 定义包含保护符`#define`时，应该遵守如下规则：

    - 保护符命名时，避免首尾是下划线`_`；

    - 保护符使用唯一名称；

    - 建议考虑项目源代码树顶层以下的文件路径，不要在受保护部分的前后放置代码或者注释，文件头注释除外。

### ✅ 正确示例

##### 场景1：保护符命名时，首尾是下划线(_)
- 修复示例：

```cpp
#ifndef VOS_INCLUDE_TIME_H     // 符合：保护符命名时，避免首尾是下划线`_`
#define VOS_INCLUDE_TIME_H
...
#endif
```

##### 场景2：使用#pragma once
- 修复示例：

```cpp
#ifndef VOS_INCLUDE_TIME_H  // 符合
#define VOS_INCLUDE_TIME_H
...
#endif
```

##### 场景3：保护符不唯一
- 修复示例：

```cpp
// vos/path1/time.h
#ifndef VOS_PATH1_TIME_H // 符合：保护符使用唯一名称
#define VOS_PATH1_TIME_H
...
#endif

// vos/path2/time.h
#ifndef VOS_PATH2_TIME_H // 符合：保护符使用唯一名称
#define VOS_PATH2_TIME_H
...
#endif
```
##### 场景4：`#define`和`#ifndef`名称不一样
- 修复示例：

```cpp
#ifndef VOS_INCLUDE_TIME_H  // 符合
#define VOS_INCLUDE_TIME_H
...
#endif
```

### ❌ 错误示例

##### 场景1：保护符命名时，首尾是下划线(_)
- 错误示例：

```cpp
#ifndef _VOS_INCLUDE_TIME_H_    // 不符合
```

##### 场景2：使用#pragma once
- 错误示例：

```cpp
#pragma once                // 不符合
```

##### 场景3：保护符不唯一
- 错误示例：

```cpp
// vos/path1/time.h
#ifndef TIME_H
#define TIME_H
...
#endif

// vos/path2/time.h
#ifndef TIME_H // 不符合：命名不唯一
#define TIME_H
...
#endif
```
##### 场景4：`#define`和`#ifndef`名称不一样
- 错误示例：

```cpp
#ifndef VOS_INCLUDE_TIME_H
#define TIME_H              // 不符合：和前面的`#ifndef`名称不一样
...
#endif
```

---

## 规则 R208 - G.INC.05-CPP 禁止在extern "C"中包含头文件

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 修改include位置，避免出现extern "C"嵌套。

---

## 规则 R209 - 禁用pthread_exit、ExitThread函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.06 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要调用pthread_exit、ExitThread函数

### ❌ 错误示例

```C
void test_bad_case()
{
    /* POTENTIAL FLAW: Forbid using the thread exit function */
    pthread_exit();
}
```

---

## 规则 R210 - 内联函数要尽可能短，避免超过10行【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUD.06 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 拆分内联函数或者改为非内联函数。

### ✅ 正确示例

##### 场景1：内联函数超过10行
- 修复示例：

```c
int MyFread(char *buf, int max) // 符合：改为非内联函数
{
    int c;
    int n = 0;

    while ((n < max) && ((c = getchar()) != EOF)) {
        *(buf++) = c;
        n++;
        if (c == '\n' || c == '\r') {
            break;
        }
    }
    return n;
}
```

### ❌ 错误示例

##### 场景1：内联函数超过10行
- 错误示例：

```c
inline int MyFread(char *buf, int max) // 不符合：内联函数超过10行
{
    int c;
    int n = 0;

    while ((n < max) && ((c = getchar()) != EOF)) {
        *(buf++) = c;
        n++;
        if (c == '\n' || c == '\r') {
            break;
        }
    }
    return n;
}
```

---

## 规则 R211 - G.EXP.43-CPP 不用的代码段直接删除，不要注释掉

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-561 |

**修改建议**: 不用的代码段直接删除掉。若再需要时，考虑移植或重写这段代码。

这里说的“注释掉”的方式，除了`/* */` 或`//`、还包括`#if 0`、`#ifdef NEVER_DEFINED`等，但**注释中的代码示例**不属于被注释掉的代码。

### ✅ 正确示例

##### 场景1：用`//`注释不用的代码段
- 修复示例：

```cpp
#define MAX_SIZE

void Foo()
{
    int x;
    ...
    // 符合：直接删除注释的代码
    x = 0;
    ...
}
```

##### 场景2：用`#if 0`注释不用的代码段
- 修复示例：

```cpp
// 符合：直接删除注释的代码
#if defined(__arm64__) && __arm64__
typedef uint_least16_t char16_t;
typedef uint_least32_t char32_t;
#endif
```

### ❌ 错误示例

##### 场景1：用`//`注释不用的代码段
- 错误示例：

```cpp
#define MAX_SIZE

void Foo()
{
    int x;
    ...
    // 不符合：注释的代码
    // x = MAX_SIZE;
    x = 0;
    ...
}
```

##### 场景2：用`#if 0`注释不用的代码段
- 错误示例：

```cpp
// 不符合：注释的代码
#if 0
typedef uint_least16_t char16_t;
#elif defined(__arm64__) && __arm64__
typedef uint_least16_t char16_t;
typedef uint_least32_t char32_t;
#endif
```

---

## 规则 R212 - WordsTool.285 抢购

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R213 - WordsTool.248 独家

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R214 - WordsTool.149 PhoneAccount

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R215 - G.FMT.16-CPP 用空格突出关键字和重要信息--关键信息

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：行尾有空格
- 修复示例：

```cpp
// 符合：清除行尾空格
void Foo(int x);
```

##### 场景2：小括号内两侧有空格
- 修复示例：

```cpp
void Foo(int x);    // 符合：清除小括号内部两侧的空格
```

##### 场景3：逗号，分号，冒号前有空格
- 修复示例：

```cpp
// 符合：逗号，分号，冒号（不含三元操作符和表示位域的冒号）前无需空格，后需要空格
void Foo(int x, int y, int z);
```

##### 场景4：#include 后无空格
- 修复示例：

```cpp
#include <stdio.h>  // 符合：#include指令后加上空格
```

### ❌ 错误示例

##### 场景1：行尾有空格
- 错误示例：

```cpp
// 不符合：行尾有空格
void Foo(int x);
```

##### 场景2：小括号内两侧有空格
- 错误示例：

```cpp
void Foo( int x );  // 不符合：小括号内两侧有空格
```

##### 场景3：逗号，分号，冒号前有空格
- 错误示例：

```cpp
// 不符合：第一个逗号前有多余的空格，第二个逗号后未加空格
void Foo(int x ,int y,int z);
```

##### 场景4：#include 后无空格
- 错误示例：

```cpp
#include<stdio.h>  // 不符合：#include指令后无空格
```

---

## 规则 R216 - WordsTool.67 dalvik

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R217 - WordsTool.17 ART

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R218 - 不写空有格式的函数头注释【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CMT.04 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1116 |

**修改建议**: 补充内容或者删除空有格式的注释。

### ✅ 正确示例

##### 场景1：空注释头
- 修复示例：函数头注释应当删除无用的信息，将重要、有用的信息表达清楚。

```c
++
 /*
 * 返回实际写入的字节数，-1表示写入失败
 * 注意，内存 buf 由调用者负责释放
 */
 int WriteString(char *buf, int len);
```

### ❌ 错误示例

##### 场景1：空注释头
- 错误示例：参数项、返回值项为空

```c
++
/*
 * 函数名：WriteString
 * 功能：写入字符串
 * 参数：
 * 返回值：
 */
int WriteString(char *buf, int len);
```

---

## 规则 R219 - 禁止把带副作用的表达式作为参数传递给函数式宏

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.04 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 不要将副作用表达式作为宏的参数

### ✅ 正确示例

代码做如下修改：

```c
a++; // 结果：a = 6，只自增了一次
b = SQUARE(a);
```

### ❌ 错误示例

如下所示，宏SQUARE本身没有问题，但是使用时将带副作用的表达式a++传入导致a的值在SQUARE执行后的结果跟预期不符：

```c
#define SQUARE(a) ((a) * (a))

int a = 5;
int b = SQUARE(a++); // 不符合： 展开后表达式中有2个 "a++"，其结果可能是非预期的。
```

SQUARE(a++)展开后为((a++) * (a++))，变量a自增了两次，其值为7，而不是预期的6。

---

## 规则 R220 - 禁止调用kill、TerminateProcess函数直接终止其他进程【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.05 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-459 |

**修改建议**: 禁止调用kill、TerminateProcess函数直接终止其他进程。

### ✅ 正确示例

##### 场景1：使用atexit函数
- 修复示例：重构代码，禁止使用atexit()

```c
  void ProcessExit(void)
  {
      if (g_someResource == 0) {
          ... // 在这里清理程序资源，代码略
      }
      return;
  }

  int main(void)
  {
      ...
      // main函数退出
      ProcessExit(); // 符合：主动调用资源清理函数
      return 0;
  }
```

##### 场景2：调用kill、TerminateProcess函数直接终止其他进程
- 修复示例：正确的做法是通知对方进程停止，在等待一定时间内如果对方仍然未退出，再强行终止目标进程。

  ```c
  if (isFatalStatus) {
      ...
      kill(pid, SIGUSR1); // 符合：目标进程将SIGUSR1定义为停止命令

      ...

      if (WaitForRemoteProcessExit() == TIME_OUT) {
          kill(pid, SIGKILL); // 目标进程在限定时间内仍然未退出，强行结束目标进程
      }
  }
  ```
##### 场景3：使用pthread_exit、ExitThread函数
- 修复示例：

  ```c
  int TestCaseGood02()
  {
      ...
      // POTENTIAL FLAW GOOD：线程执行完毕后自动退出，注意清理资源
      return 0;
  }
  ```

### ❌ 错误示例

##### 场景1：使用atexit函数
- 错误示例：ProcessExit()函数由atexit()事先注册，在程序终止时执行必要的资源清理操作。但是如果`g_someResource == 0`条件为真，则exit()被第二次调用，造成程序产生未定义行为。

```c
  int g_someResource = 1;

  void ProcessExit(void)
  {
      if (g_someResource == 0) {
          ...     // 在这里清理程序资源，代码略
          exit(0); // 不符合：在本例程中调用exit，导致程序产生未定义行为
      }
      return;
  }

  int main(void)
  {
      // 不符合：使用atexit()注册ProcessExit()，清理资源
      if (atexit(ProcessExit) != 0) {
          ... // 错误处理
      }
      ...
      // main函数退出
      return 0;
  }
```

##### 场景2：调用kill、TerminateProcess函数直接终止其他进程
- 错误示例：

  ```C
  if (isFatalStatus) {
      ...
      kill(pid, SIGKILL); // 不符合：直接调用kill强行结束目标进程
  }
  ```
##### 场景3：使用pthread_exit、ExitThread函数
- 错误示例：

  ```c
  int TestCaseBad02()
  {
      int err = 0;
      // POTENTIAL FLAW：禁止使用退出线程函数
      ExitThread(err);
  }
  ```

---

## 规则 R221 - WordsTool.302 宗教

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R222 - WordsTool.66 d8

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R223 - WordsTool.181 TelephonyManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R224 - G.CNS.04-CPP 对于指针和引用类型的参数，如果不需要修改其引用的对象，应使用const修饰

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-471 |

**修改建议**: 1. 如果函数设计上该参数引用的对象不需要修改，将对应参数声明为`const`。

2. 避免将const限定的对象强制转换为非const对象，转换后，该非const对象被修改时，程序的行为是未定义的。

### ✅ 正确示例

##### 场景1：函数本意是不需要修改入参指针指向的对象，但未加const保护
- 修复示例：将指针参数声明为const

```cpp
void Log(const int32_t *val) // 符合
{
    std::cout << "val = " << *val << std::endl;
}
```

##### 场景2：引用类型参数未被修改
- 修复示例：将参数声明为const
```cpp
void Log(const int32_t &val) // 符合
{
    std::cout << "val = " << val << std::endl;
}
```

### ❌ 错误示例

##### 场景1：函数本意是不需要修改入参指针指向的对象，但未加const保护
- 错误示例：

```cpp
void Log(int32_t *val) // 不符合
{
    std::cout << "val = " << *val << std::endl;
}
```

##### 场景2：引用类型参数未被修改
- 错误示例：

```cpp
void Log(int32_t &val) // 不符合
{
    std::cout << "val = " << val << std::endl;
}
```

---

## 规则 R225 - WordsTool.36 canvasViewDrawingDidChange

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R226 - WordsTool.143 NDK

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R227 - G.NAM.01-CPP C++文件以.cpp为扩展名，头文件以.h为扩展名

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 1. 修改头文件文件扩展名为.h，修改源文件扩展名为.cpp。

2. 如果当前老项目中已经使用了`.hh, .hpp, .hxx`， `.cc, .cxx, .C`扩展名，可以继续使用。

### ✅ 正确示例

##### 场景1：头文件扩展名不是.h
- 修复示例：推荐使用.h作为头文件的扩展名。

```cpp
// 符合：使用推荐的头文件扩展名.h
// head.h
```

##### 场景2：源文件扩展名不是.cpp
- 修复示例：推荐使用.cpp作为源文件的扩展名。

```cpp
// 符合：使用推荐的源文件扩展名.cpp
// source.cpp
```

### ❌ 错误示例

##### 场景1：头文件扩展名不是.h
- 错误示例：

```cpp
// 不符合：头文件扩展名是.hxx
// head.hxx
```

##### 场景2：源文件扩展名不是.cpp
- 错误示例：

```cpp
// 不符合：源文件扩展名是.cc
// source.cc
```

---

## 规则 R228 - WordsTool.57 CTCellularData

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R229 - WordsTool.19 atrace

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R230 - 禁止用宏重命名安全函数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.14 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止在宏定义中重定义安全函数。

### ✅ 正确示例

```C
#define area(x) x*x;
```

### ❌ 错误示例

以下代码的宏定义都是错误的。

```C
#define XXX_memcpy_s memcpy_s // 重定义安全函数
#define SEC_MEM_CPY memcpy_s // 重定义安全函数
#define XX_memset_s(dst, dstMax, val, n) memset_s((dst), (dstMax), (val), (n)) // 重定义安全函数
#define XX_memset_s(dst, dstMax, val, n) (void)memset_s((dst), (dstMax), (val), (n)) // 重定义安全函数
```

---

## 规则 R231 - WordsTool.3 aar

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R232 - WordsTool.270 永远

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R233 - WordsTool.301 台湾

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R234 - WordsTool.160 quick application

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R235 - G.CLS.03-CPP 单参数构造函数声明为explicit

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 以下函数应该加上explicit声明。

- 类的构造函数只有一个参数时。如`A(int i)`、`A(int i = 1)`。

- 类的构造函数中除了第一个参数以外，其他参数都有默认值的时候。(第一个参数可以有默认值，也可以没有)。如`A(int i, int j = 0)`、`A(int i = 1, int j = 0)`。

- 自定义的类型转换函数。如`operator 类型()`。

### ✅ 正确示例

##### 场景1：类的构造函数单参数时未添加explicit声明
- 修复示例：

```cpp
class MyTest {
public:
    explicit MyTest(int Var);                    // 符合
    explicit MyTest(double Var, int VarDef = 0); // 符合
    explicit MyTest(int *Var);
};
```

### ❌ 错误示例

##### 场景1：类的构造函数单参数时未添加explicit声明
- 错误示例：

```cpp
class MyTest {
public:
    MyTest(int Var);                    // 不符合
    MyTest(double Var, int VarDef = 0); // 不符合
    explicit MyTest(int *Var);
};
```

---

## 规则 R236 - WordsTool.208 nodejs

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R237 - WordsTool.72 DebugD

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R238 - WordsTool.164 ReleaseAndAnswer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R239 - G.CMT.02-CPP 代码注释置于对应代码的上方或右边

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1113 |

**修改建议**: 按照要求放置代码注释。

### ✅ 正确示例

##### 场景1：注释符与代码之间没有空格
- 修复示例：

```cpp
int x; // 符合：注释符与代码之间至少留有1个空格

int y; /* 符合：注释符与代码之间至少留有1个空格 */
```

##### 场景2：注释位于代码中间
- 修复示例1：

```cpp
int y = 1; // 注释          // 符合：注释位于代码右侧
```

- 修复示例2：

```cpp
int y = 1; /* 注释 */       // 符合：注释位于代码右侧
```

- 修复示例3：

```cpp
/*
 * 注释
 * 第二行
 */
int y = 1;                  // 符合：注释位于代码上方
```

### ❌ 错误示例

##### 场景1：注释符与代码之间没有空格
- 错误示例：

```cpp
int x;// 不符合：注释符与代码之间无空格

int y;/* 不符合：注释符与代码之间无空格 */
```

##### 场景2：注释位于代码中间
- 错误示例：

```cpp
int y /* 注释 */ = 1;       // 不符合：注释位于代码中间
```

---

## 规则 R240 - switch语句要有default分支--没有default分支【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CTL.07 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-478 |

**修改建议**: 1. 增加default分支。

2. 统一将default分支放到switch语句块的最后位置。

### ✅ 正确示例

##### 场景1：没有default分支
- 修复示例1：

```c
++
switch (paraName) {
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
    default: // 符合：增加default分支并放在switch语句块的最后位置
        break;
}
```

### ❌ 错误示例

##### 场景1：没有default分支
- 错误示例：

```c
++
switch (paraName) { // 不符合：没有default分支
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
}
```

---

## 规则 R241 - WordsTool.274 专供

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R242 - WordsTool.65 CXTransaction

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R243 - G.RES.02-CPP 内存申请前，必须对申请内存大小进行合法性校验

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-789 |

**修改建议**: 申请内存之前，对申请大小的变量做校验。

### ✅ 正确示例

如下代码中，动态分配size大小的内存前，进行了符合程序需要的合法性校验。

```c
// 这里的size在传入DoSomething函数之前还未做过合法性校验
int DoSomething(size_t size)
{
    // 本函数内，对size做合法性校验，FOO_MAX_LEN被定义为符合程序设计预期的最大内存空间
    if (size == 0 || size > FOO_MAX_LEN) {
      ... // 错误处理
    }
    char* buffer = new char[size];
    ...
    delete[] buffer;
}
```

### ❌ 错误示例

如下代码中，将动态分配size大小的内存。但是未对size做合法性校验。

```C
// 这里的size在传入DoSomething函数之前还未做过合法性校验
int DoSomething(size_t size)
{
    ...
    char* buffer = new char[size]; // 本函数内，size使用前未做校验
    ...
    delete[] buffer;
}
```

---

## 规则 R244 - WordsTool.20 AudioFlinger

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R245 - G.PRE.04-CPP #if 或 #elif 预处理指令中的常量表达式被求值前应确保其使用的标识符已定义

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-456 |

**修改建议**: 增加对标识符的检查

### ✅ 正确示例

```cpp
#if defined(VERSION) && VERSION == 4000 // 符合
...
#endif

#ifdef VERSION                          // 符合
#if VERSION == 4000                     // 符合
...
#endif
#endif
```

### ❌ 错误示例

```cpp
#if VERSION == 4000                     // 不符合, VERSION 可能未定义
...
#endif
```

---

## 规则 R246 - WordsTool.28 blacklist

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R247 - WordsTool.304 战争

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R248 - G.CLS.13-CPP 禁止重新定义public继承而来的非虚函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1062 |

**修改建议**: 如果要在派生类中新增行为，请使用新的函数名，而不是重定义基类中的非虚函数。

### ✅ 正确示例

##### 场景1：在派生类中重定义public继承而来的非虚函数
- 修复示例：如果要在派生类中新增行为，请使用新的函数名。

```cpp
class Base {
public:
    void Fun() { std::cout << "Call Base Fun" << std::endl; }
};

class Derived : public Base {
public:
    void Bar() { std::cout << "Call Derived Bar" << std::endl; } // 符合
};
```

### ❌ 错误示例

##### 场景1：在派生类中重定义public继承而来的非虚函数
- 错误示例：

```cpp
class Base {
public:
    void Fun() { std::cout << "Call Base Fun" << std::endl; }
};

class Derived : public Base {
public:
    void Fun() { std::cout << "Call Derived Fun" << std::endl; } // 不符合
};
```

---

## 规则 R249 - WordsTool.204 libc++

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R250 - G.PRE.05-CPP 所有#else、#elif、#endif和与之对应的#if、#ifdef、#ifndef预处理指令应出现在同一文件中

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-152 |

**修改建议**: 预处理指令在同一个文件中闭合。

### ✅ 正确示例

如下代码中，在相同文件中闭合预处理块。

```cpp
// sample.h 开始
#if defined(__VXWORKS__)    // 在相同文件中闭合该预处理块
#include "vx_config.h"
#endif
// sample.h 结束
```

### ❌ 错误示例

如下代码中，未在相同文件中闭合预处理块。

```cpp
// sample.h 开始
#if defined(__VXWORKS__)  // 未在相同文件中闭合该预处理块
#include "vx_config.h"

// 这里结束前，本应当有 #endif 与前面的 #if defined 形成闭合
// sample.h 结束
```

---

## 规则 R251 - WordsTool.308 恐怖袭击

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R252 - 超大函数[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

---

## 规则 R253 - 禁止用宏重命名安全函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.14 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要以宏的方式调用安全函数，直接调用安全函数。

### ✅ 正确示例

##### 场景1：代码中未直接调用安全函数，而是以宏的方式调用安全函数。
- 修复示例：不要以宏的方式调用安全函数，直接调用安全函数。

```c
略
```

##### 场景2：使用#define重命名安全函数并且destMax与count两个参数一致，导致安全函数失效的情况。
- 修复示例：不要以宏的方式调用安全函数，直接调用安全函数。

```c
略
```
##### 场景3：使用类似安全函数接口的宏，重定义安全函数，destMax与count参数使用相同参数
- 修复示例：不要以宏的方式调用安全函数，直接调用安全函数。

```c
略
```

### ❌ 错误示例

##### 场景1：代码中未直接调用安全函数，而是以宏的方式调用安全函数。
- 错误示例：

```c
#define XXX_memcpy_s  memcpy_s // 不符合
#define SEC_MEM_CPY   memcpy_s // 不符合
#define XX_memset_s(dst, dstMax, val, n) memset_s((dst), (dstMax), (val), (n))          // 不符合
#define SEC_memset_s(dst, dstMax, val, n) (void)memset_s((dst), (dstMax), (val), (n))   // 不符合
```

##### 场景2：使用#define重命名安全函数并且destMax与count两个参数一致，导致安全函数失效的情况。
- 错误示例：

```c
#define XXX_memcpy(dst, src, count) memcpy_s(dst, count, src, count)                // 不符合
#define XXX_MemCpy_s(dest, destMax, src, count) memcpy_s(dest, count, src,count)    // 不符合
```
##### 场景3：使用类似安全函数接口的宏，重定义安全函数，destMax与count参数使用相同参数
- 错误示例：

```c
#define XXX_memcpy_s(dst, destMax, src, count) memcpy_s(dst, count, src, count) // 不符合
```

---

## 规则 R254 - WordsTool.189 uuDeJava

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R255 - 函数式宏定义中慎用 return、goto、continue、break 等改变程序流程的语句

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-705 |

**修改建议**: 重构代码逻辑，避免安全隐患。

### ❌ 错误示例

如下是宏封装`return`容易引发内存泄漏的场景：

```c
#define CHECK_PTR(ptr, ret) do { \
    if ((ptr) == NULL) { \
        return (ret); \
    } \
} while (0)

...

mem1 = MemAlloc(STR_SIZE_MAX);
CHECK_PTR(mem1, ERR_CODE_XXX);

mem2 = MemAlloc(STR_SIZE_MAX);
CHECK_PTR(mem2, ERR_CODE_XXX); // 内存泄漏问题
```

如果 mem2 申请内存失败了，CHECK_PTR 会直接返回，而没有释放 mem1。
除此之外，CHECK_PTR 宏命名也不好，宏名只反映了检查动作，没有指明结果。只有看了宏实现才知道指针为空时返回失败。

---

## 规则 R256 - G.EXP.09-CPP 变量被使用时才声明并初始化

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-453,456,457,1126 |

**修改建议**: 变量使用时才声明并初始化。

### ✅ 正确示例

##### 场景1：变量声明和初始化分离
- 修复示例：

```cpp
void Func(int x)
{
    if (x == 1) {
        int num = 5; // 符合：变量使用时才声明并初始化
        set(num);
    }
}
```

### ❌ 错误示例

##### 场景1：变量声明和初始化分离
- 错误示例：

```cpp
void Func(int x)
{
    if (x == 1) {
        int num; // 不符合
        num = 5;
        set(num);
    }
}
```

---

## 规则 R257 - WordsTool.284 万人疯抢

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R258 - 保持代码紧凑，避免过多空行【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.12 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 删除多余空行

### ✅ 正确示例

##### 场景1：大括号内代码块行首空行
- 修复示例：

```cpp
void Foo(int x, int y)
{
    x = 1; // 符合
}
```

##### 场景2：函数内使用连续空行
- 修复示例：

```cpp
void Foo()
{
    int x;
    int y; // 符合
}
```
##### 场景3：函数返回值判断没有紧跟返回值，两者之间有多余的空行
- 修复示例：

```cpp
void Foo()
{
    int num = GetNumber();
    if (num == 0) { // 符合
        // ...
    }
}
```
##### 场景4：函数外连续3个空行
- 修复示例：

```cpp
void Foo1()
{
    // ...
}

void Foo2()  // 符合
{
    // ...
}
```

### ❌ 错误示例

##### 场景1：大括号内代码块行首空行
- 错误示例：

```cpp
void Foo(int x, int y)
{

    x = 1; // 不符合：上方多余空行
}
```

##### 场景2：函数内使用连续空行
- 错误示例：

```cpp
void Foo()
{
    int x;

    int y; // 不符合：函数内连续空行
}
```
##### 场景3：函数返回值判断没有紧跟返回值，两者之间有多余的空行
- 错误示例：

```cpp
void Foo()
{
    int num = GetNumber();

    if (num == 0) { // 不符合：函数返回值判断需要紧跟返回值
        // ...
    }
}
```
##### 场景4：函数外连续3个空行
- 错误示例：

```cpp
void Foo1()
{
    // ...
}

void Foo2()  // 不符合：函数外连续三个空行
{
    // ...
}
```

---

## 规则 R259 - 正确设置安全函数中的destMax参数--检查destMax参数是否设置正确

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.12 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 安全函数的destMax参数设置应当准确、有效。

### ❌ 错误示例

以下代码，destBuff跨越到不可访问内存，属于误用：

```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
memcpy_s(destBuff, 0x7fffffff, src, srcLen); // 不符合
```

destMax参数设置原则：

（为聚焦于说明destMax的用法，示例代码中省略了安全函数的返回值检查以及其他检查）

1. destBuff 为 char destBuff[BUFF_SIZE] 形式的局部变量的情况

1.1 使用时，destMax必须设置为 sizeof(destBuff) 或 BUFF_SIZE
【反例】
```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
...
memcpy_s(destBuff, 100, src, srcLen);       // 不符合
memcpy_s(destBuff, srcLen, src, srcLen);     // 不符合
```
【正例】
```c
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
char strDest[BUFF_SIZE];
...
memcpy_s(destBuff, sizeof(destBuff), src, srcLen);   // 符合
memcpy_s(destBuff, BUFF_SIZE, src, srcLen);           // 符合
sprintf_s(strDest, sizeof(strDest), "Hello, world"); // 符合
...
memset_s(strDest, BUFF_SIZE, 0, BUFF_SIZE);           // 符合
scanf_s("%s", strDest, sizeof(strDest));             // 符合
```
1.2 如果 destBuff 作为参数跨函数传递，必须将 destBuff 的实际大小作为参数进行传递

【反例】
```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, 100);   // 不符合
    ParseBuff2(destBuff);       // 不符合：必须增加destMax参数
    ...
}
int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, BUFF_SIZE, src, srcLen);         // 不符合
    memcpy_s(destBuff, sizeof(destBuff), src, srcLen); // 不符合
    memcpy_s(destBuff, 100, src, srcLen);               // 不符合
    memcpy_s(destBuff, srcLen, src, srcLen);           // 不符合
  ...
}
```

【正例】

```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, BUFF_SIZE); // 符合：传递BUFF_SIZE
    ...
}

int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, destMax, src, srcLen);   // 符合
    ...
}
```

---

## 规则 R260 - G.FMT.16-CPP 用空格突出关键字和重要信息--二元表达式

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：二元操作符至少一边没加空格
- 修复示例：二元操作符两边加上空格

```cpp
c = a + b;      // 符合
```

### ❌ 错误示例

##### 场景1：二元操作符至少一边没加空格
- 错误示例：

```cpp
c = a+b;        // 不符合：'+' 左右没有空格
c = a +b;       // 不符合：'+' 右边没有空格
c = a+ b;       // 不符合：'+' 左边没有空格
```

---

## 规则 R261 - WordsTool.184 ToneGenerator

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R262 - G.CLS.07-CPP 多态基类中的拷贝构造函数、拷贝赋值操作符、移动构造函数、移动赋值操作符必须为非public函数或者为delete函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 为了防止出现切片问题，多态基类中的拷贝构造函数、拷贝赋值操作符、移动构造函数、移动赋值操作符必须为非public函数或者为delete函数。

### ✅ 正确示例

##### 场景1：把一个派生类对象直接赋值给基类对象导致切片。
- 修复示例：为了防止出现切片问题，多态基类中的拷贝构造函数、拷贝赋值操作符、移动构造函数、移动赋值操作符必须为非public函数或者为delete函数。

```cpp
class Base {
public:
    Base() = default;
    virtual ~Base() = default;
    ...
    // 符合：拷贝构造函数和拷贝赋值操作符声明为delete
    Base(const Base&) = delete;
    Base& operator=(const Base&) = delete;
    ...
    virtual void Fun() { std::cout << "Base" << std::endl; }
};

class Derived : public Base {
    ...
    void Fun() override { std::cout << "Derived" << std::endl; }
};

void Foo(const Base& base)
{
    Base other = base;  // 编译报错
    other.Fun();
}

void Func()
{
    Derived d;
    Foo(d);             // 传入的是派生类对象
}
```

##### 场景2：把一个派生类对象移动给基类对象导致切片。
- 修复示例：为了防止出现切片问题，多态基类中的拷贝构造函数、拷贝赋值操作符、移动构造函数、移动赋值操作符必须为非public函数或者为delete函数。

```cpp
class Base {
public:
    Base() = default;
    virtual ~Base() = default;

    // 符合：移动构造函数、移动赋值操作符声明为delete
    Base(Base &&) = delete;
    Base &operator=(Base &&) = delete;
    ...
    virtual void Fun() { std::cout << "Base" << std::endl; }
};

class Derived : public Base {
    ...
    void Fun() override { std::cout << "Derived" << std::endl; }
};

void Call()
{
    Derived d;
    Base b = std::move(d);  // 编译报错
    b.Fun();
}
```

### ❌ 错误示例

##### 场景1：把一个派生类对象直接赋值给基类对象导致切片。
- 错误示例：

```cpp
class Base {
public:
    Base() = default;
    virtual ~Base() = default;
    ...
    virtual void Fun() { std::cout << "Base" << std::endl; }
};

class Derived : public Base {
    ...
    void Fun() override { std::cout << "Derived" << std::endl; }
};

void Foo(const Base& base)
{
    Base other = base;  // 不符合：发生切片
    other.Fun();        // 调用的是Base类的Fun函数
}

void Func()
{
    Derived d;
    Foo(d);             // 传入的是派生类对象
}
```

##### 场景2：把一个派生类对象移动给基类对象导致切片。
- 错误示例：

```cpp
class Base {
public:
    Base() = default;
    virtual ~Base() = default;
    ...
    virtual void Fun() { std::cout << "Base" << std::endl; }
};

class Derived : public Base {
    ...
    void Fun() override { std::cout << "Derived" << std::endl; }
};

void Call()
{
    Derived d;              // 派生类对象
    Base b = std::move(d);  // 不符合：发生切片
    b.Fun();                // 调用的是Base类的Fun函数
}
```

---

## 规则 R263 - 避免在代码中直接使用assert()【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.02 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 断言必须使用宏定义，且只能在调试版本中生效。

### ✅ 正确示例

##### 场景1：使用自定义断言宏时，在发布版本中使用打印替换断言。
- 修复示例：使用自定义断言宏时，在发布版本中不能使用打印。

```c
    #ifdef DEBUG
    #define ASSERT(f)  assert(f)
    #else
    #define ASSERT(f)  ((void)0)    // 符合
    #endif
```

##### 场景2：在代码中直接使用assert()。
- 修复示例：在代码中不应直接使用assert()，应该使用自定义断言宏。

    ```c
    // 例如以下宏定义
    #ifdef DEBUG
    #define ASSERT(f)  assert(f)
    #else
    #define ASSERT(f)  ((void)0)
    #endif

    int Foo(int *array, size_t size)
    {
        ASSERT(array != NULL);  // 符合
        ...
    }
    ```

### ❌ 错误示例

##### 场景1：使用自定义断言宏时，在发布版本中使用打印替换断言。
- 错误示例：在发布版本中使用打印替换断言，生成了实际代码，是不正确的设计。

```c
    #ifdef DEBUG
    #define ASSERT(f)  assert(f)
    #else
    #define ASSERT(f)  do { \
        if (!(f)) { \
            printf("Error in function=%s, Line=%d\n", __FUNCTION__, __LINE__); \    // 不符合
        } \
    } while (0)
    #endif
```

##### 场景2：在代码中直接使用assert()。
- 错误示例：

    ```c
    int Foo(int *array, size_t size)
    {
        assert(array != NULL);  // 不符合
        ...
    }
    ```

---

## 规则 R264 - WordsTool.192 Vehicle Network Service

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R265 - 确保枚举常量映射到唯一值

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INT.09 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-462 |

**修改建议**: 修复建议

（1）纠正编码错误，或者（2）显式指定枚举值

### ✅ 正确示例

为了防止出现错误代码示例中的问题，枚举类型声明可以采用以下形式之一：

- 不提供显式的整数赋值，如下示例所示

```c
typedef enum {
    ERR_SYS_ARG_ERR,
    ERR_SYS_SET_ERR,
    ERR_SYS_OCCUPIED_ERR,
    ERR_SYS_REQFREE_ERR,
    ERR_SYS_NO_REC_ERR,
    ERR_SYS_ACTIVED_ERR,
    ERR_SYS_NO_FILE_ERR,
    ERR_SYS_OPEN_ERR,
    ERR_SYS_ASSIGN_ERR,
    ERR_SYS_ALLOC_ERR,
    ERR_SYS_GET_LIST_ERR,
    ERR_SYS_IGNORE_ERR,
    ERR_SYS_REG_ERR,
    ERR_SYS_CALC_ERR,
    ERR_SYS_SNED_ERR,
    ERR_SYS_RECV_ERR,
    ERR_SYS_MODIFY_ERR,
    ERR_SYS_CHECK_ERR,

    ERR_EMG_INVALID_ERR,
    ERR_EMG_TYPE_ERR,
    ...
} SomeModuleErrCodes;
```

- 只对第一个成员赋值，如下示例所示

```c
typedef enum {
    ERR_SYS_ARG_ERR      = 0x3a020000,
    ERR_SYS_SET_ERR,
    ERR_SYS_OCCUPIED_ERR,
    ERR_SYS_REQFREE_ERR,
    ERR_SYS_NO_REC_ERR,
    ERR_SYS_ACTIVED_ERR,
    ERR_SYS_NO_FILE_ERR,
    ERR_SYS_OPEN_ERR,
    ERR_SYS_ASSIGN_ERR,
    ERR_SYS_ALLOC_ERR,
    ERR_SYS_GET_LIST_ERR,
    ERR_SYS_IGNORE_ERR,
    ERR_SYS_REG_ERR,
    ERR_SYS_CALC_ERR,
    ERR_SYS_SNED_ERR,
    ERR_SYS_RECV_ERR,
    ERR_SYS_MODIFY_ERR,
    ERR_SYS_CHECK_ERR,

    ERR_EMG_INVALID_ERR,
    ERR_EMG_TYPE_ERR,
    ...
} SomeModuleErrCodes;
```

在上面的两个选项中，除非第一个枚举数必须具有非零值，否则第一种做法是最简单的方法，因此也是首选方法。

### ❌ 错误示例

如下代码示例中，在枚举类型`SomeModuleErrCodes`中定义错误码的时候，为两个枚举常量分配了显式值，造成 `ERR_SYS_MODIFY_ERR` 和 `ERR_EMG_INVALID_ERR` 被隐式声明为相同的值（0x3a020010），对于程序员来说，可能并不明显。
这种定义可能导致的错误是尝试将枚举常量用于 `switch` 语句的标签。由于 `switch` 语句中的所有标签都必须是唯一的，因此如下代码违反了此语义约束。

```c
typedef enum {
    ERR_SYS_ARG_ERR = 0x3a020000,
    ERR_SYS_SET_ERR,
    ERR_SYS_OCCUPIED_ERR,
    ERR_SYS_REQFREE_ERR,
    ERR_SYS_NO_REC_ERR,
    ERR_SYS_ACTIVED_ERR,
    ERR_SYS_NO_FILE_ERR,
    ERR_SYS_OPEN_ERR,
    ERR_SYS_ASSIGN_ERR,
    ERR_SYS_ALLOC_ERR,
    ERR_SYS_GET_LIST_ERR,
    ERR_SYS_IGNORE_ERR,
    ERR_SYS_REG_ERR,
    ERR_SYS_CALC_ERR,
    ERR_SYS_SNED_ERR,
    ERR_SYS_RECV_ERR,
    ERR_SYS_MODIFY_ERR,    // 不符合：值与ERR_EMG_INVALID_ERR相同
    ERR_SYS_CHECK_ERR,     // 不符合：值与ERR_EMG_TYPE_ERR相同

    ERR_EMG_INVALID_ERR = 0x3a020010,
    ERR_EMG_TYPE_ERR,
    ...
} SomeModuleErrCodes;
```

---

## 规则 R266 - 禁止使用小写字母“l”作为数值型常量后缀【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CNS.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1107 |

**修改建议**: 小写"l"替换成大写"L"。

### ✅ 正确示例

如下代码示例通过使用大写字母 L 而不是小写字母 l 来消除视觉上的错觉：

```c
#define CONSTANT_BARRETT_REDUCTION 0x1F7011641LL
```

### ❌ 错误示例

如下代码示例中，宏 CONSTANT_BARRETT_REDUCTION 的值为 0x1F7011641，但是视觉上像是 0x1F701164111：

```c
#define CONSTANT_BARRETT_REDUCTION 0x1F7011641ll
```

---

## 规则 R267 - 禁止在断言内改变运行环境【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.04 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 调用ASSERT，入参中不能使用赋值（例如 =、+=、-= 或<<=）、递增和递减（例如++或—）、修改堆（例如 ASSERT(new xxx)）。

### ✅ 正确示例

##### 场景1：在断言内改变运行环境。
- 修复示例：在断言中不能有任何赋值、修改变量、资源操作、内存申请等操作。

```c
p1 = p2;
ASSERT(p1);             // 符合

ASSERT(i > 1000);       // 符合
i++;

int ret = close(fd);
if (ret != 0) {         // 符合：可能发生的错误且必须处理的情况要用错误处理代码来处理
    ...
}

val <<= offset;
if (val == 0) {         // 符合：可能发生的错误且必须处理的情况要用错误处理代码来处理
    ...
}

ASSERT(ptr != NULL);    // 符合
ptr--;

ptr = (char *)malloc(SIZE);
if (ptr == NULL) {      // 符合：可能发生的错误且必须处理的情况要用错误处理代码来处理
    ...
}
```

### ❌ 错误示例

##### 场景1：在断言内改变运行环境。
- 错误示例：

```c
ASSERT(p1 = p2);        // 不符合：p1被修改
ASSERT(i++ > 1000);     // 不符合：i被修改
ASSERT(close(fd) == 0); // 不符合：fd被关闭
ASSERT(val <<= offset); // 不符合：val被赋值
ASSERT(ptr--);          // 不符合：ptr递减
ASSERT(ptr = (char *)malloc(SIZE)); // 不符合：ptr被赋值
```

---

## 规则 R268 - WordsTool.128 Logcat

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R269 - WordsTool.1 aab

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R270 - 超大源文件[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

---

## 规则 R271 - 禁止使用alloca()函数申请栈上内存【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.10 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用alloca函数，请使用malloc从堆中动态分配内存。

### ✅ 正确示例

##### 场景1：调用realloc()函数。
- 修复示例：使用malloc()函数代替realloc()函数。

```c
char *newPtr = (char *)malloc(NEW_SIZE); // 符合：使用malloc()函数代替realloc()函数
if (newPtr == NULL) {
    ... // 错误处理
}

errno_t ret = memcpy_s(newPtr, NEW_SIZE, oldPtr, oldSize);

... // 校验ret，确保安全函数执行成功

... // 返回前，释放oldPtr和newPtr
```

##### 场景2：调用alloca()函数。
- 修复示例：使用malloc()函数代替alloca()函数。

```c
char *p = (char *)malloc(ALLOC_SIZE); // 符合：使用malloc()函数代替alloca()函数
if (p == NULL) {
    ... // 错误处理
}
... // 返回前，释放p
```

### ❌ 错误示例

##### 场景1：调用realloc()函数。
- 错误示例：

```c
...
char *ptr = ...;    // ptr指向一段已经申请成功的内存
ptr = (char *)realloc(ptr, NEW_SIZE); // 不符合：当realloc()分配内存失败时会返回NULL，导致内存泄漏
if (ptr == NULL) {
    ... // 错误处理
}
```

##### 场景2：调用alloca()函数。
- 错误示例：

```c
char *p = (char *)alloca(ALLOC_SIZE) // 不符合
...
```

---

## 规则 R272 - WordsTool.229 No.1

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R273 - WordsTool.280 机关检测

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R274 - 检查通过代码注释屏蔽coverity告警的方式

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-546 |

**修改建议**: 不要通过代码注释屏蔽coverity告警。

### ✅ 正确示例

```C
bool test_good1()
{

    /* dead_error_line */
    if (Role != SECY_ROLE_INGRESS)
        return false;
}
```

### ❌ 错误示例

```C
bool test_bad1()
{
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    /* coverity[dead_error_line] */
    if (Role != SECY_ROLE_INGRESS)
        return false;
}

bool test_bad2()
{
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    if (Role != SECY_ROLE_INGRESS) // coverity[dead_error_line]
        return false;
}

bool test_bad3()
{
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    /* MaskCoverityID13633 */ /* coverity[dead_error_line] */
    if (Role != SECY_ROLE_INGRESS)
        return false;
}

bool test_bad4()
{
    bool falg = true;
    if (Role != SECY_ROLE_INGRESS
        // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
        /* coverity[dead_error_line] */
        && flag)
        return false;
}

bool test_bad5()
{
    bool falg = true;
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    if (Role != SECY_ROLE_INGRESS /* coverity[dead_error_line] */
        && flag)
        return false;
}

bool test_bad6()
{
    bool falg = true;
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    /* coverity[dead_error_line] */ if (Role != SECY_ROLE_INGRESS && flag)
        return false;
}

bool test_bad7()
{
    bool falg = true;
    if (Role != SECY_ROLE_INGRESS
        // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
        /* *
         * coverity[RESOURCE_LEAK]
         */
        && flag)
        return false;
}

bool test_bad8()
{
    // Coverity发现的缺陷可能会被评论屏蔽，这是禁止的，请删除评论。
    // [false alarm]:....
    if (Role != SECY_ROLE_INGRESS)
        return false;
}
```

---

## 规则 R275 - 函数要简短--函数嵌套层次【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUD.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080,1124 |

**修改建议**: 函数的代码块嵌套不要超过4层，修改方法参考如下：


1. 用卫语句来减少嵌套深度。


2. 重构函数：如果嵌套过深，可能意味着函数功能过于复杂，可以考虑将函数拆分成多个小函数，每个函数只处理部分功能，使函数更加简单易懂。

### ✅ 正确示例

##### 场景1：函数的代码块嵌套超过4层
- 修复示例1：

```cpp
// 符合：使用卫语句
void Foo(const TestData *data)
{
    if (data->ma <= 0) {
        return;
    }
    ...
    if (data->mb <= 0) {
        return;
    }
    ...
    if (data->mc <= 0) {
        return;
    }
    ...
    if (data->md <= 0) {
        return;
    }
    ...
}
```

### ❌ 错误示例

##### 场景1：函数的代码块嵌套超过4层
- 错误示例：

```cpp
// 不符合
void Foo(const TestData *data)
{
    if (data->ma > 0) {
        ...
        if (data->mb > 0) {
            ...
            if (data->mc > 0) {
                ...
                if (data->md > 0) {
                    ...
                }
            }
        }
    }
}
```

---

## 规则 R276 - G.RES.08-CPP 使用RAII技术管理资源的生命周期

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-762 |

**修改建议**: 使用RAII技术管理生命周期。如：

1. 比如new/delete，可使用智能指针。

2. 比如lock/unlock，可使用std::lock_guard。

### ✅ 正确示例

##### 场景1：未使用RAII管理资源
- 修复示例1：

```c
++
Data* data = nullptr;
std::mutex dataMutex;
Data& GetData()
{
    std::lock_guard<std::mutex> lock(dataMutex);  // 符合
    if (data != nullptr) {
        return *data;      // return时lock析构，自动unlock
    }
    ...
    return *data;          // return时lock析构，自动unlock
}
```

### ❌ 错误示例

##### 场景1：未使用RAII管理资源
- 错误示例：

```c
++
Data* data = nullptr;
std::mutex dataMutex;

Data& GetData()
{
    dataMutex.lock(); // 不符合
    if (data != nullptr) {
        return *data;      // 忘记unlock
    }
    ...
    dataMutex.unlock();
    return *data;
}
```

---

## 规则 R277 - WordsTool.157 proguard

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R278 - WordsTool.121 JD-IntelliJ

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R279 - G.EXP.19-CPP 禁止使用std::move操作const对象

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-471 |

**修改建议**: 禁止`std::move`操作`const`对象。

1. 如果对象不需要移动且不能修改，则不需要使用移动操作，使用拷贝操作。

2. 如果对象需要移动，则对象不需要const修饰，这时可使用`std::move`进行数据移动操作。

### ✅ 正确示例

##### 场景1：使用`std::move`操作`const`对象。
- 修复示例：

```cpp
void Func1()
{
    const std::string str{"String content"};
    std::string name = str;             // 符合：进行复制
}

void Func2()
{
    std::string str{"String content"};
    std::string name = std::move(str);  // 符合：移动非const对象
}

void Func3()
{
    const std::string str{"String content"};
    std::vector<std::string> names;
    names.push_back(str);               // 符合：进行复制
}
```

### ❌ 错误示例

##### 场景1：使用`std::move`操作`const`对象。
- 错误示例：

```cpp
void Func1()
{
    const std::string str{"String content"};
    std::string name = std::move(str);       // 不符合：并没有移动str，而是进行了复制
}

void Func2()
{
    const std::string str{"String content"};
    std::vector<std::string> names;
    names.push_back(std::move(str));         // 不符合：并没有移动str，而是进行了复制
}
```

---

## 规则 R280 - G.FUN.01-CPP 函数功能要单一--函数嵌套层次

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

**修改建议**: 对代码进行重构，减少函数复杂度。

### ✅ 正确示例

```cpp
函数的代码块嵌套超过4层
// 符合：使用卫语句
void Foo(const TestData *data)
{
    if (data->ma <= 0) {
        return;
    }
    ...
    if (data->mb <= 0) {
        return;
    }
    ...
    if (data->mc <= 0) {
        return;
    }
    ...
    if (data->md <= 0) {
        return;
    }
    ...
}
```

### ❌ 错误示例

```cpp
函数的代码块嵌套超过4层
// 不符合
void Foo(const TestData *data)
{
    if (data->ma > 0) {
        ...
        if (data->mb > 0) {
            ...
            if (data->mc > 0) {
                ...
                if (data->md > 0) {
                    ...
                }
            }
        }
    }
}
```

---

## 规则 R281 - 宏的名称不应与关键字相同【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.07 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 修改宏名，不要和关键字相同，如：


```c

break：用于跳出循环或switch语句。

else：用于定义if语句中的否定分支。

case：用于定义switch语句中的分支。

enum：用于定义枚举类型。

char：用于声明字符类型。

extern：用于声明外部变量或函数。

const：用于声明常量。

float：用于声明单精度浮点数类型。

continue：用于跳过当前循环的剩余部分。

for：用于定义for循环。

default：用于定义switch语句中的默认分支。

goto：用于无条件跳转到指定的标签。

do：用于定义do-while循环。

if：用于定义条件语句。

double：用于声明双精度浮点数类型。

inline：用于声明内联函数。

int：用于声明整数类型。

long：用于声明长整数类型。

register：用于声明寄存器变量。

return：用于从函数中返回值。

short：用于声明短整数类型。

signed：用于声明有符号类型。

sizeof：用于获取变量或类型的大小。

static：用于声明静态变量或函数。

struct：用于定义结构体类型。

switch：用于定义多分支选择语句。

typedef：用于定义类型别名。

union：用于定义联合类型。

unsigned：用于声明无符号类型。

void：用于声明无类型。

volatile：用于声明易变变量。

...

```

### ✅ 正确示例

##### 场景1：宏名和int重名
- 修复示例：

```cpp
#define DevId OTHER_TYPE // 符合：不要和关键字相同
#include <cstdlib>
```

##### 场景2：宏名和while重名
- 修复示例：

```cpp
#define Traverse(x) for (; (x);) // 符合：不要和关键字相同
```
##### 场景3：宏名和const重名
- 修复示例：

```cpp
#define OTHER_DEFINE    // 符合：不要和关键字相同

int main()
{
    const int i = 0;
    i++;                // 编译报错

    return 0;
}
```

### ❌ 错误示例

##### 场景1：宏名和int重名
- 错误示例：

```cpp
// 不符合：改变了int的行为，导致后面包含标准头文件时，程序出现未定义的行为
#define int OTHER_TYPE
#include <cstdlib>
```

##### 场景2：宏名和while重名
- 错误示例：

```cpp
#define while(x) for (; (x);) // 不符合：重定义关键字
```
##### 场景3：宏名和const重名
- 错误示例：

```cpp
#define const           // 不符合：重定义关键字

int main()
{
    const int i = 0;    // 期望是定义常量，但实际是变量
    i++;                // 这里编译不报错

    return 0;
}
```

---

## 规则 R282 - 禁止宏调用参数中出现预编译指令

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.08 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-758 |

**修改建议**: 预处理指令在宏调用之外进行保护

### ✅ 正确示例

```c
#define WRITE_LOG(X)  printf("%s\n", #X)
int Foo(void)
{
#ifdef PLATFORM1
    WRITE_LOG("Notice: Something error.");
#else
    WRITE_LOG("Code: 4567");
#endif
}
```

### ❌ 错误示例

如下代码可能会导致程序出现未定义行为。

```c
#define WRITE_LOG(X)  printf("%s\n", #X)
int Foo(void)
{
    WRITE_LOG(
#ifdef PLATFORM1
    "Notice: Something error."
#else
    "Code: 4567"
#endif
    );
}
```

---

## 规则 R283 - G.STD.04-CPP 不要保存std::string类型的c_str和data成员函数返回的指针

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-825 |

**修改建议**: 1. 不要保存std::string类型的c_str()和data()的结果，而是在每次需要时直接调用。

2. 不要返回局部变量的c_str()和data()的结果。

### ✅ 正确示例

##### 场景1：保存std::string类型的c_str()的结果
- 修复示例：

```cpp
void Foo()
{
    std::string s{"hello"};
    ...
    s = "world";
    std::cout << s.c_str();     // 符合：在每次需要时直接调用c_str
}
```

##### 场景2：返回局部变量的c_str，会导致使用无效指针
- 修复示例：

```cpp
std::string Foo()
{
    std::string s{"hello"};
    ...
    return s;           // 符合：返回字符串
}
```
##### 场景3：保存std::string类型的data()的结果
- 修复示例：

```cpp
void Foo(bool cond)
{
    std::string s;
    if (cond) {
        s = "hello";
    }

    Bar(s.data());      // 符合：在每次需要时直接调用data
}
```

### ❌ 错误示例

##### 场景1：保存std::string类型的c_str()的结果
- 错误示例：

```cpp
void Foo()
{
    std::string s{"hello"};
    const char *p = s.c_str();  // 不符合：保存c_str()的结果
    s = "world";
    std::cout << p;             // 对象s已`修改`，指针p已失效
}
```

##### 场景2：返回局部变量的c_str，会导致使用无效指针
- 错误示例：

```cpp
const char *Foo()
{
    std::string s{"hello"};
    ...
    return s.c_str();   // 不符合：局部变量会被析构，返回的指针无效
}
```
##### 场景3：保存std::string类型的data()的结果
- 错误示例：

```cpp
void Foo(bool cond)
{
    const char *p = nullptr;
    if (cond) {
        std::string s{"hello"};
        p = s.data();   // 不符合：保存data()的结果
    }

    Bar(p);             // 对象s已`销毁`，指针p已失效
}
```

---

## 规则 R284 - WordsTool.148 perfeto

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R285 - G.FMT.01-CPP 非纯ASCII码源文件使用UTF-8编码

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-174 |

**修改建议**: 使用UTF-8编码。

---

## 规则 R286 - WordsTool.278 领导人推荐

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R287 - WordsTool.15 Applets

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R288 - WordsTool.151 PKCanvasView

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R289 - WordsTool.281 再不抢就没了

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R290 - G.EXP.10-CPP 不要在嵌套作用域中重用名称

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 重命名变量

### ❌ 错误示例

```cpp
void Fun()
{
    std::string msg;
    ...
    if (condition) {
         std::string msg;        // 不符合：外层局部变量被遮盖
         ...
    }
    ...
}
```

```cpp
void Fun(const std::string& msg)
{
    ...
    if (condition) {
        std::string msg;         // 不符合：函数入参被遮盖
        ...
    }
}
```

```cpp
class SomeClass {
public:
    void Fun()
    {
        std::string msg;         // 不符合：类成员变量被遮盖
        ...
    }

private:
   std::string msg;
};
```

---

## 规则 R291 - WordsTool.260 领袖

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R292 - WordsTool.213 小程序

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R293 - 版权头

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.4 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R294 - 重复文件[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1092 |

---

## 规则 R295 - G.FMT.12-CPP 避免将if/else/else if写在同一行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 将`else`、`else if`语句拆分到多行。

### ✅ 正确示例

##### 场景1：else 与 if 在同一行
- 修复示例：

```c
++
if (someConditions) {
    DoSomething();
    ...
} else {                                 // 符合：else 与 if 在不同行
    ...
}
```

##### 场景2：else if 与 if 在同一行
- 修复示例：

```c++
if (someConditions) {
    DoSomething();
    ...
} else if (...) { // 符合：else if 与 if 在不同行
    ...
} else {          // 符合：else 与 if 在不同行
    ...
}
```

### ❌ 错误示例

##### 场景1：else 与 if 在同一行
- 错误示例：

```c
++
if (someConditions) { ... } else { ... } // 不符合：else 与 if 在同一行
```

##### 场景2：else if 与 if 在同一行
- 错误示例：

```c++
if (someConditions) { ... } else if (...) { ... } else { ... } // 不符合：else 与 if 在同一行
```

---

## 规则 R296 - 禁止通过声明的方式引用外部函数接口、变量【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INC.07 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-646 |

**修改建议**: 修改为通过头文件引入外部变量和函数。

### ✅ 正确示例

##### 场景1：通过声明的方式引用外部函数和变量
- 修复示例：

```c
// b.h
int Foo(void);
extern int g_bar;

// a.c
#include "b.h"        // 符合：通过包含头文件的方式使用其他.c提供的接口
int Func(void)
{
    int i = Foo();    // 这里使用了外部接口
    ...
    return g_bar;     // 这里使用了外部变量
}

// b.c
int Foo(void)
{
    // 执行某些操作
}
int g_bar;
```

### ❌ 错误示例

##### 场景1：通过声明的方式引用外部函数和变量
- 错误示例：

```c
// a.c
extern int Foo(void); // 不符合：通过声明的方式引用外部函数
extern int g_bar;     // 不符合：通过声明的方式引用外部全局变量
int Func(void)
{
    int i = Foo();    // 这里使用了外部接口
    ...
    return g_bar;     // 这里使用了外部变量
}
```

---

## 规则 R297 - WordsTool.29 broadcastreceiver

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R298 - WordsTool.9 AMS

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R299 - G.FUN.03-CPP 禁止函数有未被使用的参数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-563,1041 |

**修改建议**: 1. 请删除冗余的函数参数。

2. 如果此未被使用的参数由于某些原因需要保留，应通过注释的方式将该参数修改为未命名参数，或者显式指定出该参数是未被使用的（C++17中提供了`[[maybe_unused]]`属性）。

### ✅ 正确示例

##### 场景1：参数未使用
- 修复示例：

```cpp
void Foo(int a) // 符合：删除冗余的参数
{
    Bar(a);
}
```

##### 场景2：参数实际未使用，但该函数按照接口实现，必须有该参数
- 修复示例1：将参数filename、lineNo注释掉

```cpp
void LogInfo(const char* /* fileName */, int /* lineNo */, std::string_view content) // 符合
{
    g_logFile << content << std::endl;
}
```
- 修复示例2：在C++17可以显式指定该参数是未被使用的

```cpp
void LogInfo([[maybe_unused]] const char* fileName, [[maybe_unused]] int lineNo, std::string_view content) // 符合
{
    g_logFile << content << std::endl;
}
```

### ❌ 错误示例

##### 场景1：参数未使用
- 错误示例：

```cpp
void Foo(int a, int b) // 不符合：参数b未使用
{
    Bar(a);
}
```

##### 场景2：参数实际未使用，但该函数按照接口实现，必须有该参数
- 错误示例：参数filename、lineNo未使用

```cpp
void LogInfo(const char* fileName, int lineNo, std::string_view content) // 不符合
{
    g_logFile << content << std::endl;
}
```

---

## 规则 R300 - G.EXP.05-CPP 禁止通过声明的方式引用外部函数接口和变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-646 |

**修改建议**: 通过头文件包含来使用接口。

### ✅ 正确示例

在Foo.cpp中通过包含头文件Bar.h的方式使用Bar.cpp中的函数。

```cpp
// Foo.cpp
#include "Bar.h"   // 符合： 通过包含头文件的方式使用其他.cpp提供的接口

void Foo()
{
    int i = Bar();
    ...
}
```

```cpp
// Bar.h
int Bar();
...
```

```cpp
// Bar.cpp
#include "Bar.h"

int Bar()
{
    ...
    return 0;
}
...
```

**【例外】**
有些场景需要引用其内部函数，但并不想侵入代码时，可以通过 extern 声明方式引用。如：
- 针对某一内部函数进行单元测试时，可以通过 extern 声明来引用被测函数
- 当需要对某一函数进行打桩、打补丁处理时，允许 extern 声明该函数

### ❌ 错误示例

在Foo.cpp中使用extern声明的方式使用了Bar.cpp中的函数。

```cpp
// Foo.cpp
extern int Bar();  // 不符合：通过extern的方式使用外部函数

void Foo()
{
    int i = Bar();
    ...
}
```

```cpp
// Bar.cpp
int Bar()
{
    ...
    return 0;
}
...
```

---

## 规则 R301 - WordsTool.161 QuickApp

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R302 - 禁止通过对指针变量进行sizeof操作来获取数组大小【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.ARR.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-467 |

**修改建议**: 禁止通过对指针变量进行sizeof操作来获取数组大小。

### ✅ 正确示例

##### 场景1：将指针当做数组进行sizeof操作时，返回的是指针的内存大小，而不是指针指向对象的大小。
- 修复示例：使用buffer缓冲区申请时，设置的内存大小。

```cpp
#define SIZE 1000

void TestGoodCase1()
{
    char path[MAX_PATH];
    char *buffer = (char *)malloc(SIZE);
    ...
    memset(path, 0, sizeof(path));

    // 符合：使用申请buffer缓冲区的大小
    memset(buffer, 0, SIZE);
}
```

##### 场景2：在sizeof的操作数内，对变量进行赋值或自增自减的操作。
- 修复示例：在sizeof操作数外对变量做赋值或者自增自减。
```cpp
#define INIT_NUM 1000

void TestGoodCase2()
{
    int32_t data = INIT_NUM;
    data++;
    size_t size = sizeof(data);             // 符合
    printf("%zu\n", size);
}
```

### ❌ 错误示例

##### 场景1：将指针当做数组进行sizeof操作时，返回的是指针的内存大小，而不是指针指向对象的大小。
- 错误示例：

```C
#define SIZE 1000

void TestBadCase1()
{
    char path[MAX_PATH];
    char *buffer = (char *)malloc(SIZE);
    ...
    memset(path, 0, sizeof(path));

    // 不符合：错误使用指针的内存大小
    memset(buffer, 0, sizeof(buffer));
}
```

##### 场景2：在sizeof的操作数内，对变量进行赋值或自增自减的操作。
- 错误示例：
```C
#define INIT_NUM 1000

void TestBadCase2()
{
    int32_t data;
    size_t size1 = sizeof(data = INIT_NUM); // 不符合：这里data没有被赋值
    size_t size2 = sizeof(data++);          // 不符合：这里data不会自增
    printf("%zu, %zu\n", size1, size2);
}
```

---

## 规则 R303 - WordsTool.288 全网最低价

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R304 - WordsTool.247 首选

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R305 - WordsTool.92 GatewayInfo

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R306 - G.FMT.10-CPP 函数的返回类型及修饰符与函数名同行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 函数返回值及修饰符与函数名调整到同一行。

---

## 规则 R307 - WordsTool.41 CarProperty

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R308 - WordsTool.37 CarAppFocusManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R309 - 超大圈复杂度[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1121 |

---

## 规则 R310 - WordsTool.315 黄赌毒

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R311 - WordsTool.292 纯天然

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R312 - WordsTool.294 全面

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R313 - WordsTool.144 NEURALA

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R314 - WordsTool.259 至尊

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R315 - G.CLS.10-CPP 通过基类指针释放派生类时，必须将基类中析构函数声明为虚函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1079 |

**修改建议**: 如果类作为多态基类使用，析构函数需声明为虚函数。

### ✅ 正确示例

##### 场景1：基类的析构函数声明为`非虚函数`，导致派生类数据的内存泄漏。
- 修复示例：

```cpp
class Base {
public:
    Base() = default;
    // 符合：基类的析构函数声明为`虚函数`
    virtual ~Base()
    {
        std::cout << "~Base" << std::endl;
    }
    virtual std::string GetVersion() = 0;
};

class Derived : public Base {
public:
    Derived()
    {
        constexpr size_t numberCount = 100;
        numbers = new int[numberCount];
    }

    // 在重写虚函数时应明确指定override或final
    ~Derived() override
    {
        delete[] numbers;
        std::cout << "~Derived" << std::endl;
    }

    std::string GetVersion() override
    {
        return std::string("hello!");
    }

private:
    int* numbers;
};

void Foo()
{
    Base* base = new Derived();
    delete base; // 先调用基类的析构函数，再调用派生类的析构函数，不存在内存泄漏
}
```

### ❌ 错误示例

##### 场景1：基类的析构函数声明为`非虚函数`，导致派生类数据的内存泄漏。
- 错误示例：

```cpp
class Base {
public:
    Base() = default;
    // 不符合：基类的析构函数声明为`非虚函数`
    ~Base()
    {
        std::cout << "~Base" << std::endl;
    }
    virtual std::string GetVersion() = 0;
};

class Derived : public Base {
public:
    Derived()
    {
        constexpr size_t numberCount = 100;
        numbers = new int[numberCount];
    }

    ~Derived()
    {
        delete[] numbers;
        std::cout << "~Derived" << std::endl;
    }

    std::string GetVersion() override
    {
        return std::string("hello!");
    }

private:
    int* numbers;
};

void Foo()
{
    Base* base = new Derived();
    delete base;                // 调用的是 Base 的析构函数，造成资源泄漏
}
```

---

## 规则 R316 - G.STD.15-CPP 禁止外部可控数据作为进程启动函数的参数或者作为dlopen/LoadLibrary等模块加载函数的参数

| 字段 | 内容 |
|------|------|
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-78 |

**修改建议**: 优先考虑使用C标准函数实现需要的功能。如果确实需要使用这些函数，请使用白名单机制确保这些函数的参数不受任何外来数据的影响

### ✅ 正确示例

如下代码中，使用C++17提供的文件复制函数实现了文件复制的功能，避免了对 cp 或 cat 命令的调用。需要注意的是，为简化描述，下面代码仅供参考。

```c
bool WriteDataToFile(const std::string& dstFilePath, const std::string& srcFilePath)
{
  std::error_code errorCode;
  bool success = std::filesystem::copy_file(srcFilePath, dstFilePath, errorCode);
  if (!success) {
   ... // 错误处理
 }
  return success;
}
```

如果确实需要调用单个命令，应使用exec*函数来实现参数化调用，并对调用的命令实施白名单管理。同时应避免使用execlp、execvp、execvpe函数，因为这几个函数依赖外部的PATH环境变量。此时，外部输入的fileName仅作为some_tool命令的参数，没有命令注入的风险。

```c
pid_t pid;
char* const envp[] = {nullptr};
...
std::string fileName = GetDirNameFromRemote();
...
pid = fork();
if (pid < 0) {
  ... // 错误处理
} else if (pid == 0) {
  // 使用some_tool对指定文件进行加工
  execle("/bin/some_tool", "some_tool", fileName.c_str(), nullptr, envp);
  _Exit(-1);
}
...
```

在必须使用system等命令解析器执行命令时，应对输入的命令字符串基于合理的白名单检查，避免命令注入。

```c
std::string cmd = GetCmdFromRemote();

// 使用白名单检查命令是否合法，仅允许"some_tool_a", "some_tool_b"命令，外部无法随意控制
if (!IsValidCmd(cmd.c_str())) {
   ... // 错误处理
}
system(cmd.c_str());
...
```

### ❌ 错误示例

如下代码中，从外部获取数据后直接作为LoadLibrary函数的参数，有可能导致程序被植入木马。

```C
char* msg = GetMsgFromRemote();
LoadLibrary(msg);
```

如下代码中，使用 system() 函数执行 cmd 命令串来自外部，攻击者可以执行任意命令：
```C
std::string cmd = GetCmdFromRemote();
system(cmd.c_str());
```
如下代码中，使用 system() 函数执行 cmd 命令串的一部分来自外部，攻击者可能输入  some dir;reboot 字符串，创造成系统重启：
```C
std::string name = GetDirNameFromRemote();
std::string cmd{"ls " + name};
system(cmd.c_str());
```

使用exec系列函数来避免命令注入时，注意exec系列函数中的path、file参数禁止使用命令解析器(如/bin/sh)。

```C
int execl(const char* path, const char* arg, ...);
int execlp(const char* file, const char* arg, ...);
int execle(const char* path, const char* arg, ...);
int execv(const char* path, char* const argv[]);
int execvp(const char* file, char* const argv[]);
int execvpe(const char* file, char* const argv[], char* const envp[]);
```

例如，禁止如下使用方式：
```C
std::string cmd = GetDirNameFromRemote();
execl("/bin/sh", "sh", "-c", cmd.c_str(), nullptr);
```
在Linux下可以使用库函数，或者可以通过编写少量的代码来避免使用system函数调用命令，如mkdir() 函数可以实现 mkdir 命令的功能。

如下代码中，应该避免使用 cp 命令实现文件内容复制的功能。

```C
int WriteDataToFile(const char* dstFile, const char* srcFile)
{
  ...  // 入参的合法性校验
  std::ostringstream oss;
  oss << "cp " << srcFile << " " << dstFile;
  std::string cmd{oss.str()};
  system(cmd.c_str());
  ...
}
```

---

## 规则 R317 - WordsTool.126 libunwindstack

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R318 - 禁止使用内存操作类不安全函数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.21 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-242 |

**修改建议**: 使用安全函数替代危险函数。

### ✅ 正确示例

调用安全函数memcpy_s

```c
void riskyFunc_good(char* src)
{
    char dest[16] = {0};
    // 推荐使用安全函数，增加destMax参数，对目的缓冲区做保护
    memcpy_s(dest, sizeof(dest), p, strlen(src));
}
```

### ❌ 错误示例

调用危险函数memcpy

```C
void riskyFunc_bad(char* src)
{
    char dest[16] = {0};
    // 使用危险函数，目的缓冲区未做保护，若src的长度大于16，则会造成dest拷贝越界
    memcpy(dest, p, strlen(src));
}
```

---

## 规则 R319 - WordsTool.197 VoiceCallManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R320 - WordsTool.2 aapt2

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R321 - WordsTool.299 香港

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R322 - 声明一个带有外部链接的数组时，必须显式指定它的大小【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.ARR.07 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-129 |

**修改建议**: 数组声明时，同时显式指定其大小，如：

1. 固定长度数组

```c

extern int g_array[MAX_LEN]; 

```

2. 需要通过计算的数组长度，注意**数组和数组长度参数**的声明放一起，中间不要有间隔。

```c

const char g_array[];

const size_t g_arrayLen;

```

### ✅ 正确示例

##### 场景1：没有显式指定数组大小
- 修复示例：

```c
// in foo.h
extern int g_array[MAX_LEN];   // 符合：显式指定了数组大小
```

- 修复示例：

```c
// in foo.h
const char g_array[];
const size_t g_arrayLen; // 符合：显式指定了数组大小，且和数组声明之间无间隔
```

### ❌ 错误示例

##### 场景1：没有显式指定数组大小
- 错误示例：

```c
// in foo.h
extern int g_array[];     // 不符合：没有显式指定数组大小
```

---

## 规则 R323 - 调用格式化输入/输出函数时，使用有效的格式字符串【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.03 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-628 |

**修改建议**: 确保format函数参数个数和实际参数个数一致。

### ✅ 正确示例

正确的做法是确保printf()函数的实参匹配format的转换指示符。

```c
void Foo(void)
{
  const char *infoMsg = "Information seed to user.";
  int infoLevel = 3;
  ...
  printf("infoLevel: %d, infoMsg: %s\n", infoLevel, infoMsg);
  ...
}
```

### ❌ 错误示例

如下代码示例中，printf()的实参infoLevel类型与对应的转换指示符's'不匹配，正确的转换指示符要使用'd'。同样，实参infoMsg类型与对应的转换指示符'd'不匹配，正确的转换指示符要使用's'。

这些用法会使程序产生未定义行为，比如：printf()将把infoLevel实参解释为指针，试图从infoLevel包含的地址中读取一个字符串，从而发生非法访问。

```C
void Foo(void)
{
  const char *infoMsg = "Information seed to user.";
  int infoLevel = 3;
  ...
  printf("infoLevel: %s, infoMsg: %d\n", infoLevel, infoMsg);
  ...
}
```

---

## 规则 R324 - 用括号明确表达式的操作顺序，避免过分依赖默认优先级【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.EXP.04 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-783 |

**修改建议**: 添加括号来明确表达式的操作顺序。

### ✅ 正确示例

##### 场景1：位操作符没有加括号
- 修复示例：

```cpp
c = (a & 0xFF) + b; // 符合：涉及位操作符，需要括号
```

### ❌ 错误示例

##### 场景1：位操作符没有加括号
- 错误示例：

```cpp
c = a & 0xFF + b; // 不符合
```

---

## 规则 R325 - WordsTool.84 EuiccConnector

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R326 - WordsTool.183 tombstone

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R327 - WordsTool.223 最先进

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R328 - 一个断言只用于检查一个错误【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.05 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 一个断言只用于检查一个错误。

### ✅ 正确示例

##### 场景1：断言同时校验多个错误。
- 修复示例：如果要校验多个错误，应该将每个错误分开，一个断言只用于检查一个错误。

```c
    int Foo(int *array, size_t size)
    {
        ASSERT(array != NULL);          // 符合：一个断言只用于检查一个错误
        ASSERT(size > 0);               // 符合：一个断言只用于检查一个错误
        ASSERT(size <= ARRAY_SIZE_MAX); // 符合：一个断言只用于检查一个错误
        ...
    }
```

### ❌ 错误示例

##### 场景1：断言同时校验多个错误。
- 错误示例：

```c
    int Foo(int *array, size_t size)
    {
        ASSERT(array != NULL && size > 0 && size <= ARRAY_SIZE_MAX); // 不符合：在断言触发的时候，无法判断到底是哪一个错误触发了断言
        ...
    }
```

---

## 规则 R329 - WordsTool.314 地图

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R330 - WordsTool.309 妖魔鬼怪

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R331 - WordsTool.298 Atomic Ability

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R332 - 不要声明或定义保留的标识符【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.DCL.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: 修改标识符名称。

### ✅ 正确示例

##### 场景1：定义双下划线开头的标识符
- 修复示例：

```cpp
#define FUNC // 符合
```

##### 场景2：定义单下划线加一个大写字母开头
- 修复示例：

```cpp
#ifndef HEADER // 符合
#define HEADER

#endif
```

### ❌ 错误示例

##### 场景1：定义双下划线开头的标识符
- 错误示例：

```cpp
#define __FUNC__ // 不符合：双下划线的，或者以单下划线加一个大写字母开头的标识符，为实现保留
```

##### 场景2：定义单下划线加一个大写字母开头
- 错误示例：

```cpp
#ifndef _HEADER_ // 不符合：单下划线加一个大写字母开头
#define _HEADER_

#endif
```

---

## 规则 R333 - WordsTool.194 VM Reboot VM WatchDog

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R334 - 删除无效或永不执行的代码

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-561,1041 |

**修改建议**: 删除不可执行代码

### ✅ 正确示例

##### 场景1：return之后的代码永不执行
- 修复示例：

```cpp
// 符合
int Foo() {
    return 0;
}
```

##### 场景2：goto之后的代码永不执行
- 修复示例：
```cpp
// 符合
int Foo(int x, int y)
{
    y++;
    if (x < 10) {
        y++;
        return y;
    }
    return x;
}
```

##### 场景3：无条件的break导致循环只执行一次
- 修复示例：
```cpp
// 符合
void Foo(const char *array, uint32_t len)
{
    for (uint32_t i = 0; i < len; i++) {
        if (array[i] > LEN_MAX) {
            array[i] = 0;
        }
    }
}
```

### ❌ 错误示例

##### 场景1：return之后的代码永不执行
- 错误示例：

```cpp
int Foo() {
    return 0;
    Bar(); // 不符合：该行及以下代码永不执行
    return x;
}
```

##### 场景2：goto之后的代码永不执行
- 错误示例：

```cpp
int Foo(int x, int y)
{
    y++;
    goto out;
    if (x < 10) { // 不符合：该行及以下代码永不执行
        y++;
        return y;
    }
out:
    return x;
}
```

##### 场景3：无条件的break导致循环只执行一次
- 错误示例：

```cpp
void Foo(const char *array, uint32_t len)
{
    for (uint32_t i = 0; i < len; i++) {
        if (array[i] > LEN_MAX) {
            array[i] = 0;
        }
        break; // 不符合：循环只执行一次就退出，循环递增i++没有执行过
    }
}
```

---

## 规则 R335 - 禁止使用alloca()函数申请栈上内存

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.10 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用alloca函数，请使用malloc从堆中动态分配内存。

### ✅ 正确示例

使用malloc()函数

```c
// 使用malloc()函数
char *newPtr = (char *)malloc(NEW_SIZE);
if (newPtr == NULL) {
  ... // 错误处理
}
errno_t ret = memcpy_s(newPtr, NEW_SIZE, oldPtr, oldSize);
... // 校验ret，确保安全函数执行成功
... // 返回前，释放oldPtr
```

### ❌ 错误示例

使用了alloca函数

```C
void use_alloca()
{
    /* POTENTIAL FLAW: Forbid use alloca() */
    int *p = (int *)alloca(sizeof(int) * 10);
    free(p);
    return;
}
```

---

## 规则 R336 - WordsTool.94 GMV

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R337 - 只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数--检查用户自定义类安全函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.15 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要自定义安全函数。

### ✅ 正确示例

##### 场景2：自定义安全函数strncpy_s。
- 修复示例：不能自定义安全函数，只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数。

```cpp
略
```

##### 场景1：自定义安全函数。
- 修复示例：不能自定义安全函数，只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数。
```c
略
```

### ❌ 错误示例

##### 场景1：自定义安全函数memcpy_s。
- 错误示例：

```c
// 不符合：和华为安全函数同名
void memcpy_s(char *dest, size_t destMax, char *src, size_t count)
{
    ...
}

// 不符合：包含华为安全函数名
void CUS_memcpy_s(char *dest, size_t destMax, char *src, size_t count)
{
    ...
}
```

##### 场景2：自定义安全函数strncpy_s。
- 错误示例：
```c
// 不符合：和华为安全函数同名
void strncpy_s(char *strDest, const char *strSrc, size_t count)
{
    ...
}
```

##### 场景3：自定义安全函数。
- 错误示例：

```c
// 不符合：自定义安全函数
void Memcpy_s(void *dest, unsigned int destMax, const void *src, unsigned int count)
{
    if (destMax == 0 || destMax > SECUREC_MEM_MAX_LEN) {
        return;
    }
    if (dest == NULL || src == NULL) {
        return;
    }
    if (count > destMax) {
        return;
    }
    if (dest == src) {
        return;
    }
    if (((uint32_t)dest > (uint32_t)src && (uint32_t)dest < (uint32_t)((uint8_t *)src + count)) ||
        ((uint32_t)src > (uint32_t)dest && (uint32_t)src < (uint32_t)((uint8_t *)dest + count))) {
        return;
    }
    memcpy(dest, src, count);
    return;
}
```

---

## 规则 R338 - 宏定义不应依赖宏外部的局部变量名【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.10 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 1. 将需要引用的局部变量作为宏参数传递进来。

2. 将宏定义中引用外部局部变量的代码分离出去。

### ✅ 正确示例

##### 场景1：宏依赖外部局部变量
- 修复示例1：

```cpp
// 符合：将需要引用的局部变量作为宏参数传递进来
#define INIT(ret, x) do { \
    ret = (x)->y->length; \
} while (0)

...
INIT(count, msg);
```

- 修复示例2：

```cpp
// 符合：将宏定义中引用外部局部变量的代码分离出去
#define INIT(x) ((x)->y->length)

...
int count = INIT(msg);
```

### ❌ 错误示例

##### 场景1：宏依赖外部局部变量
- 错误示例：

```cpp
// 不符合：宏依赖外部局部变量count
#define INIT(x) do { \
    count = (x)->y->length; \
} while (0)

...
int count;
INIT(msg);
```

---

## 规则 R339 - WordsTool.234 世界级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R340 - 一行只有一条语句【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.04 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 将语句拆分到多行，一行只有一条语句。

### ✅ 正确示例

##### 场景1：多个变量声明放在同一行
- 修复示例：

```cpp
int count = 10;                          // 符合
bool isCompleted = false;                // 符合

int a = 0;                               // 符合
int b = 0;                               // 符合

char *str = nullptr;                     // 符合
char ch;                                 // 符合
char arr[10];                            // 符合

int x;
int y;
...
x = 1;                                   // 符合
y = 2;                                   // 符合
```

##### 场景2：一行多个语句
- 修复示例：

```cpp
void Func(int a, int b)
{
    if (b > 6) {
        a = b; // 符合
        b--;   // 符合
    }
}
```

### ❌ 错误示例

##### 场景1：多个变量声明放在同一行
- 错误示例：

```cpp
int count = 10; bool isCompleted = false; // 不符合：多个变量初始化需要分开放在多行

char *str, ch, arr[10];                   // 不符合：多个变量定义且类型不同，容易产生误解
int a = 0, b = 0;                         // 不符合：多个变量定义需要分开放在多行

int x;
int y;
...
x = 1; y = 2;                             // 不符合：一行中存在多个赋值语句
```

##### 场景2：一行多个语句
- 错误示例：

```cpp
void Func(int a, int b)
{
    if (b > 6) {
        a = b; b--; // 不符合
    }
}
```

---

## 规则 R341 - WordsTool.76 dex2oat

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R342 - WordsTool.311 枪杀

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R343 - 禁止宏调用参数中出现预编译指令【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.08 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-758 |

**修改建议**: 宏参数不要出现预编译指令，可改为在每个预编译指令下均调用一次宏。

### ✅ 正确示例

##### 场景1：宏调用参数中出现预编译指令`#ifdef`
- 修复示例：

```cpp
#define WRITE_LOG(X)  printf("%s\n", #X)

int Foo(void)
{
#ifdef PLATFORM1
    WRITE_LOG("Notice: Something error.");  // 符合：改为在每个预编译指令下均调用一次宏
#else
    WRITE_LOG("Code: 4567");                // 符合
#endif
}
```

##### 场景2：宏调用参数中出现预编译指令`#define`
- 修复示例：

```cpp
#define WRITE_LOG(X)  printf("%s\n", #X)
#define ERR_INFO "Notice: Something error." // 宏在函数外定义

int Foo(void)
{
    WRITE_LOG(ERR_INFO); // 符合
    ...
}
```

### ❌ 错误示例

##### 场景1：宏调用参数中出现预编译指令`#ifdef`
- 错误示例：

```cpp
#define WRITE_LOG(X)  printf("%s\n", #X)

int Foo(void)
{
    // 不符合：宏调用参数中出现预编译指令
    WRITE_LOG(
#ifdef PLATFORM1
    "Notice: Something error."
#else
    "Code: 4567"
#endif
    );
}
```

##### 场景2：宏调用参数中出现预编译指令`#define`
- 错误示例：

```cpp
#define WRITE_LOG(X)  printf("%s\n", #X)

int Foo(void)
{
    // 不符合：宏调用参数中出现预编译指令
    WRITE_LOG(
#define ERR_INFO "Notice: Something error."
        ERR_INFO
    );
    ...
}
```

---

## 规则 R344 - WordsTool.25 bicdriod

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R345 - WordsTool.268 前所未见

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R346 - WordsTool.5 Accessibility

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R347 - WordsTool.44 Carservice

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R348 - WordsTool.78 DriverCall

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R349 - WordsTool.219 最美

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R350 - WordsTool.266 史无前例

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R351 - WordsTool.174 SoundTrigger

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R352 - G.FMT.15-CPP 声明中的非类型描述符应该在类型描述符左边

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 非类型描述符（如：static、virtual、volatile、extern）放在类型描述符的左边。

### ✅ 正确示例

##### 场景1：非类型描述符放在类型描述符右边
- 修复示例：

```cpp
static int i;       // 符合：static 放在 int 左边
virtual void Fun(); // 符合：virtual 放在 void 左边
volatile int k;     // 符合
extern void Bar();  // 符合
```

### ❌ 错误示例

##### 场景1：非类型描述符放在类型描述符右边
- 错误示例：

```cpp
int static i;       // 不符合
void virtual Fun(); // 不符合
int volatile k;     // 不符合
void extern Bar();  // 不符合
```

---

## 规则 R353 - WordsTool.300 澳门

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R354 - 特殊词汇

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.10 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R355 - G.FMT.06-CPP 换行时将操作符留在行末，新行缩进一层或进行同类对齐--操作符换行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求进行对齐。

### ✅ 正确示例

##### 场景1：换行时二元操作符放在行首
- 修复示例：

```cpp
void Func(int32_t val1, int32_t val2)
{
    int32_t sum = val1 + // 符合：换行时'+'位于行末
        val2;
    ...
}
```

### ❌ 错误示例

##### 场景1：换行时二元操作符放在行首
- 错误示例：

```cpp
void Func(int32_t val1, int32_t val2)
{
    int32_t sum = val1
        + val2; // 不符合：换行时'+'位于行首
    ...
}
```

---

## 规则 R356 - 二进制文件

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.1 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R357 - G.RES.12-CPP 自定义new/delete操作符需要配对定义，且行为与被替换的操作符一致

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-401,762 |

**修改建议**: 1. 如果自定义了`operator new`，必须同时自定义对应的`operator delete`。

2. 如果自定义了`operator new[]`，必须同时自定义对应的`operator delete[]`。

### ✅ 正确示例

##### 场景1：自定义了`operator new`，但是没有自定义对应的`operator delete`
- 修复示例：

```cpp
// 符合：配对定义new和delete
struct S {
    static void* operator new(size_t size)
    {
        ... // 自定义操作
    }

    static void operator delete(void* ptr) noexcept
    {
        ... // 自定义操作
    }

    static void operator delete(void* ptr, size_t size) noexcept  // C++14
    {
        ... // 自定义操作
    }
};
```

### ❌ 错误示例

##### 场景1：自定义了`operator new`，但是没有自定义对应的`operator delete`
- 错误示例：

```cpp
// 不符合：如果自定义了 operator new，必须同时自定义对应的 operator delete
struct S {
    static void* operator new(size_t size)
    {
        ... // 自定义操作
    }
};
```

---

## 规则 R358 - WordsTool.198 VUE

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R359 - 正确设置安全函数中的destMax参数--检查destMax和count参数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.12 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 正确设置memcpy_s、strcpy_s等函数的destMax和count参数。

### ❌ 错误示例

以下代码，destBuff跨越到不可访问内存，属于误用：

```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
memcpy_s(destBuff, 0x7fffffff, src, srcLen); // 不符合
```

destMax参数设置原则：

（为聚焦于说明destMax的用法，示例代码中省略了安全函数的返回值检查以及其他检查）

1. destBuff 为 char destBuff[BUFF_SIZE] 形式的局部变量的情况

1.1 使用时，destMax必须设置为 sizeof(destBuff) 或 BUFF_SIZE
【反例】
```C
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
...
memcpy_s(destBuff, 100, src, srcLen);       // 不符合
memcpy_s(destBuff, srcLen, src, srcLen);     // 不符合
```
【正例】
```c
#define BUFF_SIZE 100
...
char destBuff[BUFF_SIZE];
char *src = ...
size_t srcLen = ...
char strDest[BUFF_SIZE];
...
memcpy_s(destBuff, sizeof(destBuff), src, srcLen);   // 符合
memcpy_s(destBuff, BUFF_SIZE, src, srcLen);           // 符合
sprintf_s(strDest, sizeof(strDest), "Hello, world"); // 符合
...
memset_s(strDest, BUFF_SIZE, 0, BUFF_SIZE);           // 符合
scanf_s("%s", strDest, sizeof(strDest));             // 符合
```
1.2 如果 destBuff 作为参数跨函数传递，必须将 destBuff 的实际大小作为参数进行传递

【反例】
```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, 100);   // 不符合
    ParseBuff2(destBuff);       // 不符合：必须增加destMax参数
    ...
}
int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, BUFF_SIZE, src, srcLen);         // 不符合
    memcpy_s(destBuff, sizeof(destBuff), src, srcLen); // 不符合
    memcpy_s(destBuff, 100, src, srcLen);               // 不符合
    memcpy_s(destBuff, srcLen, src, srcLen);           // 不符合
  ...
}
```

【正例】

```c
#define BUFF_SIZE 100
int Foo(void)
{
    char destBuff[BUFF_SIZE];
    ...
    ParseBuff(destBuff, BUFF_SIZE); // 符合：传递BUFF_SIZE
    ...
}

int ParseBuff(char *destBuff, size_t destMax)
{
    char *src = ...
    size_t srcLen = ...
    memcpy_s(destBuff, destMax, src, srcLen);   // 符合
    ...
}
```

---

## 规则 R360 - G.EXP.14-CPP 使用由C++提供的类型转换操作

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-704,1076 |

**修改建议**: C++转换操作符用法说明参考如下，请根据业务场景合理选择：

- dynamic_cast：主要用于继承体系下行转换，该转换具有类型检查的功能。应做好基类和派生类的设计，合理使用dynamic_cast:

    1. dynamic_cast的出现一般说明基类和派生类设计出现了问题，派生类破坏了基类的契约，不得不通过dynamic_cast转换到派生类进行特殊处理，这个时候更希望来改善类的设计，而不是通过dynamic_cast来解决问题。

    2. 如果强制转换不可避免，则应优先使用dynamic_cast，而不是使用static_cast，因为编译器将在运行时检查强制转换的有效性。

- static_cast：和C风格转换相似可做值的强制转换，或上行转换(把派生类的指针或引用转换成基类的指针或引用)。如果是纯粹的算术转换，那么可以使用大括号初始化方式转换。

- reinterpret_cast：用于转换不相关的类型，是一种不安全的转换，应尽量少用reinterpret_cast。

- const_cast：用于移除对象的const属性，使对象变得可修改，这样会破坏数据的不变性，应尽量少用const_cast。

### ✅ 正确示例

##### 场景1：使用C风格强转，将基类转换为派生类
- 修复示例：

```cpp
class Base { ... };
class Derived : public Base { ... };

void Foo(Base *b)
{
    Derived *d = dynamic_cast<Derived *>(b);  // 符合：dynamic_cast 主要用于继承体系下行转换
}
```

##### 场景2：使用C风格的强转，将整型转换成另一种整型
- 修复示例：

```cpp
double a = 1.5;
int i = static_cast<int>(a); // 符合：static_cast 可做值的强制转换
```

### ❌ 错误示例

##### 场景1：使用C风格强转，将基类转换为派生类
- 错误示例：

```cpp
class Base { ... };
class Derived : public Base { ... };

void Foo(Base *b)
{
    Derived *d = (Derived *)b;  // 不符合：C风格强转，不安全
}
```

##### 场景2：使用C风格的强转，将整型转换成另一种整型
- 错误示例：

```cpp
double a = 1.5;
int i = (int)a; // 不符合
```

---

## 规则 R361 - G.FMT.16-CPP 用空格突出关键字和重要信息--一元表达式

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：! 和变量之间有空格
- 修复示例1：

```cpp
if (!bool_value) {           // 符合：移除多余的空格
    ...
}
```

##### 场景2：& 和变量之间有空格
- 修复示例1：
```cpp
char c;
char *p = &c;               // 符合：移除多余的空格
```

### ❌ 错误示例

##### 场景1：! 和变量之间有空格
- 错误示例：

```cpp
if (! bool_value) {          // 不符合：'!' 和 bool_value 之间有空格
    ...
}
```

##### 场景2：& 和变量之间有空格
- 错误示例：

```cpp
char c;
char *p = & c;              // 不符合：'&' 和 c 之间有空格
```

---

## 规则 R362 - WordsTool.166 RN

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R363 - 超大深度函数[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1124 |

---

## 规则 R364 - G.FMT.02-CPP 使用空格进行缩进，每次缩进4个空格

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求进行缩进。

---

## 规则 R365 - G.CLS.08-CPP delete操作符、移动构造函数、移动赋值操作符、swap函数应该有noexcept声明

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 添加noexcept声明

---

## 规则 R366 - WordsTool.263 引领者

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R367 - WordsTool.69 DcController

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R368 - WordsTool.271 最强

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R369 - WordsTool.61 CXCallController

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R370 - WordsTool.240 绝佳

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R371 - G.ERR.03-CPP 以左值引用的形式捕获异常

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-754,755 |

**修改建议**: 改成以左值引用形式捕获异常。

### ✅ 正确示例

##### 场景1：按值捕获基类，导致派生类对象被切片。
- 修复示例：按引用捕获。

```cpp
try {
    throw BarException();
} catch (const FooException& e) {            // 符合：按引用捕获，此时不会切片
    ...
}
try {
    throw BarException();
} catch (FooException& e) {                  // 符合：按非const引用捕获
    e.AddMoreInformation("some info");
    throw;
}
```

### ❌ 错误示例

##### 场景1：按值捕获基类，导致派生类对象被切片。
- 错误示例：

```cpp
class FooException : public std::exception {
    ...
};
class BarException : public FooException {
    ...
};

try {
    throw BarException();
} catch (FooException e) {                   // 不符合：被切片
    ...
}
```

---

## 规则 R372 - WordsTool.123 JetPlayer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R373 - 用空格突出关键字和重要信息--关键信息【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 1. 清除行尾空格，IDE可设置**保存文件自动删除行尾多余空格**。

2. 清除小括号内部两侧的空格。

3. 逗号，分号，冒号（不含三元操作符和表示位域的冒号）前的空格清除，其后需有空格。

4. `#include`指令与文件路径之间需要有空格。


建议通过格式化工具自动修复。

### ✅ 正确示例

##### 场景1：行尾有空格
- 修复示例1：

```cpp
// 符合：清除行尾空格
void Foo(int x);
```

##### 场景2：小括号内两侧有空格
- 修复示例1：

```cpp
void Foo(int x);    // 符合：清除小括号内部两侧的空格
```
##### 场景3：逗号，分号，冒号前有空格
- 修复示例1：

```cpp
// 符合：逗号，分号，冒号（不含三元操作符和表示位域的冒号）前无需空格，后需要空格
void Foo(int x, int y, int z);
```
##### 场景4：#include 后无空格
- 修复示例1：

```cpp
#include <stdio.h>  // 符合：#include指令后加上空格
```

### ❌ 错误示例

##### 场景1：行尾有空格
- 错误示例：

```cpp
// 不符合：行尾有空格
void Foo(int x);
```

##### 场景2：小括号内两侧有空格
- 错误示例：

```cpp
void Foo( int x );  // 不符合：小括号内两侧有空格
```
##### 场景3：逗号，分号，冒号前有空格
- 错误示例：

```cpp
// 不符合：第一个逗号前有多余的空格，第二个逗号后未加空格
void Foo(int x ,int y,int z);
```
##### 场景4：#include 后无空格
- 错误示例：

```cpp
#include<stdio.h>  // 不符合：#include指令后无空格
```

---

## 规则 R374 - WordsTool.225 最高优惠

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R375 - G.STD.10-CPP 在不需要修改迭代器指向的对象时，应使用const_iterator

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 在不需要修改迭代器指向的对象时（如只读取对象的值，且仅使用对象的const方法），应使用`const_iterator`，如：C++11开始提供的cbegin()、cend()方法。

### ✅ 正确示例

##### 场景1：没有对元素的内容进行修改
- 修复示例1：使用C++11开始提供的cbegin()、cend()方法。

```c
++
for (auto iter = c.cbegin(); iter != c.cend(); ++iter) { // 符合
    std::cout << *iter << std::endl;
}
```

- 修复示例2：使用C++17提供了std::as_const

```c++
for (auto& item : std::as_const(c)) { // 符合
    std::cout << item << std::endl;
}
```

### ❌ 错误示例

##### 场景1：没有对元素的内容进行修改
- 错误示例：

```c
++
// 不符合：代码没有对元素的内容进行修改，应使用cbegin()和cend()
for (auto iter = c.begin(); iter != c.end(); ++iter) {
    std::cout << *iter << std::endl;
}
```

---

## 规则 R376 - WordsTool.212 quick application

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R377 - WordsTool.58 CTSubscriber

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R378 - 不要在共享目录中创建临时文件【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FIL.03 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-379 |

**修改建议**: 不要在共享目录中创建临时文件。

### ✅ 正确示例

##### 场景1：在系统共享目录中创建临时文件。
- 修复示例：

```c
// 临时文件名不硬编码
char *filename = GetFileName();
...
sprintf_s(path, sizeof(path), "/home/zhangsanproject/%s", filename);
// 符合：临时文件不能在共享目录中创建，应该在进程的独享目录中
FILE *fp = fopen(path, "wb+");
if (fp == NULL) {
    ... // 错误处理
}
...
```

### ❌ 错误示例

##### 场景1：在系统共享目录中创建临时文件。
- 错误示例：

```c
// 不符合：1.在系统共享目录中创建临时文件；2.临时文件名硬编码
FILE *fp = fopen("/tmp/data", "wb+");
if (fp == NULL) {
    ... // 错误处理
}
...
```

---

## 规则 R379 - 禁用rand函数产生用于安全用途的伪随机数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-338 |

**修改建议**: 1. 加解密场景必须使用安全随机数（非加解密场景可按误报处理）；
2. IPSI组件的CRYPT_random，须确保开启了NIST SP 800-90A标准的DRBG后才可使用。

### ✅ 正确示例

在类Unix平台上，可以使用/dev/random文件得到随机数。需要注意的是，设备刚启动时，由于硬件输入的熵可能不足，读取该接口可能产生阻塞问题。

### ❌ 错误示例

程序员期望生成一个唯一的不可被猜测的HTTP会话ID，但该ID是通过调用rand()函数产生的数字随机数，它的ID是可猜测的，并且随机性有限。

---

## 规则 R380 - WordsTool.255 王牌

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R381 - WordsTool.89 firebase

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R382 - FossScan.1 OpenSource Software

| 字段 | 内容 |
|------|------|
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级,IDE级 |

**修改建议**: 无

### ✅ 正确示例

无

### ❌ 错误示例

无

---

## 规则 R383 - WordsTool.111 iOS Background Modes

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R384 - 用空格突出关键字和重要信息--一元表达式【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.11 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 一元操作符（`&`，`*`，`+`，`‐`，`~`，`!`）之后不加空格，移除多余的空格。


建议通过格式化工具自动修复。

### ✅ 正确示例

##### 场景1：`!` 和变量之间有空格
- 修复示例1：

```cpp
if (!bool_value) {           // 符合：移除多余的空格
    ...
}
```

##### 场景2：`&` 和变量之间有空格
- 修复示例1：

```cpp
char c;
char *p = &c;               // 符合：移除多余的空格
```

### ❌ 错误示例

##### 场景1：`!` 和变量之间有空格
- 错误示例：

```cpp
if (! bool_value) {          // 不符合：'!' 和 bool_value 之间有空格
    ...
}
```

##### 场景2：`&` 和变量之间有空格
- 错误示例：

```cpp
char c;
char *p = & c;              // 不符合：'&' 和 c 之间有空格
```

---

## 规则 R385 - 行宽不超过 120 个字符【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 行宽超过120个字符要进行换行，换行请参考[G.FMT.06 换行时将操作符留在行末，新行缩进一层或进行同类对齐]。

### ✅ 正确示例

##### 场景1：一行超过120个字符
- 修复示例：

```cpp
void Foo()
{
    int resultFileNumbersX = resultFileNumbers1 + resultFileNumbers2 + resultFileNumbers3 +
        resultFileNumbers4 + resultFileNumbers5 + resultFileNumbers6 + resultFileNumbers7; // 符合，未超过120个字符
    int resultFileNumbersY = resultFileNumbers1 + resultFileNumbers2; // 符合，未超过120个字符
}
```

### ❌ 错误示例

##### 场景1：一行超过120个字符
- 错误示例：

```cpp
void Foo()
{
    int resultFileNumbersX = resultFileNumbers1 + resultFileNumbers2 + resultFileNumbers3 + resultFileNumbers4 + resultFileNumbers5 + resultFileNumbers6 + resultFileNumbers7; // 不符合，超过120个字符
    int resultFileNumbersY = resultFileNumbers1 + resultFileNumbers2; // 符合，未超过120个字符
}
```

---

## 规则 R386 - 使用统一的命名风格【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.NAM.01 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: 修改标识符名称。

### ✅ 正确示例

##### 场景1：选择驼峰命名风格，但是使用时没有遵循
- 修复示例：遵循驼峰命名风格。

```cpp
struct StrType {                            // 符合：结构体类型使用“大驼峰”
    int typeMember;                         // 符合：结构体中字段使用“小驼峰”
};

void Compare(int leftVal, int rightVal);    // 符合：函数大驼峰，参数小驼峰

char * const VERSION = "V100";              // 符合：常量用全大写下划线分割
```

##### 场景2：全局变量选择驼峰命名风格，但是使用时没有遵循
- 修复示例：

```cpp
int g_variable;             // 符合：全局变量，带g_前缀的小驼峰
```

### ❌ 错误示例

##### 场景1：选择驼峰命名风格，但是使用时没有遵循
- 错误示例：

```cpp
struct strType {                            // 不符合
    int Type_Member;                        // 不符合
};

void compare(int left_val, int right_val);  // 不符合

char * const version = "V100";              // 不符合
```

##### 场景2：全局变量选择驼峰命名风格，但是使用时没有遵循
- 错误示例：

```cpp
int Global_variable = 7;    // 不符合
```

---

## 规则 R387 - G.CLS.15-CPP 禁止重载逗号操作符、&&操作符和||操作符

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-480,768 |

**修改建议**: 不要重载逗号操作符、&&操作符和||操作符

### ✅ 正确示例

##### 场景1：重载逗号操作符
- 修复示例：禁止重载逗号操作符。
略
##### 场景2：重载&&操作符和||操作符
- 修复示例：禁止重载&&操作符和||操作符。
略

### ❌ 错误示例

##### 场景1：重载逗号操作符
- 错误示例：

```cpp
A operator , (const A &other) const // 不符合
{
    return other;
}
```

##### 场景2：重载&&操作符和||操作符
- 错误示例：
```cpp
class A {
public:
    explicit A(int a) : m(a) {}
    ~A() = default;
    bool operator && (const A &other) const // 不符合
    {
        return m && other.m;
    }
    bool operator || (const A &other) const // 不符合
    {
        return m || other.m;
    }

private:
    int m;
};
```

---

## 规则 R388 - WordsTool.290 无敌

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R389 - 内存中的敏感信息使用完毕后立即清0【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.MEM.04 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-226 |

**修改建议**: 内存中的敏感信息使用完毕后立即清零，关键字包括password、psw、pwd、passwd

### ✅ 正确示例

##### 场景1：内存中的敏感信息使用完毕后没有清零

使用含有敏感信息的局部变量（指针或数组），在退出该变量作用域前没有清除敏感信息的情况。
- 修复示例：使用`memset_s`对敏感信息清零

```c
  void TestGood()
  {
      char psw[10] = {0};
      Use(psw);
      memset_s(psw, sizeof(psw), 0, sizeof(psw)); // 符合
  }
```

### ❌ 错误示例

##### 场景1：内存中的敏感信息使用完毕后没有清零

使用含有敏感信息的局部变量（指针或数组），在退出该变量作用域前没有清除敏感信息的情况。
- 错误示例：敏感信息`psw`使用完毕后没有立即清零

```c
  void TestBad()
  {
      char psw[10] = { 0 }; // 敏感信息相关变量
      Use(psw);
      /* POTENTIAL FLAW: the local variable 'psw' is sensitive information, it should be cleard by memset_s or VOS_memset_s
      before function end. */
  }
```

---

## 规则 R390 - WordsTool.31 Build Variant

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R391 - WordsTool.22 AudioState

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R392 - 禁止用断言检测程序在运行期间可能导致的错误，可能发生的错误要用错误处理代码来处理【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.AST.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-617 |

**修改建议**: 不要在发布版本上使用assert检查程序运行过程中发生的错误。

### ✅ 正确示例

##### 场景1：用断言检测程序在运行期间可能导致的错误。
- 修复示例：可能发生的错误且必须处理的情况要用错误处理代码来处理。

```c
FILE *fp = fopen(path, "r");
if (fp == NULL) {   // 符合
    ... // 错误处理
}

char *str = (char *)malloc(MAX_LINE);
if (str == NULL) {   // 符合
    ... // 错误处理
}

ReadLine(fp, str);
char *p = strstr(str, "age=");
if (p == NULL) {   // 符合
    ... // 错误处理
}

char *end = NULL;
long age = strtol(p + 4, &end, 10);
if (age <= 0) {   // 符合
    ... // 错误处理
}
```

### ❌ 错误示例

##### 场景1：用断言检测程序在运行期间可能导致的错误。
- 错误示例：

```c
FILE *fp = fopen(path, "r");
ASSERT(fp != NULL);  // 不符合：文件有可能打开失败

char *str = (char *)malloc(MAX_LINE);
ASSERT(str != NULL); // 不符合：内存有可能分配失败

ReadLine(fp, str);
char *p = strstr(str, "age=");
ASSERT(p != NULL);   // 不符合：文件中不一定存在该字符串

char *end = NULL;
long age = strtol(p + 4, &end, 10);
ASSERT(age > 0);     // 不符合：文件内容不一定符合预期
```

---

## 规则 R393 - WordsTool.211 快应用

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R394 - 查不同分支分别调用了危险函数和对应的安全函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-242 |

**修改建议**: 不同分支禁止同时调用危险函数和对应的安全函数。

### ✅ 正确示例

```C
// good
void test_good1(int a, char *deststr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    } else {
        snprintf_s(deststr, 100, "%s", "ccc");
    }
}

// good
void test_good2(int a, char *deststr, char *srcstr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    } else {
        memcpy(deststr, srcstr, 10);
    }
}

// good
void test_good3(int a, char *deststr, char *srcstr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    } else {
        memcpy(deststr, srcstr, 10);
    }

    if (a > 10) {
        memcpy_s(deststr, 10, srcstr, 10);
    } else {
        snprintf(deststr, "%s", "ych");
    }
}

// good
void test_good4(int a, char *deststr, char *srcstr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
        if (b > 2) {
            memcpy(deststr, srcstr, 10);
        } else {
            snprintf(deststr, "%s", "ych");
        }
    }
}

int main()
{
    return 0;
}
```

### ❌ 错误示例

```C
#include <stdio.h>

void test_bad1(int a, char *srcstr)
{
    char *deststr;
    if (a > 10) {
        memcpy(deststr, srcstr, 10);
        memcpy_s(deststr, 10, srcstr, 10);
    } else {
        /* if分支中使用了危险函数 */
        memcpy_s(deststr, 10, srcstr, 10); // error
        memcpy(deststr, srcstr, 10);
    }
}

void test_bad2(int a, char *deststr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    } else {
        /* if分支中使用了危险函数 */
        snprintf(deststr, 100, "%s", "ych"); // error
    }
}

void test_bad3(int a, char *deststr)
{
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    }

    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
    } else {
        /* if分支中使用了危险函数 */
        snprintf(deststr, 100, "%s", "ych"); // error
    }
}

// error
void test_bad4(int a, int b, char *deststr, char *srcstr)
{
    // int b =0;
    if (a > 10) {
        snprintf_s(deststr, 100, "%s", "ych");
        if (b > 2) {
            memcpy(deststr, srcstr, 10);
        } else {
            /* if分支中使用了危险函数 */
            memcpy_s(deststr, 10, srcstr, 10); // error
        }
    } else {
        /* if分支中使用了安全函数 */
        snprintf(deststr, "%s", "ych");
    }
}

typedef int (*PFUNC_MEMCPY)(void *dest, size_t destMax, const void *src, size_t count);

// error
void test_bad5(PFUNC_MEMCPY a, char *deststr)
{
    if (a == NULL) {
        snprintf(deststr, 100, "%s", "ych");
    } else if (a == snprintf_s) {
        /* if分支中使用了危险函数 */
        snprintf_s(deststr, 100, "%s", "ccc"); // error
        memcpy_s(deststr, 10, srcstr, 10);
    } else if (b == 1) {
        /* 分支 c == 2 使用了安全函数 */
        memcpy(deststr, srcstr, 10); // error
    } else if (c == 2) {
        /* 分支 b == 1 使用了危险函数 */
        memcpy_s(deststr, 10, srcstr, 10); // error
    } else {
        /* 分支 a == snprintf_s使用了危险函数 */
        snprintf(deststr, 100, "%s", "ych");
    }
}

// error
void test_bad6(int a, int b, char *deststr, char *srcstr)
{
    if (a > 0) {
        for (int i = 0; i < 10; i++) {
            memcpy_s(deststr, 10, srcstr, 10);
        }
    } else {
        /* 分支if 中使用了安全函数 */
        b = memcpy(deststr, srcstr, 10);
    }
}
```

---

## 规则 R395 - WordsTool.237 尖端

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R396 - WordsTool.175 Stagefright

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R397 - 弱加密算法

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1240 |

**修改建议**: 使用安全的加密函数

### ❌ 错误示例

使用了不安全的随机算法MD5、EVP_sha、xx_ecb、RSA_padding_add_XXX

```C
void weakEncryption_bad_01()
{
    char* ptr = xy_DES_C;
    // POTENTIAL FLAW:Insecure algorithm 'MD5' is called. It is recommended to use strong encryption algorithm.
    MD5(A, B, C);
    // POTENTIAL FLAW:Insecure algorithm 'EVP_sha' is called. It is recommended to use strong encryption algorithm.
    EVP_sha(xy_DES_C, y, z);
    // POTENTIAL FLAW:Insecure algorithm 'xx_ecb' is called. It is recommended to use strong encryption algorithm.
    xx_ecb(a, b, c);
    // POTENTIAL FLAW:Insecure algorithm 'RSA_padding_add_XXX' is called. It is recommended to use strong encryption
    // algorithm.
    RSA_padding_add_XXX(ptr, ptr);
}
```

---

## 规则 R398 - WordsTool.98 HIDL

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R399 - WordsTool.178 systrace

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R400 - WordsTool.218 最佳

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R401 - WordsTool.93 GMS

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R402 - WordsTool.13 apk

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R403 - WordsTool.267 绝无仅有

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R404 - WordsTool.242 极致

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R405 - WordsTool.245 超薄

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R406 - WordsTool.235 顶级

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R407 - 不要在共享目录中创建临时文件

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FIL.03 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-379 |

**修改建议**: 不要在共享目录中创建临时文件。

### ✅ 正确示例

```plaintext
Linux下的/tmp目录是一个所有用户都可以访问的共享目录，不应在该目录下创建仅由程序自身使用的临时文件。
```

### ❌ 错误示例

如下代码示例，程序在Linux系统的共享目录/tmp下创建临时文件来保存临时数据，且文件名是硬编码的。

由于文件名是硬编码的，因此是可预测的，攻击者只需用符号链接替换文件，然后链接所引用的目标文件就会被打开并写入新内容。

```C
void ProcData(const char *filename)
{
  FILE *fp = fopen(filename, "wb+");
  if (fp == NULL) {
   ... // 错误处理
 }
  ... // 写文件
  fclose(fp);
}
int main(void)
{
  // 不符合：1.在系统共享目录中创建临时文件；2.临时文件名硬编码
  char *pFile = "/tmp/data";
 ...
  ProcData(pFile);
 ...
  return 0;
}
```

---

## 规则 R408 - WordsTool.doc1

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R409 - WordsTool.246 首个

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R410 - WordsTool.106 InCallService

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R411 - WordsTool.307 末日

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R412 - 无README

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.8 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R413 - WordsTool.56 CTCarrier

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R414 - WordsTool.102IIccPhoneBook

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R415 - G.ERR.04-CPP 多个catch子句，前者不能隐藏后者

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-544,754 |

**修改建议**: 1. catch先捕获派生类，后捕获基类。

2. catch (...)放最后。

### ✅ 正确示例

##### 场景1：catch的顺序不正确，使得某些catch子句被隐藏。
- 修复示例：调整顺序，以便精确地处理各种异常.

```cpp
try {
    DoSomething()
} catch (const BarException& e) {       // 符合：先捕获派生类
    ...
} catch (const FooException& e) {       // 符合：后捕获基类
    ...
} catch (const SomeOtherException& e) {
    ...
} catch (...) {                         // 符合：最后是catch(...)
    ...
}
```

### ❌ 错误示例

##### 场景1：catch的顺序不正确，使得某些catch子句被隐藏。
- 错误示例：

```cpp
class FooException : public std::exception {
    ...
};
class BarException : public FooException {
    ...
};
class SomeOtherException : public std::exception {
    ...
};

try {
    DoSomething()
} catch (const FooException& e) {       // 不符合：使用基类会捕获所有的BarException
    ...
} catch (const BarException& e) {       // 这个子句永远不会被执行到
    ...
} catch (...) {                         // 不符合：这里会捕获所有的异常
    ...
} catch (const SomeOtherException& e) { // 这个子句也永远不会被执行到
    ...
}
```

---

## 规则 R416 - G.INC.09-CPP 头文件中禁止向全局命名空间中导入符号

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 1. 不要向头文件的全局命名空间导入命名空间，例如`using namespace xx;`。

2. 不要向头文件的全局命名空间导入单个符号，例如`using xx::yy;`。

3. 可以在局部作用域（例如类、函数、自定义命名空间等）中导入命名空间或单个符号。

### ✅ 正确示例

##### 场景1：在头文件中的全局命名空间中导入命名空间
- 修复示例1：

```cpp
// foo.h
namespace NS1 {
void NsCall();
...
}

namespace Foo {
void Foo()
{
    ...
    NS1::NsCall(); // 符合：不导入命名空间或符号，通过命名空间的名称访问
    ...
}
}
```

##### 场景2：在头文件中的全局命名空间中导入单个符号
- 修复示例1：

```cpp
// foo.h
namespace NS1 {
void NsCall();
...
}

namespace Foo {
void Foo()
{
    ...
    NS1::NsCall(); // 符合：不导入命名空间或符号，通过命名空间的名称访问
    ...
}
}
```

### ❌ 错误示例

##### 场景1：在头文件中的全局命名空间中导入命名空间
- 错误示例：

```cpp
// foo.h
namespace NS1 {
void NsCall();
...
}

using namespace NS1; // 不符合：向全局命名空间导入命名空间

namespace Foo {
void Foo()
{
    ...
    NsCall();
    ...
}
}
```

##### 场景2：在头文件中的全局命名空间中导入单个符号
- 错误示例：

```cpp
// foo.h
namespace NS1 {
void NsCall();
...
}

using NS1::NsCall; // 不符合：向全局命名空间导入单个符号

namespace Foo {
void Foo()
{
    ...
    NsCall();
    ...
}
}
```

---

## 规则 R417 - WordsTool.159 PSI

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R418 - WordsTool.86 eventlog

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R419 - G.FMT.06-CPP 换行时将操作符留在行末，新行缩进一层或进行同类对齐--函数声明参数换行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求进行对齐。

### ✅ 正确示例

##### 场景1：函数声明时参数列表换行时未缩进对齐
- 修复示例1：

```cpp
VOS_UINT32 Download(VOS_UINT32 type, VOS_CHAR *pData,
    VOS_UINT32 dataLen, VOS_UINT32 dataNum) // 符合：相对上一行缩进4空格
```

- 修复示例2：

```cpp
VOS_UINT32 Download(VOS_UINT32 type, VOS_CHAR *pData,
                    VOS_UINT32 dataLen, VOS_UINT32 dataNum) // 符合：与上方参数对齐
```

### ❌ 错误示例

##### 场景1：函数声明时参数列表换行时未缩进对齐
- 错误示例：

```cpp
VOS_UINT32 Download(VOS_UINT32 type, VOS_CHAR *pData,
 VOS_UINT32 dataLen, VOS_UINT32 dataNum) // 不符合：换行时没有缩进对齐
```

---

## 规则 R420 - 正确设置安全函数中的destMax参数--检查destMax参数是否设置正确【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.12 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-687 |

**修改建议**: 安全函数的destMax参数设置应当准确、有效。

### ✅ 正确示例

##### 场景1：destMax参数是魔鬼数字。
- 修复示例：destMax参数不能是魔鬼数字，destMax参数应设置为destBuff操作范围的内存大小。

```c
#define BUFF_SIZE 100

char *src = ...
size_t srcLen = ...
errno_t ret;
...

char destBuff1[BUFF_SIZE];
ret = memcpy_s(destBuff1, BUFF_SIZE, src, srcLen);          // 符合
ret = memcpy_s(destBuff1, sizeof(destBuff1), src, srcLen);  // 符合

unsigned char *destBuff2 = (unsigned char *)malloc(BUFF_SIZE);
...
ret = memcpy_s(destBuff2, BUFF_SIZE, src, srcLen);          // 符合
```

##### 场景2：destBuff是动态分配的内存指针时，destMax参数设置不正确。
- 修复示例：如果destBuff是动态分配的内存指针，那destMax应设置为分配时的内存大小。

```c
#define BUFF_SIZE 100
...
unsigned char *destBuff = (unsigned char *)malloc(BUFF_SIZE);
if (destBuff == NULL) {
    ... // 错误处理
}
...
unsigned char *src = ...
size_t srcLen = ...

errno_t ret = memcpy_s(destBuff, BUFF_SIZE, src, srcLen); // 符合
```
##### 场景3：destBuff是struct结构类型的单一对象的地址时，destMax参数设置不正确。
- 修复示例：如果destBuff是struct结构类型的单一对象的地址，那destMax应设置为struct结构类型的内存大小。

```c
typedef struct {
    int a;
    int b;
    int c;
} SomeStru;
...
SomeStru destBuff;
unsigned char *src = ...
size_t srcLen = ...

errno_t ret = memcpy_s(&destBuff, sizeof(SomeStru), src, srcLen);  // 符合
```

### ❌ 错误示例

##### 场景1：destMax参数是魔鬼数字。
- 错误示例：

```c
#define BUFF_SIZE 100

char *src = ...
size_t srcLen = ...
errno_t ret;
...

char destBuff1[BUFF_SIZE];
ret = memcpy_s(destBuff1, 100, src, srcLen);    // 不符合：魔鬼数字100

unsigned char *destBuff2 = (unsigned char *)malloc(BUFF_SIZE);
...
ret = memcpy_s(destBuff2, 100, src, srcLen);    // 不符合：魔鬼数字100
```

##### 场景2：destBuff是动态分配的内存指针时，destMax参数设置不正确。
- 错误示例：

```c
#define BUFF_SIZE 100
...
unsigned char *destBuff = (unsigned char *)malloc(BUFF_SIZE);
if (destBuff == NULL) {
    ... // 错误处理
}
...
unsigned char *src = ...
size_t srcLen = ...

errno_t ret = memcpy_s(destBuff, srcLen, src, srcLen);    // 不符合：destMax参数是srcLen，和destBuff无关
```
##### 场景3：destBuff是struct结构类型的单一对象的地址时，destMax参数设置不正确。
- 错误示例：

```c
typedef struct {
    int a;
    int b;
    int c;
} SomeStru;
...
SomeStru destBuff;
unsigned char *src = ...
size_t srcLen = ...

errno_t ret = memcpy_s(&destBuff, srcLen, src, srcLen); // 不符合：destMax参数是srcLen，和destBuff无关
```

---

## 规则 R421 - G.PRE.03-CPP #if或#elif预处理指令中的常量表达式的值应为布尔值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-241 |

**修改建议**: 使用defined方法判断是否定义标识符，或者使用数值0或1的开关宏

### ✅ 正确示例

```cpp
#define OLD_VERSION 1000
#define VERSION 3320
#define ENABLE_MMX   1    // 定义开关用途的宏
#define ENABLE_FLOAT 0    // 定义开关用途的宏

#if ENABLE_MMX            // 符合
...
#endif

#if ENABLE_FLOAT          // 符合
...
#endif

#if defined(VERSION)      // 符合
...
#endif

#if VERSION > OLD_VERSION // 符合
...
#endif
```

### ❌ 错误示例

```cpp
#define VERSION 3320

#if 3320                  // 不符合
...
#endif

#if 0                     // 不符合
...
#endif

#if 1                     // 不符合
...
#endif

#if VERSION               // 不符合
...
#endif
```

---

## 规则 R422 - WordsTool.305 疫情

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R423 - WordsTool.137 monkytest

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R424 - 宏定义不应以分号结尾【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.09 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-152 |

**修改建议**: 删除宏定义结尾分号，将是否使用分号的决定权交给宏的使用者。

### ✅ 正确示例

##### 场景1：宏定义结尾有分号
- 修复示例：

```cpp
#define LOOP(count)  for (int i = 0; i < (count); i++) // 符合：删除宏定义结尾分号

int count = ...;
LOOP(5) {
    puts("In a loop\n");
}
```

### ❌ 错误示例

##### 场景1：宏定义结尾有分号
- 错误示例：

```cpp
#define LOOP(count)  for (int i = 0; i < (count); i++); // 不符合，结尾有分号

int count = ...;
LOOP(5) { // 宏LOOP定义加分号导致空循环，执行结果不符合预期
    puts("In a loop\n");
}
```

---

## 规则 R425 - WordsTool.216 Cursor

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R426 - G.FMT.11-CPP 选择、循环语句使用大括号

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 对条件或循环语句加大括号

### ✅ 正确示例

```cpp
if (objectIsNotExist) {               // 单行选择语句需要加大括号
    return CreateNewObject();
}
```

```cpp
for (int i = 0; i < someRange; i++) { // 单行循环语句需要加大括号
    DoSomething();
}
```

```cpp
while (condition) {}                  // 空循环体需要加大括号
```

### ❌ 错误示例

```cpp
for (int i = 0; i < someRange; i++)   // 不符合： 应该加上括号
    DoSomething();
```

```cpp
while (condition); // 不符合：容易让人误解循环体是 DoSomething() 调用
DoSomething();

while (condition); // 不符合：容易让人误解分号是while语句中的一部分
```

---

## 规则 R427 - WordsTool.100 huawei

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R428 - WordsTool.283 错过就没机会了

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R429 - WordsTool.296 权威

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R430 - WordsTool.269 永恒

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R431 - 三方软件版本

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.9 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R432 - 禁止外部可控数据作为dlopen/LoadLibrary等模块加载函数的参数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.17 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-78 |

**修改建议**: 优先考虑使用C标准函数实现需要的功能。如果确实需要使用这些函数，请使用白名单机制确保这些函数的参数不受任何外来数据的影响

### ✅ 正确示例

在下面的代码中，使用C++17提供的文件复制功能来复制文件，避免了调用cp或cat命令。请注意，以下代码仅供参考。

```C
bool WriteDataToFile(const std::string& dstFilePath, const std::string& srcFilePath)
{
  std::error_code errorCode;
  bool success = std::filesystem::copy_file(srcFilePath, dstFilePath, errorCode);
  if (!success) {
   ... // Handle the error.
 }
  return success;
}
```

如果需要调用单个命令，请使用exec（）*函数进行参数化调用，并对调用的命令执行白名单管理。此外，请避免使用execlp（）、execvp（）和execvpe（）函数，因为这些函数依赖于外部PATH环境变量。在这种情况下，外部输入的fileName仅用作some_tool命令的参数，不存在命令注入风险。

```C
pid_t pid;
char* const envp[] = {nullptr};
...
std::string fileName = GetDirNameFromRemote();
...
pid = fork();
if (pid < 0) {
  ... // Handle the error.
} else if (pid == 0) {
  // Use some_tool to process the specified file.
  execle("/bin/some_tool", "some_tool", fileName.c_str(), nullptr, envp);
  _Exit(-1);
}
...
```

如果需要使用系统命令解析器（如系统）来执行命令，则必须根据适当的白名单检查输入的命令字符串，以防止命令注入。

```C
std::string cmd = GetCmdFromRemote();

// Use the whitelist to check whether the command is valid. Only the some_tool_a and some_tool_b commands are allowed, which cannot be controlled by external systems
if (!IsValidCmd(cmd.c_str())) {
   ... // Handle the error.
}
system(cmd.c_str());
...
```

### ❌ 错误示例

以下代码从外部获取数据后直接作为LoadLibrary函数的参数，有可能导致程序被植入木马。

```C
char *msg = GetMsgFromRemote();
LoadLibrary(msg);
```

---

## 规则 R433 - WordsTool.code1

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R434 - G.FMT.03-CPP 使用统一的大括号换行风格

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 使用相应的大括号换行风格。

---

## 规则 R435 - WordsTool.64 CXProvider

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R436 - G.FMT.09-CPP 构造函数初始化列表放在同一行或按4空格缩进并排多行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 构造函数初始化列表放在同一行，如果需要换行，则将冒号放置新行，首行缩进4空格，其余多行与首行的成员变量对齐缩进。

请参考如下修复示例。

### ✅ 正确示例

##### 场景1：初始化列表换行时格式错误
- 修复示例1：

```cpp
// 符合：如果所有变量能放在同一行:
SomeClass::SomeClass(int var) : someVar(var)
{
    DoSomething();
}
```

- 修复示例2：

```cpp
// 符合：如果需要换行, 将冒号放置新行, 并缩进4个空格
SomeClass::SomeClass(int var)
    : someVar(var), someOtherVar(var + 1)
{
    DoSomething();
}
```
- 修复示例3：

```cpp
// 符合：如果初始化列表需要多行, 需要逐行对齐
SomeClass::SomeClass(int var)
    : someVar(var),           // 缩进4个空格
      someOtherVar(var + 1)   // 与上一行的成员变量对齐
{
    DoSomething();
}
```

### ❌ 错误示例

##### 场景1：初始化列表换行时格式错误
- 错误示例1：

```cpp
SomeClass::SomeClass(int var) : // 不符合：冒号没有换行
    someVar(var)
{
    DoSomething();
}
```

- 错误示例2：

```cpp
SomeClass::SomeClass(int var)
    : someVar(var),
    someOtherVar(var + 1)   // 不符合：没有与上一行的成员变量对齐
{
    DoSomething();
}
```

---

## 规则 R437 - 禁用atexit函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.04 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用atexit函数

### ✅ 正确示例

重构代码，禁止使用atexit()函数

```C
...
void ProcessExit(void)
{
    if (g_someResource == 0) {
       ... // g_someResource，在这里清理程序资源，代码省略
    }
    return;
}
int main(void)
{
    // main函数退出
    ProcessExit(); // 符合：主动调用资源清理函数
    return 0;
}
```

### ❌ 错误示例

在如下代码示例中，ProcessExit()函数由atexit()事先注册，在程序终止时执行必要的资源清理操作。但是如果g_someResource条件为真，则exit()被第二次调用，造成程序产生未定义行为。

```C
...
int g_someResource = 1;
void ProcessExit(void)
{
    if (g_someResource == 0) {
       ... // g_someResource，在这里清理程序资源，代码省略
       exit(0); // 不符合：在本例程中调用exit，导致程序产生未定义行为
    }
    return;
}
int main(void)
{
    // 不符合：注册atexit()例程ProcessExit()，清理资源
    if (atexit(ProcessExit) != 0) {
        ... // 错误处理
    }
    ...
    // main函数退出
    return 0;
}
```

---

## 规则 R438 - switch语句中至少有两个条件分支【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CTL.08 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 修改为if语句

### ✅ 正确示例

##### 场景1：switch中条件少于两个
- 修复示例：

```cpp
void Foo(int x, int y)
{
    if (x == 1) { // 符合
        y++;
    }
}
```

### ❌ 错误示例

##### 场景1：switch中条件少于两个
- 错误示例：

```cpp
void Foo(int x, int y)
{
    switch (x) { // 不符合，只有一个case语句
        case 1:
            y++;
            break;
    }
}
```

---

## 规则 R439 - G.STD.13-CPP 调用格式化输入/输出函数时，使用有效的格式字符串

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-628 |

**修改建议**: 确保format函数参数个数和实际参数个数一致。

### ✅ 正确示例

如下代码中，使用%hhx确保格式串与相应的实参类型严格匹配。

```c
unsigned char macAddr[6];
...
// macStr中的数据格式为 e2:42:a4:52:1e:33
int ret = sscanf_s(macStr, "%hhx:%hhx:%hhx:%hhx:%hhx:%hhx\n",
                  &macAddr[0], &macAddr[1],
                  &macAddr[2], &macAddr[3],
                  &macAddr[4], &macAddr[5]);
...
```

注：在C++中不推荐使用sscanf, sprintf等C库函数，可以替换为：std::istringstream, std::ostringstream, std::stringstream等。

### ❌ 错误示例

如下代码中，格式化输入一个整数到macAddr变量中，但是macAddr为unsigned char类型，而%x对应的是unsigned int类型参数，函数执行完成后会发生写越界。

```C
unsigned char macAddr[6];
...
// macStr中的数据格式为 e2:42:a4:52:1e:33
int ret = sscanf_s(macStr, "%x:%x:%x:%x:%x:%x\n",
                  &macAddr[0], &macAddr[1],
                  &macAddr[2], &macAddr[3],
                  &macAddr[4], &macAddr[5]);
...
```

---

## 规则 R440 - WordsTool.16 ARCore_stub

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R441 - WordsTool.286 疯抢

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R442 - WordsTool.209 WEEX

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R443 - WordsTool.47 Codec2

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R444 - WordsTool.265 前所未有

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R445 - WordsTool.313 洪水

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R446 - G.FMT.06-CPP 换行时将操作符留在行末，新行缩进一层或进行同类对齐--函数调用参数换行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求进行对齐。

### ✅ 正确示例

##### 场景1：函数调用参数列表换行时未缩进对齐
- 修复示例1：

```cpp
void Fun(int ret)
{
    WriteLog(FWM_ETH_LOG_ERROR, FWM_ETH_CATEGORY_DEFAULT, FWM_ETH_MID_VLAN,
        "[DOWNLOAD] ret:%u", ret); // 符合：相对上一行缩进4空格
}
```

- 修复示例2：

```cpp
void Fun(int ret)
{
    WriteLog(FWM_ETH_LOG_ERROR, FWM_ETH_CATEGORY_DEFAULT, FWM_ETH_MID_VLAN,
             "[DOWNLOAD] ret:%u", ret); // 符合：与上方参数对齐
}
```

### ❌ 错误示例

##### 场景1：函数调用参数列表换行时未缩进对齐
- 错误示例：

```cpp
void Fun(int ret)
{
    WriteLog(FWM_ETH_LOG_ERROR, FWM_ETH_CATEGORY_DEFAULT, FWM_ETH_MID_VLAN,
         "[DOWNLOAD] ret:%u", ret); // 不符合：换行时缩进5空格
}
```

---

## 规则 R447 - 只能使用华为安全函数库中的安全函数或经华为认可的其他安全函数--检查用户自定义类安全函数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.15 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 不要自定义安全函数。

### ❌ 错误示例

在下面的拷贝安全函数实现中，由于不恰当的进行了类转换，因此缺乏在64位系统上的可移植性，同时，该函数的返回值也不兼容C11标准中的安全拷贝函数memcpy_s。

```C
#define SECUREC_MEM_MAX_LEN (0x7fffffffUL)
void MemcpySafe(void *dest, unsigned int destMax, const void *src, unsigned int count)
{
  if (destMax == 0 || destMax > SECUREC_MEM_MAX_LEN ) {
    return;
 }
  if (dest == NULL || src == NULL) {
    return;
 }
  if (count > destMax) {
    return;
 }
  if (dest == src) {
    return;
 }
  if (((uint32_t)dest > (uint32_t)src &&
    (uint32_t)dest < (uint32_t)(void *)((uint8_t *)src + count)) ||
   ((uint32_t)src > (uint32_t)dest &&
    (uint32_t)src < (uint32_t)(void *)((uint8_t *)dest + count))) {
    return;
 }
  memcpy(dest, src, count);
}
```

---

## 规则 R448 - 禁止在 extern "C" 中包含头文件【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.INC.08 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 修改include位置，不要在extern "C"中include头文件。

### ✅ 正确示例

##### 场景1：extern "C"中包含头文件
- 修复示例：

```cpp
// a.h的内容
...
#ifdef __cplusplus
void Foo(int);
#define A(value) Foo(value)
#else
void A(int);
#endif

// b.h的内容
...
#include "a.h" // 符合

#ifdef __cplusplus
extern "C" {
#endif

void B(void);

#ifdef __cplusplus
}
#endif
```

### ❌ 错误示例

##### 场景1：extern "C"中包含头文件
- 错误示例：

```cpp
// a.h的内容
...
#ifdef __cplusplus
void Foo(int);
#define A(value) Foo(value)
#else
void A(int);
#endif

// b.h的内容
...
#ifdef __cplusplus
extern "C" {
#endif

#include "a.h" // 不符合
void B(void);

#ifdef __cplusplus
}
#endif
```

---

## 规则 R449 - 禁用abort函数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.08 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁用abort函数

### ✅ 正确示例

##### 场景1：调用abort()函数
- 修复示例1：当异常发生后，不调用abort()，处理错误后，通过函数返回的错误值告知上游运行异常，逐层处理异常，最后在main函数正常退出。

```c
int32_t TestGoodCase01()
{
    int32_t age;
    scanf("%d", &age);

    // 外部输入数据不合法
    if (age < 0 || age > 150) {
        ... // 错误处理
        // 符合：用返回值逐层退出并处理错误
        return -1;
    }

    ...
    return 0;
}
```

- 修复示例2：只有发生致命错误，程序无法继续执行的时候，在错误处理函数中使用abort退出程序。但必须在模型中配置错误处理函数的名称，详见下方的[模型/参数配置]。

```c
void FatalError(int sig)
{
    ... // 错误处理
    // 必须在模型中，将FatalError函数配置成程序无法继续执行时的错误处理函数
    abort();
}

int32_t TestGoodCase02()
{
    int32_t age;
    scanf("%d", &age);
    ...
    signal(SIGSEGV, FatalError);
    ...
    return 0;
}
```

### ❌ 错误示例

##### 场景1：调用abort()函数
- 错误示例：

```c
int32_t TestBadCase01()
{
    int32_t age;
    scanf("%d", &age);

    // 外部输入数据不合法
    if (age < 0 || age > 150) {
        // 不符合：禁止在非错误处理函数中，调用abort函数
        abort();
    }

    ...
    return 0;
}
```

---

## 规则 R450 - WordsTool.12 AOSP

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R451 - WordsTool.40 CarPackageManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R452 - G.EXP.37-CPP switch语句要有default分支--default不是最后一个分支

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-478 |

**修改建议**: 添加default分支，或者将default分支移到最后

### ✅ 正确示例

##### 场景1：default分支没有放在switch语句块的最后位置
- 修复示例：

```cpp
switch (paraName) {
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
    default: // 符合：default分支放在switch语句块的最后位置
        break;
}
```

### ❌ 错误示例

##### 场景1：default分支没有放在switch语句块的最后位置
- 错误示例：

```cpp
switch (paraName) {
    default: // 不符合
        break;
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
}
```

---

## 规则 R453 - WordsTool.168 simpleperf

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R454 - G.STD.16-CPP 禁用程序与线程的退出函数和atexit函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用atexit函数

### ✅ 正确示例

正确的做法可以通过错误值传递机制返回上一层调用者。

```C
...
bool LoadFile(const std::string& fileName)
{
  std::ifstream file(fileName);
  if (file.fail()) {
    ... // 错误处理
    return false;
  }
  ...
  return true;
}
```

### ❌ 错误示例

如下代码中，在文件加载过程中如果出错，直接调用exit退出，可能会造成调用者申请的资源未被清理。

```C
void LoadFile(const std::string& fileName)
{
  std::ifstream file(fileName);
  if (file.fail()) {
    exit(0); // 不符合
  }
  ...
}
```

---

## 规则 R455 - G.INC.08-CPP 不要在#include之前使用using导入namespace

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 不要在#include之前使用`using namespace`。

### ✅ 正确示例

##### 场景1：在#include之前使用using namespace
- 修复示例1：

```cpp
// foo.cpp
#include "foo.h"

void Foo()
{
    ...
    std::cout << "Foo"; // 符合：使用std::方式
    ...
}
```

- 修复示例2：

```cpp
// foo.cpp
#include "foo.h"
using std::cout; // 符合：只引入特定符号

void Foo()
{
    ...
    cout << "Foo";
    ...
}
```
- 修复示例3：

```cpp
// foo.cpp
#include "foo.h"
using namespace std; // 符合

void Foo()
{
    ...
    cout << "Foo";
    ...
}
```

### ❌ 错误示例

##### 场景1：在#include之前使用using namespace
- 错误示例：

```cpp
// foo.cpp
using namespace std; // 不符合
#include "foo.h"

void Foo()
{
    ...
    cout << "Foo";
    ...
}
```

---

## 规则 R456 - 函数要简短--函数参数个数【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUD.05 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1064,1080,1124 |

**修改建议**: 函数的参数个数不应超过5个，修改方法参考如下：


1. 使用结构体：将多个参数封装成一个结构体，作为函数的参数传递。


2. 重构函数：如果函数参数过多，可能意味着函数功能过于复杂，可以考虑将函数拆分成多个小函数，每个函数只处理部分参数，使函数更加简单易懂。

### ✅ 正确示例

##### 场景1：函数的参数个数超过5个
- 修复示例1：

```cpp
class PersonInfo {
    ...
    char *name;
    uint8_t age;
    char *gender;
    char *address;
    char *phone;
    char *email;
};

// 符合
void ProtectInfo(const PersonInfo *info)
{
    ...
}
```

### ❌ 错误示例

##### 场景1：函数的参数个数超过5个
- 错误示例：

```cpp
// 不符合：函数参数过多
void ProtectInfo(char *name, int age, char *gender, char *address, char *phone, char *email)
{
    ...
}
```

---

## 规则 R457 - WordsTool.162 react native

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R458 - WordsTool.163 Reko

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R459 - WordsTool.145 NinePatchChunk

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R460 - WordsTool.39 CarInfoManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R461 - WordsTool.49 ConnectionRequest

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R462 - WordsTool.133 Mediametrics

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R463 - WordsTool.295 全金属机身

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R464 - G.PRE.02-CPP 使用函数代替函数式宏

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 将函数式宏修改为函数。

---

## 规则 R465 - WordsTool.287 限时限量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R466 - G.RES.09-CPP 使用std::make_unique 而不是new 创建std::unique_ptr

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 使用`make_unique`创建`unique_ptr` 。

### ✅ 正确示例

##### 场景1：使用new创建std::unique_ptr
- 修复示例：

```cpp
void Foo()
{
    std::unique_ptr<int> p1 = std::make_unique<int>(); // 符合
}

std::unique_ptr<Base> GetPointer()
{
    return std::make_unique<Base>(); // 符合
}
```

### ❌ 错误示例

##### 场景1：使用new创建std::unique_ptr
- 错误示例：

```cpp
void Foo()
{
    std::unique_ptr<int> p1 = std::unique_ptr<int>(new int()); // 不符合
}

std::unique_ptr<Base> GetPointer()
{
    return std::unique_ptr<Base>(new Base); // 不符合
}
```

---

## 规则 R467 - 宏定义不应依赖宏外部的局部变量名

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.10 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 将需要引用的局部变量作为参数传递进来

### ✅ 正确示例

```c
#define INIT(x) ((x)->y->length)

...
int count = INIT(msg);
```

### ❌ 错误示例

```c
#define INIT(x) do { \
    count = (x)->y->length; \
} while (0)

...
int count;
INIT(msg);
```

---

## 规则 R468 - WordsTool.167 Shell.APK

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R469 - WordsTool.243 至薄

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R470 - WordsTool.116 Java Decompiler

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R471 - 不要使用难以理解的字面量【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.CNS.02 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: - 如果某个字面量经常使用到，在使用的上下文中具有固定的含义，应该定义为宏或常量

- 宏或常量的命名应是自注释的，不能自注释的，必要时可以添加注释加以说明。

### ✅ 正确示例

##### 场景1：使用整型字面量，无法明确业务含义
- 修复示例：使用能表达含义的宏或常量。

```cpp
enum class ServType {
    SERV_TYPE_RESERVED,
    SERV_TYPE_SET,
    SERV_TYPE_QUERY,
    ...
};

...
ServType currentType = psInParam->GetValue("servType");
if (currentType == ServType::SERV_TYPE_SET) { // 符合
    ...
} else if (currentType == ServType::SERV_TYPE_QUERY) { // 符合
    ...
} else {
    ...
}
```

### ❌ 错误示例

##### 场景1：使用整型字面量，无法明确业务含义
- 错误示例：

```cpp
int currentType = psInParam->GetValue("servType");

if (currentType == 1) { // 不符合
    ...
} else if (currentType == 2) { // 不符合
    ...
} else {
    ...
}
```

---

## 规则 R472 - 函数的返回类型及修饰符与函数名同行【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.07 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 函数声明和定义时，将函数的**返回类型**及**修饰符**和**函数名**放在同一行。

### ✅ 正确示例

##### 场景1：函数返回值类型和函数名不同行
- 修复示例：

```cpp
static inline int ShortFunc(int a, int b);         // 符合

static inline int LongFuncName(int longParamName1, // 符合
                               int longParamName2,
                               int longParamName3,
                               int longParamName4);
```

### ❌ 错误示例

##### 场景1：函数返回值类型和函数名不同行
- 错误示例：

```cpp
static inline int
ShortFunc(int a, int b);         // 不符合

static inline int
LongFuncName(int longParamName1, // 不符合
             int longParamName2,
             int longParamName3,
             int longParamName4);
```

---

## 规则 R473 - WordsTool.186 Treble

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R474 - WordsTool.293 全新

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R475 - G.CNS.02-CPP 不要使用难以理解的字面量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1099 |

**修改建议**: 对于单点使用的难以理解的常量，按需增加注释说明。对于多处使用的难以理解的常量，应该定义宏或 const 变量，并通过符号命名自注释 。

### ✅ 正确示例

如下代码中，使用了能表达含义的常量。

```cpp
constexpr int SERV_TYPE_SET = 1;
constexpr int SERV_TYPE_QUERY = 4;
constexpr int ADULT_AGE = 18;
```

```cpp
int currentType = psInParam->GetValue("servType");

if (currentType == SERV_TYPE_SET) {
    ...
} else if (currentType == SERV_TYPE_QUERY) {
    ...
} else {
    ...
}

if (age >= ADULT_AGE) {
    ...
} else {
    ...
}
```

### ❌ 错误示例

如下代码中，使用了难以理解的字面量。

```cpp
int currentType = psInParam->GetValue("servType");

// 下面使用的整数字面量，不容易理解其具体含义
if (currentType == 1) {
    ...
} else if (currentType == 4) {
    ...
} else {
    ...
}

if (age >= 18) {
    ...
} else {
    ...
}
```

---

## 规则 R476 - G.FMT.16-CPP 用空格突出关键字和重要信息--类型转换

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：类型转换(<>)和类型之间存在空格
- 修复示例1：

```cpp
char* ch = reinterpret_cast<char*>(s);      // 符合
```

##### 场景2：被强制转换的变量与类型之间存在空格
- 修复示例1：
```cpp
double a = 1.5;
int i = static_cast<int>(a); // 符合：使用由C++提供的类型转换操作，且没有多余空格
```

### ❌ 错误示例

##### 场景1：类型转换(<>)和类型之间存在空格
- 错误示例：

```cpp
char* ch = reinterpret_cast< char* >(s);    // 不符合：<> 中有多余空格
```

##### 场景2：被强制转换的变量与类型之间存在空格
- 错误示例：

```cpp
double a = 1.5;
int i = (double) a; // 不符合：'(double)'和a之间存在空格
```

---

## 规则 R477 - G.RES.07-CPP 指向资源句柄或描述符的变量，在资源释放后立即赋予新值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-416 |

**修改建议**: 对于局部变量，调用closesocket、free、close、delete等函数释放资源后，需要重新赋值后再继续使用；对于全局变量，释放后在函数结束前需要被重新赋值

### ✅ 正确示例

如下代码中，立即对释放后的指针设置为nullptr，避免重复释放指针。

```C
int Fun()
{
    SomeStruct *msg = ...         // 使用new分配msg、msg->body的内存空间并初始化msg
    if (msg->type == MESSAGE_A) {
      ...
        delete msg->body;
        msg->body = nullptr;
    }
    ...
    if (!InsertMsgToQueue(msg)) { // 将msg存入全局队列
        delete msg->body;         // 马上离开作用域，不必赋值 nullptr
        delete msg;               // 马上离开作用域，不必赋值 nullptr
        return -1;
    }
    return 0;
}
```

注：默认的内存释放函数针对空指针不执行任何动作。

### ❌ 错误示例

如下代码中，根据消息类型处理消息，处理完后释放掉body指向的内存，但是释放后未将指针设置为nullptr。如果还有其他函数再次处理该消息结构体时，可能出现重复释放内存或访问已释放内存的问题。

```C
int Fun()
{
    SomeStruct *msg = ...         // 使用new分配msg、msg->body的内存空间并初始化msg
    if (msg->type == MESSAGE_A) {
      ...
        delete msg->body;         // 不符合：释放内存后，未置空
    }
    ...
    if (!InsertMsgToQueue(msg)) { // 将msg存入全局队列，后续可能使用已释放的body成员
        delete msg->body;         // 可能重复释放了body的内存
        delete msg;
        return -1;
    }
    return 0;
}
```

---

## 规则 R478 - WordsTool.71 DDMS

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R479 - 禁止代码中包含公网地址

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.05 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-547 |

**修改建议**: 宏定义中、变量赋值中、特定函数（*strcmp、*strncmp、*memcmp）中禁止使用硬编码公网IP

### ❌ 错误示例

变量赋值中包含公网IP

```C
void IP_Hard_Coded()
{
   /* POTENTIAL FLAW: 禁止使用Ipv4公网IP */
   const char *data = "189.179.169.159";
   printf("%s", data);
}
```

---

## 规则 R480 - WordsTool.103 InboundSmsHandler

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R481 - WordsTool.34 canvasViewDidEndUsingTool

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R482 - G.FMT.17-CPP 合理安排空行

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 删除多余空行。

### ❌ 错误示例

```cpp
ret = DoSomething();

if (ret != OK) {     // 不符合：返回值判断应该紧跟函数调用
    return -1;
}
```

如下代码中，Foo与Bar函数体之间的空行多于2个空行

```cpp
int Foo()
{
    ...
}

int Bar()
{
    ...
}
```

如下代码中，函数体内行首和行尾不应该加入空行。

```cpp
int Foo()
{

    ...

}
```

如下代码中，大括号内的代码块行首和行尾不应该加入空行。
```cpp
if (...) {

    ...

}
```

---

## 规则 R483 - 无README.OpenSource

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.7 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R484 - 表达式的比较，应当遵循左侧倾向于变化、右侧倾向于不变的原则【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.EXP.02 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 比较表达式将常量放右边。

### ✅ 正确示例

##### 场景1：比较表达式中，将常量放在了左边，不符合阅读习惯
- 修复示例：

```cpp
  if (len < MAX_SIZE) { // 符合
    ...
  }

  if (len > MIN_SIZE) { // 符合
    ...
  }
```

### ❌ 错误示例

##### 场景1：比较表达式中，将常量放在了左边，不符合阅读习惯
- 错误示例：

```cpp
  if (MAX_SIZE >= len) { // 不符合
    ...
  }

  if (MIN_SIZE <= len) { // 不符合
    ...
  }
```

---

## 规则 R485 - G.INC.04-CPP 头文件必须采取保护措施，防止重复包含

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1041 |

**修改建议**: 添加合适的#define保护头文件

### ✅ 正确示例

假定VOS工程的timer模块的timer.h，其目录为VOS/include/timer/Timer.h，应按如下方式保护：

```cpp
#ifndef VOS_INCLUDE_TIMER_TIMER_H
#define VOS_INCLUDE_TIMER_TIMER_H
...
#endif
```

也可以不用像上面添加路径，但是要保证当前工程内宏是唯一的。
```cpp
#ifndef TIMER_H
#define TIMER_H
...
#endif
```

---

## 规则 R486 - WordsTool.134 Minjava

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R487 - 使用空格进行缩进，每次缩进4个空格【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.02 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 改为缩进 4 个空格。不允许使用Tab键进行缩进。

Linux内核缩进风格与本规则有冲突，请参考《华为Linux内核编程规范》。

### ✅ 正确示例

##### 场景1：缩进不是四的倍数
- 修复示例：

```c
++
void Func()
{
    int num; // 符合，缩进为4
}
```

### ❌ 错误示例

##### 场景1：缩进不是四的倍数
- 错误示例：

```c
++
void Func()
{
 int num; // 不符合，缩进为1
}
```

---

## 规则 R488 - G.FMT.16-CPP 用空格突出关键字和重要信息--函数名

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1114 |

**修改建议**: 按要求增加/减少空格。

### ✅ 正确示例

##### 场景1：函数名后面多空格
- 修复示例：移除函数名后的空格

```cpp
int main(int argc, char **argv);          // 符合
```

### ❌ 错误示例

##### 场景1：函数名后面多空格
- 错误示例：

```cpp
int main (int argc, char **argv);          // 不符合：main 和 ( 之间有空格
```

---

## 规则 R489 - WordsTool.187 Trustlook

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R490 - WordsTool.182 tensorflow

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R491 - WordsTool.45 CarSetting

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R492 - WordsTool.70 DcTracker

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R493 - WordsTool.82 Espresso

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R494 - WordsTool.23 AVD

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R495 - WordsTool.191 Vehicle HAL

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R496 - WordsTool.131 Luyten

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R497 - G.FUN.01-CPP 函数功能要单一--函数参数个数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

**修改建议**: 对代码进行重构，减少函数复杂度。

### ✅ 正确示例

##### 场景1：函数的参数个数超过5个
- 修复示例1：

```cpp
class PersonInfo {
    ...
    char *name;
    uint8_t age;
    char *gender;
    char *address;
    char *phone;
    char *email;
};

// 符合
void ProtectInfo(const PersonInfo *info)
{
    ...
}
```

### ❌ 错误示例

##### 场景1：函数的参数个数超过5个
- 错误示例：

```cpp
// 不符合：函数参数过多
void ProtectInfo(char *name, int age, char *gender, char *address, char *phone, char *email)
{
    ...
}
```

---

## 规则 R498 - G.EXP.01-CPP 不要声明或定义保留标识符

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1109 |

**修改建议**: 修改标识符名称。

### ❌ 错误示例

```cpp
#undef __LINE__               // 不符合：__LINE__为保留宏，不允许#undef保留宏
#define _MODULE_INCLUDE_      // 不符合：下划线加一个大写字母开头
enum { SIZE_MAX = 80 };       // 不符合：SIZE_MAX是<cstdint>中保留宏
int errno;                    // 不符合：errno是标准库中的保留标识符
void* malloc(size_t nbytes);  // 不符合：malloc是标准库中的保留标识符
```

**【例外】**
保留的标识符可以由编译器在标准库头文件，或标准库头文件包含的头文件中定义。

---

## 规则 R499 - 条件、循环语句使用大括号【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FMT.08 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1078 |

**修改建议**: 请给条件、循环语句增加大括号保护。

### ✅ 正确示例

##### 场景1：条件语句没有使用大括号
- 修复示例：

```cpp
if (condition) {  // 符合：增加大括号
    DoSomethingA();
    DoSomethingB();
}
```

##### 场景2：循环语句没有使用大括号
- 修复示例：

```cpp
for (int i = 0; i < someRange; i++) {   // 符合：增加大括号
    DoSomething();
}

while (condition) {   // 符合：增加大括号
    DoSomething();
}
```

### ❌ 错误示例

##### 场景1：条件语句没有使用大括号
- 错误示例：

```cpp
if (condition)    // 不符合：没有使用大括号
    DoSomethingA();
    DoSomethingB();
```

##### 场景2：循环语句没有使用大括号
- 错误示例：

```cpp
for (int i = 0; i < someRange; i++)     // 不符合：没有使用大括号
    DoSomething();

while (condition);      // 不符合：容易让人误解循环体是 DoSomething() 调用
    DoSomething();
```

---

## 规则 R500 - WordsTool.251 首发

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R501 - WordsTool.193 VideoProfile

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R502 - WordsTool.241 绝对

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R503 - WordsTool.62 CXCallObserver

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R504 - G.EXP.33-CPP 含有变量自增或自减运算的表达式中禁止再次引用该变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-758 |

**修改建议**: 自增或自减运算提到表达式之外。

### ✅ 正确示例

将自增或自减运算单独放一行。

```cpp
x = b[i] + i;
i++;            // 符合： 单独一行
```

```cpp
i++;            // 符合： 单独一行
x = Fun(i, i);
```

### ❌ 错误示例

```cpp
x = b[i] + i++; // 不符合： b[i]运算跟 i++，先后顺序并不明确
Fun(i++, i);    // 不符合： 传递第2个参数时，不确定自增运算有没有发生
```

---

## 规则 R505 - WordsTool.272 中国驰名商标

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R506 - 删除无效或永不执行的代码【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-561,1041 |

**修改建议**: 删除无效或永不执行的代码。

### ✅ 正确示例

##### 场景1：return之后的代码永不执行
- 修复示例：

```cpp
// 符合
int Foo() {
    return 0;
}
```

##### 场景2：goto之后的代码永不执行
- 修复示例：

```cpp
// 符合
int Foo(int x, int y)
{
    y++;
    if (x < 10) {
        y++;
        return y;
    }
    return x;
}
```
##### 场景3：无条件的break导致循环只执行一次
- 修复示例：

```cpp
// 符合
void Foo(const char *array, uint32_t len)
{
    for (uint32_t i = 0; i < len; i++) {
        if (array[i] > LEN_MAX) {
            array[i] = 0;
        }
    }
}
```

### ❌ 错误示例

##### 场景1：return之后的代码永不执行
- 错误示例：

```cpp
int Foo() {
    return 0;
    Bar(); // 不符合：该行及以下代码永不执行
    return x;
}
```

##### 场景2：goto之后的代码永不执行
- 错误示例：

```cpp
int Foo(int x, int y)
{
    y++;
    goto out;
    if (x < 10) { // 不符合：该行及以下代码永不执行
        y++;
        return y;
    }
out:
    return x;
}
```
##### 场景3：无条件的break导致循环只执行一次
- 错误示例：

```cpp
void Foo(const char *array, uint32_t len)
{
    for (uint32_t i = 0; i < len; i++) {
        if (array[i] > LEN_MAX) {
            array[i] = 0;
        }
        break; // 不符合：循环只执行一次就退出，循环递增i++没有执行过
    }
}
```

---

## 规则 R507 - WordsTool.53 CreateML

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R508 - G.CMT.05-CPP 正式交付给客户的代码不应包含TODO/TBD/FIXME注释

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-546 |

**修改建议**: 改进代码或者删除注释。

---

## 规则 R509 - WordsTool.107 IncomingLine

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R510 - 超大头文件[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

---

## 规则 R511 - WordsTool.127 LMK

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R512 - WordsTool.297 AA

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R513 - 禁止使用realloc()函数

| 字段 | 内容 |
|------|------|
| **规则编号** | G.FUU.09 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-676 |

**修改建议**: 禁止调用realloc函数

### ✅ 正确示例

使用malloc()函数代替realloc()函数

```c
// 使用malloc()函数代替realloc()函数
char *newPtr = (char *)malloc(NEW_SIZE);
if (newPtr == NULL) {
  ... // 错误处理
}

errno_t ret = memcpy_s(newPtr, NEW_SIZE, oldPtr, oldSize);
... // 校验ret，确保安全函数执行成功

... // 返回前，释放oldPtr
```

### ❌ 错误示例

如下代码示例中，使用realloc不当导致内存泄漏。

代码中希望对ptr的空间进行扩充，当realloc()分配失败的时候，会返回NULL。但是参数中的ptr的内存是没有被释放的，如果直接将realloc()的返回值赋给ptr，那么ptr原来指向的内存就会丢失，造成内存泄漏

```C
// 当realloc()分配内存失败时会返回NULL，导致内存泄漏
char *ptr = (char *)realloc(ptr, NEW_SIZE);
if (ptr == NULL) {
  .. // 错误处理
}
```

---

## 规则 R514 - WordsTool.59 CTTelephonyNetworkInfo

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R515 - WordsTool.43 CarSensorManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R516 - WordsTool.239 极佳

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R517 - WordsTool.46 CarVendorExtensionManager

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R518 - 可查找对分配程序进行调用，并且在使用-或+运算符时将圆括号位置放错的很多情况

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-789 |

**修改建议**: 正确分配内存大小

### ✅ 正确示例

```C
void test_good_01(int a, int b)
{
	char *p1 = (char *)malloc(a + b);
}
```

### ❌ 错误示例

```C
void test(int a, int b, int c)
{
    char *p1 = (char *)malloc(a) + b;             // 错误的内存算法，告警
    char *p2 = (char *)VOS_SimpleAlloc(a, 2) - b; // 错误的内存算法，告警
    int *p4 = (int *)malloc(a - b) + c;           // 错误的内存算法，告警
    int *p3 = (int *)malloc(a + b); // good
}
```

---

## 规则 R519 - G.FUN.01-CPP 函数功能要单一--函数大小

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

**修改建议**: 对代码进行重构，减少函数复杂度。

### ✅ 正确示例

函数体代码行数（非空非注释）不超过50行；

### ❌ 错误示例

函数体代码行数（非空非注释）不超过50行；

---

## 规则 R520 - WordsTool.108 installreferrer

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R521 - 禁止通过对指针变量进行sizeof操作来获取数组大小

| 字段 | 内容 |
|------|------|
| **规则编号** | G.ARR.03 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-467 |

**修改建议**: 禁止通过对指针变量进行sizeof操作来获取数组大小。

### ✅ 正确示例

如下代码示例中，将 sizeof(buffer) 修改为申请的缓冲区大小：

```C
char path[MAX_PATH];
char *buffer = (char *)malloc(SIZE);
...

...
memset(path, 0, sizeof(path));
memset(buffer, 0, SIZE); // 使用申请的缓冲区大小
```

### ❌ 错误示例

如下代码示例中，buffer和path分别是指针和数组，程序员想对这2个内存进行清0操作，但由于程序员的疏忽，将内存大小误写成了 sizeof(buffer) ，与预期不符。

```C
char path[MAX_PATH];
char *buffer = (char *)malloc(SIZE);
...

...
memset(path, 0, sizeof(path));

// sizeof与预期不符，其结果为指针本身的大小而不是缓冲区大小
memset(buffer, 0, sizeof(buffer));
```

---

## 规则 R522 - 不安全IPSI算法检查

| 字段 | 内容 |
|------|------|
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1240 |

**修改建议**: 禁止使用不安全IPSI算法检查，包括对称密码算法、非对称密码算法、哈希算法、消息认证码算法以及SSL/TLS配置协议版本和算法套件。
建议使用安全的IPSI算法进行检查。

### ✅ 正确示例

```C
void UnsafeIpsi_good_01()
{
    CRYPT_encrypt(1,1,"1314",ALGID_BF_CBC);
}
```

### ❌ 错误示例

```C
void UnsafeIpsi_bad_01()
{
    // 潜在缺陷：算法函数CRYPT_encrypt的参数不安全。
    CRYPT_encrypt(ALGID_BF_CBC,1,1,"1314");
}

void UnsafeIpsi_bad_02()
{
	 pstMeth = SSLv2_clientMethod();
    if (SEC_NULL == pstMeth)
    {
        LOG_ERROR("Call SSL_method failed(err=%d).", SSL_getLastError());
        return SOAP_NULL_PTR;
    }

    SSL_CTX_S    *pstSslCtx = SEC_NULL;
	// 潜在缺陷:该函数的返回值是函数“SSL_ctxNew”的参数，并且它没有被函数“SSL_CTX_SET_OPTIONS”或“SL_SET_OPTIONS”禁用，
	// 因此它不安全。
    pstSslCtx = SSL_ctxNew(pstMeth);
}
```

---

## 规则 R523 - G.FMT.04-CPP 每个变量单独一行进行声明或赋值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 将语句拆分到多行。

### ✅ 正确示例

```cpp
int count = 10;
bool isCompleted = false;
int a = 0;
int b = 0;

int x;
int y;
...
x = 1;
y = 2;
```

### ❌ 错误示例

```cpp
int count = 10; bool isCompleted = false; // 不符合：多个变量初始化需要分开放在多行

char* str, ch, arr[10];                   // 不符合：多个变量定义且类型不同，容易产生误解
int a = 0, b = 0;                         // 不符合：多个变量定义需要分开放在多行

int x;
int y;
...
x = 1; y = 2;                             // 不符合：一行中存在多个赋值语句
```

---

## 规则 R524 - 许可证头

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.3 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R525 - 内存申请前，必须对申请内存大小进行合法性校验【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.MEM.01 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-789 |

**修改建议**: 申请内存之前，对申请大小的变量做校验。

### ✅ 正确示例

##### 场景1：申请内存大小的变量可以明确值为0
- 修复示例1：变量需要在使用前，判断值大于0，并小于一个符合业务预期的最大可申请内存值。

```c
++
#include <stdlib.h>
#include <stdint.h>

int32_t GetZero()
{
    return 0;
}

void TestGoodCase01()
{
    int32_t size = GetZero();
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestGoodCase02()
{
    int32_t size = 0;
    size++;
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestGoodCase03()
{
    int32_t size = 0;
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = new char[size];
    ...
    delete[] msg;
}

void TestGoodCase4()
{
    int32_t size = 0;
    size++;
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = new char[size];
    ...
    delete[] msg;
}
```

##### 场景2：申请内存大小的变量无法明确值为0时。

本场景需在202209版本及以后需要模型中，配置checkSizeNotVerify项，开启enable="true"，才会检查。
在202206版本及以前会默认检查。
- 修复示例1：变量需要在使用前，判断值大于0，并小于一个符合业务预期的最大可申请内存值。

```c++
#include <stdlib.h>
#include <stdint.h>

void TestGoodCase01(int32_t size)
{
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestGoodCase02()
{
    int32_t size = (rand() - 1) * 1000;
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void FuncRet(int32_t *p);

// 申请大小为入参引用
void TestGoodCase03()
{
    int32_t size = 10;
    FuncRet(&size);
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

// 使用new申请内存未经校验
void TestGoodCase04()
{
    int32_t size = 10;
    FuncRet(&size);
    // POTENTIAL FLAW GOOD: 申请的大小经过校验
    if (size <= 0 || size > FOO_MAX_LEN) {
        return;
    }
    char *msg = new char[size];
    ...
    delete[] msg;
}
```

### ❌ 错误示例

##### 场景1：申请内存大小的变量可以明确值为0
- 错误示例：

```c
++
#include <stdlib.h>
#include <stdint.h>

int32_t GetZero()
{
    return 0;
}

void TestBadCase01()
{
    int32_t size = GetZero();
    // POTENTIAL FLAW: 内存大小值一定为0
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestBadCase02()
{
    int32_t size = 0;
    // POTENTIAL FLAW:  内存大小值一定为0
    char *msg = (char *)malloc(size++);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestBadCase03()
{
    int32_t size = 0;
    // POTENTIAL FLAW: 内存大小值一定为0
    char *msg = new char[size];
    ...
    delete[] msg;
}

void TestBadCase4()
{
    int32_t size = 0;
    // POTENTIAL FLAW: 内存大小值一定为0
    char *msg = new char[size++];
    ...
    delete[] msg;
}
```

##### 场景2：申请内存大小的变量无法明确值为0时。

本场景需在202209版本及以后需要模型中，配置checkSizeNotVerify项，开启enable="true"，才会检查。
在202206版本及以前会默认检查。
- 错误示例：

```c++
#include <stdlib.h>
#include <stdint.h>

void TestBadCase01(int32_t size)
{
    // POTENTIAL FLAW: 没有对内存大小变量的值进行校验
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void TestBadCase02()
{
    int32_t size = (rand() - 1) * 1000;
    // POTENTIAL FLAW: 没有对内存大小变量的值进行校验
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

void FuncRet(int32_t *p);

// 申请大小为入参引用
void TestBadCase03()
{
    int32_t size = 10;
    FuncRet(&size);
    // POTENTIAL FLAW: 没有对内存大小变量的值进行校验
    char *msg = (char *)malloc(size);
    if (msg == nullptr) {
        return;
    }
    ...
    free(msg);
}

// 使用new申请内存未经校验
void TestBadCase04()
{
    int32_t size = 10;
    FuncRet(&size);
    // POTENTIAL FLAW: 没有对内存大小变量的值进行校验
    char *msg = new char[size];
    ...
    delete[] msg;
}
```

---

## 规则 R526 - G.CLS.06-CPP 禁止在构造函数和析构函数中调用虚函数

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 重构代码逻辑，避免安全隐患

### ❌ 错误示例

如下代码中，在Base基类的构造函数中调用了Log虚函数。

```cpp
class Base {
public:
    Base();
    virtual ~Base() = default;
    virtual void Log();        // 不同的派生类调用不同的日志文件
};

Base::Base()                   // 基类构造函数
{
    Log();                     // 不符合：调用虚函数Log
}

class Derived : public Base {
public:
    void Log() override;
};
```

当执行如下语句时，会先执行Derived的构造函数，但首先调用Base的构造函数，由于Base的构造函数调用虚函数Log，此时Log还是基类的版本，只有基类构造完成后，才会完成派生类的构造，从而导致未实现多态的行为。

```cpp
Derived d;
```

---

## 规则 R527 - WordsTool.14 ApnContext

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R528 - 冗余或未定义的LICENSE文件

| 字段 | 内容 |
|------|------|
| **规则编号** | OAT.6 |
| **问题级别** | ⚪ 致命 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R529 - WordsTool.273 特供

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R530 - WordsTool.310 车祸

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R531 - G.EXP.36-CPP 控制表达式的结果应是布尔值

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1024 |

**修改建议**: - 变量类型修改为bool类型
 - 或者条件表达式使用比较操作符

### ✅ 正确示例

```cpp
int value = ...
if (value != 0) {       // 符合： 使用的是逻辑表达式
    ...
}
while (true) {          // 特殊场景中可以使用布尔类型常量
    ...
}
char* p = ...
if (p != nullptr) {     // 符合
    ...
}
```

### ❌ 错误示例

```cpp
int value = ...
if (value) {            // 不符合： 不是布尔类型变量
    ...
}
```

---

## 规则 R532 - WordsTool.81 EMUI

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R533 - WordsTool.275 质量免检

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R534 - 冗余代码[C++]

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1041 |

---

## 规则 R535 - G.EXP.37-CPP switch语句要有default分支--没有default分支

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-478 |

**修改建议**: 添加default分支，或者将default分支移到最后

### ✅ 正确示例

##### 场景1：没有default分支
- 修复示例：

```cpp
switch (paraName) {
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
    default: // 符合：增加default分支并放在switch语句块的最后位置
        break;
}
```

### ❌ 错误示例

##### 场景1：没有default分支
- 错误示例：

```cpp
switch (paraName) { // 不符合：没有default分支
    case TIMEOUT_VALUE:
        ...
        break;
    case CACHE_NUM:
        ...
        break;
}
```

---

## 规则 R536 - G.INC.10-CPP 不要在头文件中使用匿名namespace或static定义非外部可见符号

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 不要在头文件中使用匿名namespace或static定义非外部可见符号，如果在cpp文件中使用匿名namespace或static，具体参考[G.INC.12-CPP 对于cpp文件中不需要导出的变量、常量或函数，应使用匿名namespace封装或者使用static修饰]。

### ✅ 正确示例

##### 场景1：在头文件中使用匿名namespace定义非外部可见符号
- 修复示例：

```cpp
// Counter.h

// 符合：没有使用匿名namespace
...

// Counter.cpp
namespace { // 符合：如果是非外部可见符号，可在cpp文件中使用匿名namespace封装或者使用static修饰
int g_counter = 0;
void DoCount() { g_counter++; }
}
```

##### 场景2：在头文件中使用static定义非外部可见符号
- 修复示例：

```cpp
// Counter.h

// 符合：没有使用static
...

// Counter.cpp
static int g_num = 0;       // 符合：如果是非外部可见符号，可在cpp文件中使用匿名namespace封装或者使用static修饰
static inline void Add()    // 符合：如果是非外部可见符号，可在cpp文件中使用匿名namespace封装或者使用static修饰
{
    g_num++;
}
```

### ❌ 错误示例

##### 场景1：在头文件中使用匿名namespace定义非外部可见符号
- 错误示例：

```cpp
// Counter.h
namespace { // 不符合：在头文件中的匿名namespace
int g_counter = 0;
void DoCount() { g_counter++; }
}
```

##### 场景2：在头文件中使用static定义非外部可见符号
- 错误示例：

```cpp
// Counter.h
static int g_num = 0;       // 不符合：在头文件中使用static定义变量
static inline void Add()    // 不符合：在头文件中使用static定义函数
{
    g_num++;
}
```

---

## 规则 R537 - G.EXP.41-CPP 避免在基本for循环的循环体中修改循环控制变量

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1095 |

**修改建议**: 尽量将对循环变量的修改放在for语句中

### ✅ 正确示例

```cpp
for (int i = 0; i < MAX_COUNT; ++i) {
    std::cout << i;                         // 符合：没有修改控制变量i
}
```

### ❌ 错误示例

```cpp
for (int i = 0; i < MAX_COUNT; ++i) {
    if (i > specialValue) {
        ++i;                                // 不符合：修改了控制变量i
    }
    std::cout << i;
}
```

---

## 规则 R538 - WordsTool.77 doze

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R539 - 禁止代码中包含公网地址【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.OTH.05 |
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-547 |

**修改建议**: 宏定义中、变量赋值中、特定函数（*strcmp、*strncmp、*memcmp）中禁止使用硬编码公网IP。

### ✅ 正确示例

##### 场景1：代码中硬编码Ipv4公网地址
- 修复示例：通过配置文件获取公网地址，注意配置文件的使用权限管理

```cpp
void IPHardCodeGood01()
{
    const char *ip = GetIPFromConfigFile(); // 符合
    printf("%s", ip);
}
```

##### 场景2：代码中硬编码Ipv6公网地址
- 修复示例：通过配置文件获取公网地址，注意配置文件的使用权限管理

```cpp
void IPHardCodeGood02()
{
    const char *ip = GetIPFromConfigFile(); // 符合
    printf("%s", ip);
}
```

### ❌ 错误示例

##### 场景1：代码中硬编码Ipv4公网地址
- 错误示例：变量`ip`使用Ipv4公网地址赋值

```cpp
void IPHardCodeBad01()
{
    /* POTENTIAL FLAW: 禁止使用Ipv4公网IP */
    const char *ip = "189.179.169.159";
    printf("%s", ip);
}
```

##### 场景2：代码中硬编码Ipv6公网地址
- 错误示例：变量`ip`使用Ipv6公网地址赋值

```cpp
void IPHardCodeBad02()
{
    /* POTENTIAL FLAW: 禁止使用Ipv6公网IP */
    const char *ip = "fa80:0:0:ec61:c1d1:9827:82be:3";
    printf("%s", ip);
}
```

---

## 规则 R540 - WordsTool.135 MLKit

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R541 - G.CLS.12-CPP 在重写虚函数时应明确指定override或final

| 字段 | 内容 |
|------|------|
| **问题级别** | 🔴 严重 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1076 |

**修改建议**: 在派生类重写虚函数时：

1. 无需再添加`virtual`关键字。

2. 明确指定`override`或`final`。

    - `override` 表示重写了基类中的虚函数，可以再被派生类重写

    - `final`    表示重写了基类中的虚函数，不能再被派生类重写

### ✅ 正确示例

##### 场景1：在派生类重写虚函数时未指定`override`或`final`
- 修复示例：

```cpp
class Base {
public:
    virtual ~Base() {}
    virtual void Foo();
    virtual void Bar();
};

class SimpleCases : public Base {
public:
    ~SimpleCases() override; // 符合
    void Foo() override;     // 符合：override保证SimpleCases的派生类可以再重写此函数
    void Bar() final;        // 符合：final保证SimpleCases的派生类不能再重写此函数
};
```

##### 场景2：在派生类重写虚函数时增加多余的`virtual`
- 修复示例：在派生类重写虚函数时，无需再添加`virtual`关键字。

```cpp
class Base {
public:
    virtual ~Base() {}
    virtual void Foo();
};

class SimpleCases : public Base {
public:
    ~SimpleCases() override;            // 符合：无需再添加`virtual`
    void Foo() override;                // 符合：无需再添加`virtual`
};
```

### ❌ 错误示例

##### 场景1：在派生类重写虚函数时未指定`override`或`final`
- 错误示例：

```cpp
class Base {
public:
    virtual ~Base() {}
    virtual void Foo();
    virtual void Bar();
};

class SimpleCases : public Base {
public:
    virtual ~SimpleCases(); // 不符合：未指定`override`或`final`
    void Foo();             // 不符合：未指定`override`或`final`
    void Bar();             // 不符合：未指定`override`或`final`
};
```

##### 场景2：在派生类重写虚函数时增加多余的`virtual`
- 错误示例：

```cpp
class Base {
public:
    virtual ~Base() {}
    virtual void Foo();
};

class SimpleCases : public Base {
public:
    virtual ~SimpleCases() override;    // 不符合：多余的`virtual`
    virtual void Foo() override;        // 不符合：多余的`virtual`
};
```

---

## 规则 R542 - WordsTool.253 大牌

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R543 - WordsTool.95 Google

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R544 - WordsTool.50 ConnectionService

| 字段 | 内容 |
|------|------|
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |

---

## 规则 R545 - 函数式宏要简短【C】

| 字段 | 内容 |
|------|------|
| **规则编号** | G.PRE.06 |
| **问题级别** | 🟡 一般 |
| **支持版本** | 202306 |
| **语言** | C++ |
| **适用范围** | 版本级,门禁级 |
| **CWE信息** | CWE-1080 |

**修改建议**: 如果函数式宏超过10行，建议使用函数代替，请参考[G.PRE.01 使用函数代替函数式宏]。

### ✅ 正确示例

```c
// 符合: 将函数式宏改为函数
void BubbleSort(int arr[], int n)
{
    int i, j;
    for (i = 0; i < n - 1; i++) {
        for (j = 0; j < n - i - 1; j++) {
            if (arr[j] > arr[j + 1]) {
                int temp = arr[j];
                arr[j] = arr[j + 1];
                arr[j + 1] = temp;
            }
        }
    }
}
```

### ❌ 错误示例

```c
// 不符合: 函数式宏超过10行
#define BUBBLESORT(arr, n)                \
    int i, j;                             \
    for (i = 0; i < n - 1; i++) {         \
        for (j = 0; j < n - i - 1; j++) { \
            if (arr[j] > arr[j + 1]) {    \
                int temp = arr[j];        \
                arr[j] = arr[j + 1];      \
                arr[j + 1] = temp;        \
            }                             \
        }                                 \
    }
```

---
