# 门禁规则 - 仓颉 / JSON-XTS

> 来源：蓝区规则集（华为仓颉编程规则集 + 黄区JSON门禁规则集，20260126）
> 共 30 条 G.* 编码规则

---

## 仓颉（.cj）

### 🔴 严重

- **G.OTH.02 禁止将敏感信息硬编码在程序中** CWE-798：禁止将敏感信息硬编码在程序中
  ❌ 反例:
  ```go
class DataHandler {
  let pwd: String = "Huawei@123" // 不符合
  ...
}
  ```
  ✅ 正例:
  ```go
class DataHandler {
  public func checkPwd() {
    let pwd = Array<UInt8>()
    let read_bytes: Int64
    let fs: File = File("serverpwd.txt", ReadWrite) // 符合
    read_bytes = fs.read(pwd)
    ...
    for (i in 0..pwd.size) {
      pwd[i] = 0
    }
    ...
  }
}
  ```
- **P.02 避免数据竞争（data race)** CWE-362：使用锁机制完成对共享资源的同步，并且同一个共享资源使用同一个锁来进行保护
  ❌ 反例:
  ```go
import std.sync.*
import std.time.*
var res: Int64 = 0
main(): Int64 {
  var i: Int64 = 0
  while (i < 100) {
    i++
    spawn {
      res = res + 1 // 不符合
    }
  }
  sleep(Duration.second)
  print(res.toString())
  return 0
}
  ```
  ✅ 正例:
  ```go
import std.sync.*
import std.time.*
var res: Int64 = 0
main(): Int64 {
  var i: Int64 = 0
  let mtx = ReentrantMutex()
  while (i < 100) {
    i++
    spawn {
      synchronized (mtx) {
        res = res + 1 // 符合
      }
    }
  }
  sleep(Duration.second)
  print(res.toString())
  return 0
}
  ```
- **G.OTH.01 禁止在日志中保存口令、密钥和其他敏感数据** CWE-532：禁止在日志中保存口令、密钥和其他敏感数据
  ❌ 反例:
  ```go
func test() {
  let fs: File = File("xxx.log", Append)
  let logger = SimpleLogger("Login", LogLevel.INFO, fs)
  ...
  logger.info("Login success ,user is ${userName} and password is ${encrypt(pass)}") // 不符合
}
  ```
  ✅ 正例:
  ```go
func test() {
  let fs: File = File("xxx.log", Append)
  let logger = SimpleLogger("Login", LogLevel.INFO, fs)
  ...
  logger.info("Login success ,user is ${userName} and password is ****") // 符合
}
  ```
- **G.SER.01 禁止序列化未加密的敏感数据** CWE-499：在将某个包含敏感数据的类序列化时，确保敏感数据不被序列化
  ❌ 反例:
  ```go
class People <: Serializable<People> {
  var name: String
  // 口令是敏感数据
  var password: String
  init(s: DataModelStruct) {
    name = String.deserialize(s.get("name"))
    password = String.deserialize(s.get("password"))
  }
  public func serialize(): DataModel {
    DataModelStruct().add(field<String>("name", name))
    DataModelStruct().add(field<String>("password", password)) // 不符合
  }
  public static func deserialize(s: DataModel): People {
    let d = (s as DataModelStruct).getOrThrow()
    People(d)
  }
}
  ```
  ✅ 正例:
  ```go
class People <: Serializable {
  var name: String
  // 口令是敏感数据
  var password: String
  init(s: DataModelStruct) {
    name = String.deserialize(s.get("name"))
    password = ""
  }
  public func serialize(): DataModel {
    DataModelStruct().add(field<String>("name", name)) // 符合
  }
  public static func deserialize(s: DataModel): People {
    let d = (s as DataModelStruct).getOrThrow()
    People(d)
  }
}
  ```
- **G.SER.03 保证序列化和反序列化的变量类型一致** CWE-502：保证序列化和反序列化的变量类型一致
- **G.SEC.01 进行安全检查的函数禁止声明为 open** CWE-749：确保实现安全检查功能的函数都未被声明为 open
  ❌ 反例:
  ```go
class SecurityCheck {
  ...
  public open func requestPasswordAuthentication(protocol: String, prompt: String, scheme: String): Bool { // 不符合
    if (checkProtocol(protocol) && checkPrompt(prompt) && checkScheme(scheme)) {
      ...
    }
  }
}
  ```
  ✅ 正例:
  ```go
class SecurityCheck {
  ...
  public func requestPasswordAuthentication(protocol: String, prompt: String, scheme: String): Bool { // 符合
    if (checkProtocol(protocol) && checkPrompt(prompt) && checkScheme(scheme)) {
      ...
    }
  }
}
  ```
