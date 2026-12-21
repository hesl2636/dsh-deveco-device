# Java 安全编程规范

源文档：[OpenHarmony Java 安全编程指南](https://gitcode.com/openharmony/docs/blob/master/zh-cn/contribute/OpenHarmony-Java-secure-coding-guide.md)

> 本规范适用于 OpenHarmony 中的 `.java` 文件安全检视。聚焦安全漏洞防护，非通用风格规范。

## 目录
1. [数据类型](#数据类型)
2. [表达式](#表达式)
3. [并发与多线程](#并发与多线程)
4. [输入输出](#输入输出)
5. [外部数据校验](#外部数据校验)
6. [注入防护](#注入防护)
7. [XML 安全](#xml-安全)
8. [其他](#其他)

## 数据类型

### 规则 1.1：数值运算防整数溢出

内置整数运算符不会标识溢出。用 `Math.addExact`/`multiplyExact`/`subtractExact` 或 `BigInteger`。

```java
// 禁止
public static int multNum(int a, int b) { return a * b; }

// 正确
public static int multNum(int a, int b) { return Math.multiplyExact(a, b); }
```

### 规则 1.2：除法/模运算除数非零

运算前校验除数不为 0，防止程序终止或 DoS。

```java
if (divisorNum != 0) {
    long result = dividendNum / divisorNum;
}
```

## 表达式

### 规则 2.1：禁止直接使用可能为 null 的对象

访问可能为 null 的对象前必须判空。用预检查而非 try-catch NullPointerException。

```java
String env = System.getenv(SOME_ENV);
if (env != null && env.length() > MAX_LENGTH) { ... }
```

## 并发与多线程

### 规则 3.1：异常条件下释放锁

`ReentrantLock` 等非内置锁在异常时需在 `finally` 中释放。

```java
lock.lock();
try {
    doSomething();
} finally {
    lock.unlock();
}
```

### 规则 3.2：禁止 Thread.stop()

`Thread.stop()` 会导致线程非正常释放锁，对象处于不一致状态。用标志位或 `Thread.interrupt()`。

### 规则 3.3：ThreadLocal 清理

线程池中任务结束后必须 `ThreadLocal.remove()`，防止脏数据和内存泄漏。

```java
try {
    localValue.set(STATE);
    ...
} finally {
    localValue.remove();
}
```

## 输入输出

### 规则 4.1：创建文件时指定访问许可

```java
Files.createFile(path, PosixFilePermissions.asFileAttribute(
    PosixFilePermissions.fromString("rw-------")));
```

### 规则 4.2：文件路径校验

外部数据构造的文件路径必须校验（规范化后检查是否在允许范围内），防路径穿越。

```java
Path path = Paths.get(userInput).normalize().toAbsolutePath();
if (!path.startsWith(allowedDir)) { throw new SecurityException(); }
```

### 规则 4.3：ZipInputStream 安全检查

解压文件时校验：文件名不含 `../`（路径穿越）、解压后大小不超限（Zip Bomb）、总大小不超限。

### 规则 4.4：临时文件及时删除

临时文件使用完毕必须删除。用 `File.deleteOnExit()` 或手动删除。

## 外部数据校验

### 规则 5.1：外部数据合法性校验

所有外部数据（用户输入/网络/文件/环境变量）使用前必须校验类型、长度、格式、范围。

### 规则 5.2：流读取返回值用 int

`InputStream.read()` 返回 -1 表示 EOF。禁止用 byte 接收（-1 会被截断为 255）。

## 注入防护

### 规则 6.1：禁止外部数据拼接 SQL

用 `PreparedStatement` 参数化查询，禁止字符串拼接 SQL。

```java
// 禁止
String sql = "SELECT * FROM users WHERE name = '" + userInput + "'";

// 正确
PreparedStatement ps = conn.prepareStatement("SELECT * FROM users WHERE name = ?");
ps.setString(1, userInput);
```

### 规则 6.2：禁止外部数据构造格式化字符串

禁止用外部数据作为 `String.format()` 的格式串，防止格式化字符串攻击。

### 规则 6.3：禁止外部数据传给 Runtime.exec()

禁止用外部数据直接传给 `Runtime.exec()` 或 `ProcessBuilder`，防止命令注入。需白名单校验。

### 规则 6.4：禁止外部数据拼接 XML

禁止用字符串拼接构造 XML。用 XML API（DOM/StAX）安全构造。

## XML 安全

### 规则 7.1：防 XXE 攻击

解析外部 XML 时禁用外部实体（DTD/External Entity）。

```java
DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
dbf.setXIncludeAware(false);
dbf.setExpandEntityReferences(false);
```

### 规则 7.2：防 XML 实体扩展（Billion Laughs）

限制实体扩展深度和数量，防止指数级内存消耗。

### 规则 7.3：禁止不安全 XSLT 转换

XSLT 转换需设置安全特性，禁止 `SECURE_PROCESSING` 关闭。

## 其他

### 规则 8.1：防 ReDoS

正则表达式应尽量简单，避免导致灾难性回溯。避免嵌套量词（如 `(a+)+`）。

### 规则 8.2：禁止外部数据作反射类名/方法名

禁止用外部数据作为反射操作的类名或方法名，防止反射注入攻击。需白名单校验。

## 检视要点

1. 数值运算是否防溢出（`Math.*Exact`/`BigInteger`）。
2. 除法/模运算除数是否非零校验。
3. 可能为 null 的对象是否判空后使用。
4. 锁是否在 `finally` 中释放。
5. 是否使用了 `Thread.stop()`（禁止）。
6. ThreadLocal 是否在 `finally` 中 `remove()`。
7. 创建文件是否指定了访问许可。
8. 文件路径是否校验（防路径穿越）。
9. Zip 解压是否做了安全检查。
10. 临时文件是否及时删除。
11. 外部数据是否做了合法性校验。
12. SQL 是否用 `PreparedStatement` 参数化（禁止拼接）。
13. 格式化字符串是否用外部数据构造格式串（禁止）。
14. `Runtime.exec()`/`ProcessBuilder` 是否传入了外部数据（禁止）。
15. XML 是否用字符串拼接构造（禁止）。
16. XML 解析是否禁用了外部实体（防 XXE）。
17. XSLT 是否设置了 `SECURE_PROCESSING`。
18. 正则表达式是否有 ReDoS 风险。
19. 反射类名/方法名是否来自外部数据（禁止）。