- **G.CHK.02 禁止直接使用外部数据记录日志** CWE-117：外部数据记录到日志中前，进行有效字符的校验
  ❌ 反例:
  ```go
import std.log.*
func verifyLogin() {
  ...
  if (loginSuccessful) { // 不符合
    simpleLogger.log(LogLevel.ERROR, "User login succeeded for:" + username)
  } else {
    simpleLogger.log(LogLevel.ERROR, "User login failed for:" + username)
  }
}
  ```
  ✅ 正例:
  ```go
import std.regex.*
import std.log.*
func verifyLogin() {
  ...
  match (Regex("[A-Za-z0-9_]+").matches(username)) { // 符合
    case None => simpleLogger.log(LogLevel.ERROR, "User login failed for unauthorized user")
    case _ where (loginSuccessful) =>
      simpleLogger.log(LogLevel.ERROR, "User login succeeded for:" + username)
    case _ =>
    simpleLogger.log(LogLevel.ERROR, "User login failed for:" + username)
  }
}
  ```
- **G.OTH.03 禁止代码中包含公网地址** CWE-547：禁止代码中包含公网地址
  ❌ 反例:
  ```go
main() {
  //xxxyyy@zzz.com // 不符合
  //1234567@qq.com.cn // 不符合
  let email = "Huawei123@huawei.com" // 不符合
}
  ```
  ✅ 正例:
  ```go
func test4() {
  var str:String = "172.21.12.14" // 符合
}

func test9() {
  var str:String = "169.254.250.11" // 符合
}

func test11() {
  var str:String = "255.255.255.255" // 符合
}
  ```
- **G.FMT.01 源文件编码格式（包括注释）必须是 UTF-8** CWE-174：源文件编码格式（包括注释）必须是 UTF-8
- **G.CHK.04 禁止直接使用不可信数据构造正则表达式** CWE-624：1. 进行正则匹配前，先对匹配的文本的长度进行校验  2. 在编写正则时，尽量不要使用过于复杂的正则，尽量减少分组的使用
  ❌ 反例:
  ```go
// 不符合
^(([https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]-
https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]])+\.)+[A-Z]
([https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]-
https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]])+$
  ```
  ✅ 正例:
  ```go
// 符合
^([https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]-
https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]]+\.)+[A-Z]
[https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]-
https://dfx.rnd.huawei.com/itembased/files/preview.json?
ibid=SPE1000001906&navid=NVI1000216337&path=[a-z]]+$
  ```
- **G.CHK.01 跨信任边界传递的不可信数据使用前必须进行校验** CWE-501：跨信任边界传递的不可信数据使用前必须进行校验
  ❌ 反例:
  ```go
import std.regex.*
func removeJavascript(input: String): String {
  case None => return input // 不符合
  case _ => ""
}
  ```
  ✅ 正例:
  ```go
import std.regex.*
func removeJavascript(input: String): String {
  var matchData = Regex("javascript").matcher(input).find() // 符合
  match (matchData) {
    case None => return input
    case _ => ""
  }
}
  ```
- **G.CON.03 禁止使用非线程安全的函数来覆写线程安全的函数** CWE-820：禁止使用非线程安全的函数来覆写线程安全的函数
  ❌ 反例:
  ```go
import std.sync.*
open class Base {
  private let baseMtx: ReentrantMutex = ReentrantMutex()
  public open func doSomething() {
    synchronized(baseMtx) {
      // CODE
    }
  }
}
class Derived <: Base {
  public override func doSomething() { // 不符合
    // CODE
  }
}
  ```
  ✅ 正例:
  ```go
import std.sync.*
open class Base {
  private let baseMtx: ReentrantMutex = ReentrantMutex()
  public open func doSomething() {
    synchronized(baseMtx) {
      // CODE
    }
  }
}
class Derived <: Base {
  private let mtx: ReentrantMutex = ReentrantMutex()
  public override func doSomething() { // 符合
    synchronized(mtx) {
      // CODE
    }
  }
}
  ```
- **P.01 使用相同的顺序请求锁，避免死锁** CWE-833：使用相同的顺序请求锁
  ❌ 反例:
  ```go
import std.sync.*
class BankAccount {
  private var balanceAmount: Float64 = 0.0
  public let mtx: ReentrantMutex = ReentrantMutex()
  // CODE
  public func depositAmount(ba: BankAccount, amount: Float64) {
    synchronized(mtx) { // 不符合
      synchronized(ba.mtx) {
        if (balanceAmount> amount) {
          ba.balanceAmount += amount
          balanceAmount -= amount
        }
      }
    }
  }
}
  ```
  ✅ 正例:
  ```go
import std.sync.*
class BankAccount {
  private var balanceAmount: Float64 = 0.0
  public let mtx: ReentrantMutex = ReentrantMutex()
  private var id: Int32 = 0 // Unique for each BankAccount
  // CODE
  public func depositAmount(ba: BankAccount, amount: Float64) {
    var former: ReentrantMutex
    var latter: ReentrantMutex
    if (id > ba.id) {
      former = ba.mtx
      latter = mtx
    } else {
      former = mtx
      latter = ba.mtx
    }
    synchronized(former) { // 符合
      synchronized(latter) {
        if (balanceAmount > amount) {
          ba.balanceAmount += amount
          balanceAmount -= amount
        }
      }
    }
  }
}
  ```
- **G.CON.01 禁止将系统内部使用的锁对象暴露给不可信代码** CWE-412：禁止将系统内部使用的锁对象暴露给不可信代码
  ❌ 反例:
  ```go
import std.sync.*
import std.time.*
class SomeObject {
  public let mtx: ReentrantMutex = ReentrantMutex() // 不符合
  ...
  public func put(x: Object) {
    synchronized(mtx) {
      ...
    }
  }
}
//可信代码
var so = SomeObject()
...
//不可信代码
func untrusted() {
  synchronized(so.mtx) {
    while (true) {
      sleep(100 * Duration.nanosecond)
    }
  }
}
  ```
  ✅ 正例:
  ```go
import std.sync.*
  class SomeObject {
    private let mtx: ReentrantMutex = ReentrantMutex() // 符合
    // CODE
    public func put(x: Object) {
      synchronized(mtx) {
        // CODE
      }
  }
}
  ```
- **G.FIO.01 临时文件使用完毕必须及时删除** CWE-378,379：临时文件使用完毕必须及时删除
  ❌ 反例:
  ```go
import std.fs.File
import std.fs.OpenMode

main() {
    let pathName = "/mytemp/doc.txt";
    let fs: File = File(pathName, Append)
    ...
    fs.flush()
    fs.close()
    ...
    return 0 // 不符合
}
  ```
  ✅ 正例:
  ```go
import std.fs.File
import std.fs.OpenMode

main() {
    let pathName = "/mytemp/doc.txt"
    let fs: File = File(pathName, Append)
    ...
    fs.flush()
    fs.close()
    File.delete(pathName)
    ...
    return 0  // 符合
}
  ```
- **G.SER.02 防止反序列化被利用来绕过构造函数中的安全操作** CWE-499：反序列化操作中的校验参数、对属性赋初始值等行为应该与公开构造函数保持一致
  ❌ 反例:
  ```go
class MySerializeDemo <: Serializable<MySerializeDemo> {
  var value: Int64
  init(v: Int64) {
    value = if (v >= 0) { v } else { 0 }
  }
  private init(s: DataModelStruct) {
    value = Int64.deserialize(s.get("value")) // 不符合
  }
  public func serialize(): DataModel {
    return DataModelStruct().add(field<Int64>("value", value))
  }
  public static func deserialize(s: DataModel): MySerializeDemo {
    let d = (s as DataModelStruct).getOrThrow()
    MySerializeDemo(d)
  }
}
  ```
  ✅ 正例:
  ```go
class MySerializeDemo <: Serializable<MySerializeDemo> {
  var value: Int64
  init(v: Int64) {
    value = if (v >= 0) { v } else { 0 }
  }
  private init(s: DataModelStruct) {
    let v = Int64.deserialize(s.get("value"))
    value = if (v >= 0) { v } else { 0 } // 符合 
  }
  public func serialize(): DataModel {
    return DataModelStruct().add(field<Int64>("value", value))
  }
  public static func deserialize(s: DataModel): MySerializeDemo {
    let d = (s as DataModelStruct).getOrThrow()
    MySerializeDemo(d)
  }
}
  ```
- **G.CON.02 在异常可能出现的情况下，保证释放已持有的锁** CWE-833：在异常条件下，保证释放已持有的锁
  ❌ 反例:
  ```go
import std.sync.*
class Foo {
  private let mtx: ReentrantMutex = ReentrantMutex()
  public func doSomething(a: Int64, b: Int64) {
    var c: Int64
    try {
      mtx.lock()
      // CODE
      c = a / b
      mtx.unlock()
    } catch (e: ArithmeticException) {
      // Handle exception
      // CODE
    } finally { // 不符合
      // CODE
    }
  }
}
  ```
  ✅ 正例:
  ```go
import std.sync.*
class Foo {
  private let mtx: ReentrantMutex = ReentrantMutex()
  public func doSomething(a: Int64, b: Int64) {
    var c: Int64
    try {
      mtx.lock()
      // CODE
      c = a / b
    } catch (e: ArithmeticException) {
      // Handle exception
      // CODE
    } finally { // 符合
      mtx.unlock()
      // CODE
    }
  }
}
  ```
- **G.ERR.02 防止通过异常抛出的内容泄露敏感信息** CWE-209：对敏感的异常消息和敏感的异常类型进行过滤
  ❌ 反例:
  ```go
func exceptionExample(path: String): Unit {
  var file: File
  if (!File.exists(path)) {
    // 不符合：异常消息和类型泄露敏感信息
    throw IOException("File does not exist")
  }
  file = File(path, Append)
  // CODE
}
  ```
  ✅ 正例:
  ```go
func exceptionExample(path: String): Unit {
  var file: File
  if (!File.exists(path)) {
    // 符合：安全策略
    println("Invalide file")
    return
  }
  file = File(path, Append)
  // CODE
}
  ```

### 🟡 一般

- **G.EXP.03 && 、 ||、? 和 ?? 操作符的右侧操作数不要包含副作用** CWE-768：&& 、 ||、? 和 ?? 操作符的右侧操作数不要包含副作用
- **G.ENU.01 避免 enum 的构造器与顶层元素同名** CWE-1099：保证 enum 的构造器与顶层函数使用不同的名字
- **G.NAM.01 包名采用全小写单词，允许包含数字和下划线** CWE-1099：包名采用全小写单词，带限定前缀的包名必须和当前包与源代码根目录的相对路径对应，建议以 Internet 域名反转的规则开头，再加上产品名称和模块名称。

### 🟢 提示

- **G.FUN.02 禁止函数有未被使用的参数** CWE-563,1041：删除未被使用的参数。回调函数和 interface 实现等情形，可以用_代替未被使用的参数。
- **G.NAM.02 源文件名采用全小写加下划线风格** CWE-1099：源文件名采用全小写加下划线风格
- **G.NAM.04 函数名称应采用小驼峰命名** CWE-1099：函数名称应采用小驼峰命名
- **G.NAM.03 接口、类、struct、enum 类型和 enum 构造器、类型别名，采用大驼峰命名** CWE-1099：接口、类、struct、enum 类型和 enum 构造器、类型别名，采用大驼峰命名

---

## JSON-XTS（Test.json / build-profile.json5）

### ⚪ 致命

- **XTS.CHECK.TESTJSON.01**：检查Test.json文件的格式是否符合json规范  [完整规则说明](https://gitcode.com/openharmony/xts_acts/blob/master/miscellaneous/xts_code_check.md)
- **XTS.CHECK.SETENFORCE.01**：在`Test.json`配置文件中移除配置项：`setenforce 0`  [完整规则说明](https://gitcode.com/openharmony/xts_acts/blob/master/miscellaneous/xts_code_che...
  ❌ 反例:
  ```json
{
    "type": "ShellKit",
    "run-command": [
        "setenforce 0"
    ]
}
  ```
  ✅ 正例:
  ```json
`Test.json`配置文件中不包含配置项：`setenforce 0`
  ```
- **XTS.CHECK.APPFREEEZE.01**：在`Test.json`配置文件中移除如下屏蔽包名命令：  ```json param set hiviewdfx.appfreeze.filter_bundle_name <some.pkg.name> ```  [完整规则说明](https://gi...
- **XTS.CHECK.BUILD_PROFILE.TARGET_SDK_VERSION.01**：build-profile.json5文件中禁止出现targetSdkVersion字段  [完整规则说明](https://gitcode.com/openharmony/xts_acts/blob/master/miscellaneous/xts_c...

### 🔴 严重

- **XTS.CHECK.TEST_JSON.NO_RERUN.01**：在`Test.json`配置文件中移除配置项：`rerun`，或设定为无作用：  - `CppTest`和`CppTestLite`类型：`"false"/false` - `OHJSUnit`类型：`[]`  [完整规则说明](https://gitc...
  ❌ 反例:
  ```json
见说明
  ```
  ✅ 正例:
  ```json
见说明
  ```
