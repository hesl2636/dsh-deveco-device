# 门禁规则 - Java

> 来源：蓝区规则集（黄区Java门禁规则集，20260126）
> 共 118 条门禁编码规则（G.* + 度量类）

---

## Java（.java）

### ⚪ 致命

- **G.CON.01 对共享变量做同步访问控制时需避开同步陷阱--避免使用class这类容易造成歧义的对象锁，而应使用明确的对象** CWE-413：禁止基于getClass()返回的类对象进行同步。
  ❌ 反例:
  ```java
##### 场景1：错误使用getClass()对象
- 错误示例：基于getClass()返回的类对象进行同步。

```java
class Base {
    static DateFormat format = DateFormat.getDateInstance(DateFormat.MEDIUM);

    public Date parse(String str) throws ParseException {
        synchronized (getClass()) {
            return format.parse(str);
        }
    }
}

class Derived extends Base {
    public Date doSomethingAndParse(String str) throws ParseException {
        synchronized (Base.class) {
            ...
            return format.parse(str);
        }
    }
}
  ```
- **G.EDV.07 禁止使用不安全的XSLT转换XML文件** CWE-1336：使用TransformerFactory对xml进行格式转换操作时，要开启其安全防护策略，参考修复示例。
- **G.SER.07 防止反序列化被利用来绕过构造方法中的安全操作** CWE-499：如果可序列化的类的构造方法中存在SecurityManager检查，请确保readObject()方法中存在相同的SecurityManager检查。
- **G.CON.01 对共享变量做同步访问控制时需避开同步陷阱** CWE-413：使用私有不变锁对象，且禁止通过公有方法返回锁对象。
  ❌ 反例:
  ```java
同步块中使用公有锁
```java
public class SomeObject {
    public static final Object lock = new Object();
    public void changeValue() {
        synchronized (lock) {
            // Locks on the private Object
            // ...
        }
    }
}
// Untrusted code
synchronized (SomeOjbect.lock) {
    while (true) {
        // Indefinitely delay someObject
        Thread.sleep(Integer.MAX_VALUE);
    }
}
  ```
  ✅ 正例:
  ```java
同步块中使用私有锁, 没有通过公有方法返回私有锁对象。
```java
public class SomeObject {
    private final Object lock = new Object(); // private final lock object
    public void changeValue() {
        synchronized (lock) {
            // Locks on the private Object
            // ...
        }
    }
}
  ```
- **G.SEC.01 进行安全检查的方法必须声明为private或final** CWE-749：请确保所有执行安全操作的方法都已在 final 类中声明，或者这些方法本身已声明为final/private。
  ❌ 反例:
  ```java
##### 场景1：安全检查的方法不声明为private或final。
- 错误示例：安全检查的方法声明为public

```java       
// 【POTENTIAL FLAW】用于执行安全检查的非最终方法可能会被绕过安全检查的多种方式覆盖
public void doSomething() {
    AccessController.checkPermission(new SecurityPermission("SomeAction"));
    ...
}
  ```
  ✅ 正例:
  ```java
##### 场景1：安全检查的方法不声明为private或final。
- 修复示例1：安全检查的方法声明为private
```java
// 【GOOD】安全检查的方法声明为private
private void doSomething() {
    AccessController.checkPermission(new SecurityPermission("SomeAction"));
    ...
}
```
- 修复示例2：安全检查的方法声明为final
```java
// 【GOOD】安全检查的方法声明为final
public final void doSomething() {
    AccessController.checkPermission(new SecurityPermission("SomeAction"));
    ...
}
  ```
- **G.FIO.04 防止外部进程阻塞在输入输出流上** CWE-1322：在运行一个外部进程时，如果此进程往其输出流发送任何数据，则必须将其输出流清空。类似的，如果进程会往其错误流发送数据，其错误流也必须被清空。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：处理进程的返回值前、或等待进程结束前，未处理外部进程的输出流、错误流

```java
// 处理进程的返回值前未处理外部进程的输出流、错误流
public void execExtProcess() throws IOException {
    Process proc = Runtime.getRuntime().exec("ProcessMaybeStillRunning");
    int exitVal = proc.exitValue();
}

// 等待进程结束前未处理外部进程的输出流、错误流
public void execExtProcess() throws IOException, InterruptedException {
    Process proc = Runtime.getRuntime().exec("ProcessHasOutput");
    int exitVal = proc.waitFor();
}
  ```
- **G.CON.01 对共享变量做同步访问控制时需避开同步陷阱--不要使用基于高级并发对象的synchronized块** CWE-413：使用Lock接口提供的lock()和unlock()方法。
  ❌ 反例:
  ```java
##### 场景1：并发对象
- 错误示例：updateResource() 和 doSomething() 方法中使用不是同一个锁。

```java
public class SomeSharedResource {
    private final Lock lock = new ReentrantLock();
    public void updateResource() {
        // 【POTENTIAL FLAW】 
        synchronized (lock) {

            // 更新共享的资源
            ...
        }
    }
    public void doSomething() {
        lock.lock();
        try {

            // 更新共享的资源
            ...
        } finally {
            lock.unlock();
        }
    }
}
  ```
  ✅ 正例:
  ```java
##### 场景1：并发对象
- 修复示例1：updateResource() 和 doSomething() 方法中使用了Lock接口提供的lock()和unlock()方法。
```java
public class SomeSharedResource {
    private final Lock lock = new ReentrantLock();
    public void updateResource() {
        lock.lock();
        try {

            // 更新共享的资源
            ...
        } finally {
            lock.unlock();
        }
    }
    public void doSomething() {
        lock.lock();
        try {

            // 更新共享的资源
            ...
        } finally {
            lock.unlock();
        }
    }
}
  ```
- **G.CON.01 对共享变量做同步访问控制时需避开同步陷阱--不要使用可被重用的对象锁** CWE-413：程序不能基于那些可能会被重用的对象进行同步。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例1：使用Boolean型锁对象

```java
private final Boolean lock= Boolean.FALSE;

public void doSomething() {
    synchronized (lock) {
        ...
    }
}
```
- 错误示例2：使用基础数据的包装类型作为锁对象

```java
private int count = 0;
private final Integer lock = count; // Boxed primitive Lock is shared

public void doSomething() {
    synchronized (lock) {
        ...
    }
}
```
- 错误示例3：使用字符串常量作为锁对象

```java
private final String lock = "LOCK";

public void doSomething() {
    synchronized (lock) {
        ...
    }
}
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例1：使用不可被重用的对象。
```java
public class SomeSharedResource {
    private final Object lock = new Object();

    public void updateResource() {
        synchronized (lock) {
            // 更新共享的资源
            ...
        }
    }
}
  ```
- **G.FIO.03 对于从流中读取一个字符或字节的方法，使用int类型的返回值** CWE-681：使用int类型的变量来保存read()的返回值，并使用该返回值判断是否读取到流的末尾，流未读完时，将读取的内容转换为char或者byte类型。
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例：

```java
public static void readBytesFromStream() {
    try (FileInputStream in = new FileInputStream("demo.txt")) {
        // Initialize stream
        int data;
        while ((data = in.read()) != -1) {
            LOGGER.info(data);
        }
    } catch (Exception e) {
        LOGGER.error("error");
    }
}

public static void readCharsFromStream() {
    try (FileReader in = new FileReader("demo.txt")) {
        // Initialize stream
        int data;
        while ((data = in.read()) != -1) {
            LOGGER.info(data);
        }
    } catch (Exception e) {
        LOGGER.error("error");
    }
}
  ```
- **G.SEC.02 自定义类加载器覆写getPermission() 时，必须先调用父类的getPermission() 方法** CWE-277：继承URLClassLoader类时，重载getPermissions(CodeSource)方法时需要调用super.getPermissions()。
  ❌ 反例:
  ```java
##### 场景1：忽略调用父类的getPermissions()方法。
- 错误示例：

```java
@Override
protected PermissionCollection getPermissions(CodeSource cs) {

     // 【POTENTIAL FLAW】没有调用父类的getPermissions方法。
    PermissionCollection pc = new Permissions();

    // allow exit from the VM anytime
    pc.add(new RuntimePermission("exitVM"));
    return pc;
}
  ```
  ✅ 正例:
  ```java
##### 场景1：忽略调用父类的getPermissions()方法。
- 修复示例1：
```java
@Override
protected PermissionCollection getPermissions(CodeSource cs) {

    super.getPermissions(cs); // 【GOOD】调用父类的getPermissions方法
    PermissionCollection pc = new Permissions();

// allow exit from the VM anytime
    pc.add(new RuntimePermission("exitVM"));
    return pc;
}
  ```
- **G.SER.05 禁止序列化非静态的内部类** CWE-1070：对于支持序列化操作类，其内部类设置为静态类。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：支持序列化的类的内部类为非静态类

```java
public class SomeResource implements Serializable {
    private int rank;

    // 【POTENTIAL FLAW】 禁止序列化非静态的内部类
    class InnerSer implements Serializable {
        protected String name;
    }
}
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例1：支持序列化的类其内部类为静态类
```java
public class TestClass implements Serializable {
    private int rank;

    static class InnerSer implements Serializable {
        protected String name;
    }
}
  ```

### 🔴 严重

- **G.PRM.08 禁止使用主动GC（除非在密码、RMI等方面），尤其是在频繁/周期性的逻辑中** CWE-1050：避免主动执行GC操作，尤其是不能在循环中频繁调用GC操作。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：在循环中调用了`System.gc()`

  ```java
  for (String bookName : bookNames) {
      Book book = new Book(bookName);
      checkBook(book);
      ... // 其他操作
      System.gc();
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例：不主动调用GC操作

  ```java
  for (String bookName : bookNames) {
      Book book = new Book(bookName);
      checkBook(book);
      ... // 其他操作
  }
  ```
  ```
- **G.EDV.05 防止解析来自外部的XML导致的外部实体（XML External Entity）攻击** CWE-611：为了避免 XXE 注入，应对 XML 解析器进行安全配置，使它不允许将外部实体包含在传入的 XML 文档中。
  ❌ 反例:
  ```java
下列示例中解析XML文件时未进行安全防护，当解析的XML文件是恶意用户精心构造的，系统会受到XXE攻击。
```java
private void parseXmlFile(String filePath) {
    try {
        DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
        DocumentBuilder db = dbf.newDocumentBuilder();
        Document doc = db.parse(new File(filePath));
        ... // 解析xml文件中的内容
    } catch (ParserConfigurationException ex) {
        // 处理异常
    }
    ...
}
  ```
  ✅ 正例:
  ```java
禁止解析外部一般实体和外部参数实体。

```java
private void parserXmlFileDisableExternalEntityes(String filePath) {
    try {
        DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();
        dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", false);
        dbf.setFeature("http://xml.org/sax/features/external-general-entities", false);
        dbf.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
        DocumentBuilder db = dbf.newDocumentBuilder();
        Document doc = db.parse(new File(filePath));
        ... // 解析xml文件中的内容
    } catch (ParserConfigurationException ex) {
        // 处理异常
    }
        ...
}
  ```
- **G.SER.04 禁止直接序列化指向系统资源的信息** CWE-499：禁止直接序列化指向系统资源的信息，如实现Serializable的类，其成员变量为File或FileDescriptor时，用transient修饰，避免这些对象被序列化。
  ❌ 反例:
  ```java
##### 场景1： 类成员变量为File，且被序列化
- 错误示例：

  ```java
  final class SomeResource implements Serializable {
      private static final long serialVersionUID = -2589766491699675794L;

      private File file;

      public SomeResource(String fileName) {
          file = new File(fileName);
          ...
      }
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1： 类成员变量为File，且被序列化
- 修复示例1：用transient修饰类成员变量File

  ```java
  final class SomeResource implements Serializable {
      private static final long serialVersionUID = 6562477636399915529L;

      private transient File file;

      public SomeResource(String fileName) {
          file = new File(fileName);
          ...
      }
  }
  ```
  ```
- **G.ERR.08 不要使用return、break、continue或抛出异常使finally块非正常结束** CWE-584：移除在finally块中的return、break、continue、throw语句。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：finally代码块中含有return语句

  ```java
  public int doSomething() {    
      int result = 0;
      ... 
      try {
          result = doSomethingElse();
          ... 
          return result;
      } catch (IOException ex) {
          ...
      } finally {
          return -1;
      }   
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例： 

  ```java
  public int doSomething() {    
      int result = 0;
      ... 
      try {
          result = doSomethingElse();
          ... 
          return result;
      } catch (IOException ex) {
          ...
      }
      return -1;   
  }
  ```
  ```
- **G.SER.06 序列化操作要防止敏感信息泄露** CWE-499：含有敏感数据的对象，在序列化操作前要对敏感数据进行防泄漏和防篡改处理，即先签名后加密处理。  对于敏感信息字段，建议使用transient修饰符，该字段不写入序列化结果中；或者是重写writeObject(),不将敏感字段写入序列化结果中。
- **G.COL.04 不要在foreach循环中通过remove()/add()方法更改集合** CWE-1095：在遍历集合中的元素时，如果需要对集合进行更改，应该使用迭代器。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：

  ```java
  for (String item : list) {
      if (shouldDelete(item)) {
          list.remove(item);
      }
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例： 

  ```java
  // 使用Java 8 Collection中的removeIf方法
  list.removeIf(item -> shouldDelete(item));

  // 使用Iterator删除元素
  Iterator<String> iterator = list.iterator();
  while (iterator.hasNext()) {
      String item = iterator.next();
      if (shouldDelete(item)) {
          iterator.remove();
      }
  }
  ```
  ```
- **G.FIO.01 使用外部数据构造的文件路径前必须进行校验，校验前必须对文件路径进行规范化处理** CWE-22,23：在文件验证之前，使用getCanonicalPath()而非getAbsolutePath()获取文件路径。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：

```java
public void doSomething() {
    File file = new File(HOME_PATH, fileName);
    try {
        String absolutePath = file.getAbsolutePath(); // 【POTENTIAL FLAW】使用 getAbsolutePath() 方法对文件路径进行规范化处理

        // 校验 absolutePath 合理性。
        if (!validatePath(absolutePath )) {
            throw new IllegalArgumentException("Path Traversal vulnerability!");
        }
        ... // 对文件进行读写等操作
    } catch (IOException ex) {
        throw new IllegalArgumentException("An exception occurred ...", ex);
    }
}

private boolean validatePath(String path) {
    return path.startsWith(HOME_PATH);
}
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例：

```java
public void doSomething() {
    File file = new File(HOME_PATH, fileName);
    try {
        String canonicalPath = file.getCanonicalPath(); // 【GOOD】使用 getCanonicalPath() 方法对文件路径进行规范化处理。

        // 校验 canonicalPath 合理性。
        if (!validatePath(canonicalPath)) {
            throw new IllegalArgumentException("Path Traversal vulnerability!");
        }
        ... // 对文件进行读写等操作
    } catch (IOException ex) {
        throw new IllegalArgumentException("An exception occurred ...", ex);
    }
}

private boolean validatePath(String path) {
    return path.startsWith(HOME_PATH);
}
  ```
- **G.ERR.08 不要使用return、break、continue或抛出异常使finally块非正常结束--在finally块中使用return语句** CWE-584：将返回指令移到 finally 块之外。如果必须要 finally 块返回一个值，可以简单地将该返回值赋给一个本地变量，然后在 finally 块执行完毕后返回该变量。
  ❌ 反例:
  ```java
main方法中不会捕获到异常，而是直接输出-1。
```java
public static void main(String[] args) {
    try {
        System.out.println(func());
    } catch (MyException ex) {
        // 处理异常
    }
}

public static int func() throws MyException {
    for (int i = 1; i < 2; i++) {
        try {
            throw new MyException();
        } finally {
            continue; // 不推荐
        }
    }
    return 0;
}
  ```
  ✅ 正例:
  ```java
main方法中捕获到异常。
```java
public static void main(String[] args) {
    try {
        System.out.println(func());
    } catch (MyException ex) {
        // 处理异常
    }
}
public static int func() throws MyException {
    for (int i = 1; i < 2; i++) {
        try {
            throw new MyException();
        } finally {
            // ...
        }
    }
    return 0;
}
  ```
- **G.TYP.03 禁止使用浮点数作为循环计数器** CWE-1077：使用整数作为循环计数器。
  ❌ 反例:
  ```java
##### 场景1：浮点数作为循环计数器
- 错误示例：由于浮点数的精度问题导致条件判断结果与预期不符：因为`(float) 2000000000 == 2000000050`结果为true，所以循环体不会执行。

  ```java
  for (float flt = (float) 2000000000; flt < 2000000050; flt++) {
      ...
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：浮点数作为循环计数器
- 修复示例1：

  ```java
  for (int index = 2000000000; index < 2000000050; index++) {
      ...
  }
  ```
  ```
- **G.PRM.07 进行IO类操作时，必须在try-with-resource或finally里关闭资源** CWE-775：系统异常可能导致资源释放操作被跳过，因此对于IO、数据库操作等需要显式调用关闭方法（如`close()`）来释放资源的场景，必须在try-catch-finally的finally中调用关闭方法。如果有多个资源需要`close()`，需要分别对每个资源`...
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：方法抛出异常时，资源可能无法正确释放

  ```java
  public void doSomething() {
      FileInputStream in = null;
      try {
          in = new FileInputStream(inputFileName);
          in.close();
      } catch (IOException e) {
          int aaaa = 1;
      }
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例1：在finally中释放资源

  ```java
  public void doSomething() {
      FileInputStream in = null;
      try {
          in = new FileInputStream(inputFileName);
      } catch (IOException e) {
          ...
      } finally {
          ...
          in.close();
      }
  }
  ```
- 修复示例2：使用try-with-resource机制，保证资源正确释放

  ```java
  try (FileOutputStream fop = new FileOutputStream(file)) {
      fop.write(buf);
  }
  ```
  ```
- **G.OBJ.06 覆写equals方法时，要同时覆写hashCode方法** CWE-581：覆写`equals()`方法时，需要同步覆写`hashCode()`方法。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：仅覆写`equals()`方法，未同步覆写`hashcode()`方法

```java
public class Entity {
    private String id;
    private String value;
    @Override
    public boolean equals(Object obj) {
        ...
        if (obj instanceof Entity) {
            Entity that = (Entity) obj;
            return Objects.equals(this.id, that.id)
                && Objects.equals(this.value, that.value);
        }
        ...
        // 【POTENTIAL FLAW】未覆写`hashCode()`方法
        return false;
    }
}
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例：同步覆写`equals()`方法和`hashcode()`方法

```java
public class Entity {
    private String id;
    private String value;
    @Override
    public boolean equals(Object obj) {
        ...
        if (obj instanceof Entity) {
            Entity that = (Entity) obj;
            return Objects.equals(this.id, that.id)
                && Objects.equals(this.value, that.value);
        }
        ...
        return false;
    }

    // 【GOOD】覆写`equals()`方法时，需要同步覆写`hashCode()`方法
    @Override
    public int hashCode() {
        int result = 0;
        ...
        return result;        
    }
}
  ```
- **G.CON.08 使用Thread对象的setUncaughtExceptionHandler方法注册未捕获异常处理者** CWE-544：创建线程时设置异常处理方法，保证线程抛出的异常可以被正确处理。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：

  ```java
    public class TestUncaughtException {
        public static void main(String[] args) {
            TestThread thread = new TestThread("meaningful-name");
            thread.start();
        }
        public static class TestThread extends Thread {
            public TestThread(String name) {
                super.setName(name);
            }

            @Override
            public void run() {
                ...
                throw new RuntimeException("just a test");
            }
        }
    }
  ```
  ```
- **G.OTH.02 必须使用SSLSocket代替Socket来进行安全数据交互** CWE-319：当网络通信中涉及明文的敏感信息时，需要使用SSLSocket而不是Socket。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：使用明文通道传递敏感信息

```java
// server端
try {
    // 【POTENTIAL FLAW】在敏感数据传递时，直接使用了Socket，易导致信息被窃取或受中间人攻击
    ServerSocket serverSocket = new ServerSocket(8080, 10);
    Socket socket = serverSocket.accept();

    // ...socket交由其他线程处理
}catch(IOException ex) {
    // ...处理异常
}

// client端
try {
    // 【POTENTIAL FLAW】在敏感数据传递时，直接使用了Socket，易导致信息被窃取或受中间人攻击
    Socket socket = new Socket();
    socket.connect(new InetSocketAddress(ip, port), 10000);
    os = socket.getOutputStream();
    os.write(userInfo.getBytes(StandardCharsets.UTF_8));
    ...
} catch (IOException ex) {
    // ...处理异常
} finally {
    // ...关闭流
}
  ```
- **G.OBJ.04 避免在无关的变量或无关的概念之间重用名字，避免隐藏（hide）、遮蔽（shadow）和遮掩（obscure）** CWE-1107：对于方法中的临时变量，避免与类的属性重名。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例： 

```java
  public class HiddenField {
      Object obj;

      public void doSomething(Object obj) {
          ...
      }
      ...
  }
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例： 

```java
    public class HiddenField {
      Object obj;

      public void doSomething(Object prama) {
          ...
      }
      ...
  }
  ```
- **G.TYP.06 禁止尝试与NaN进行比较运算，相等操作使用Double或Float的isNaN()方法** CWE-1024：用Double或Float的`isNaN()`方法判断浮点数是否为`NaN`。
  ❌ 反例:
  ```java
##### 场景1：数值直接与NaN比较
- 错误示例：

  ```java
  public class NanComparison {
      public void doSomething(double num) {
          // 如果num的值为0.0d，则Math.cos(infinity)返回NaN
          double result = Math.cos(1 / num);
          if (result == Double.NaN) { // 相等比较总是false
              System.out.println("result is NaN");
          }
          ...
      }
  }
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：数值直接与NaN比较
- 修复示例1：

  ```java
  public class NanComparison {
      public void doSomething(double num) {
          // 如果num的值为0.0d，则Math.cos(infinity)返回NaN
          double result = Math.cos(1 / num);
          if (Double.isNaN(result)) {
              System.out.println("result is NaN");
          }
          ...
      }
  }
  ```
  ```
- **G.EDV.06 防止解析来自外部的XML导致的内部实体扩展（XML Entity Expansion）攻击** CWE-611：为了避免 XXE 注入，应对 XML 解析器进行安全配置，使它不允许将外部实体包含在传入的 XML 文档中。
  ❌ 反例:
  ```java
##### 场景1：不使用XML实体
- 错误示例：XML解析器默认开启实体解析
```java
XMLInputFactory xmlInputFactory = XMLInputFactory.newInstance();
XMLStreamReader reader = xmlInputFactory.createXMLStreamReader(new FileInputStream(fileName)); // POTENTIAL FLAW: 未禁止实体解析
```
##### 场景2：不使用外部实体，需要使用内部实体
- 错误示例：禁止外部实体解析，但未限制内部实体数量
```java
XMLInputFactory xmlInputFactory = XMLInputFactory.newInstance();

// POTENTIAL FLAW: 未限制内部实体数量
xmlInputFactory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES, false);
XMLStreamReader reader = xmlInputFactory.createXMLStreamReader(new FileInputStream(fileName));
  ```
- **G.CON.11 禁止使用Thread.stop()来终止线程** CWE-477：禁止调用Thread.stop()。
  ❌ 反例:
  ```java
##### 场景1：
- 错误示例：使用`Thread.stop()`终止线程

```java
public final class Foo implements Runnable {
    private volatile boolean shouldAbort = false;

    public void stop() {
        shouldAbort = true;
    }

    @Override
    public void run() {
        ...
        while (!shouldAbort) {
           ...
        }
    }

    public static void main(String[] args){
        Foo foo = new Foo();
        Thread thread = new Thread(foo);
        thread.start();
        ...
        thread.stop(); // 禁止使用Thread.stop()来终止线程
    }
}
  ```
  ✅ 正例:
  ```java
##### 场景1：
- 修复示例：设置线程结束标志，在线程中迭代检查该标志来结束线程

```java
public final class Foo implements Runnable {
    private volatile boolean shouldAbort = false;

    public void stop() {
        shouldAbort = true;
    }

    @Override
    public void run() {
        ...
        while (!shouldAbort) {
           ...
        }
    }

    public static void main(String[] args){
        Foo foo = new Foo();
        Thread thread = new Thread(foo);
        thread.start();
        ...
        foo.stop(); // 此处使用 foo 对象终止线程
    }
}
  ```
- **G.ERR.08 不要使用return、break、continue或抛出异常使finally块非正常结束--在finally块中使用throw语句** CWE-584：将返回指令移到finally块之外。如果必须要finally块返回一个值，可以简单地将该返回值赋给一个本地变量，然后在finally块执行完毕后返回该变量。
  ❌ 反例:
  ```java
main方法中捕获到finally中的异常信息，忽略了try中的异常信息。
```java
public static void main(String[] args) {
    try {
        System.out.println(func());
    } catch (MyException ex) {
        // 处理异常
    }
}
public static int func() throws MyException {
    for (int i = 1; i < 2; i++) {
        try {
            throw new MyException("try");
        } finally {
            throw new MyException("finally"); // 不推荐
        }
    }
    return 0;
}
  ```
  ✅ 正例:
  ```java
main方法中捕获到try中的异常信息。
```java
public static void main(String[] args) {
    try {
        System.out.println(func());
    } catch (MyException ex) {
        // 处理异常
    }
}
public static int func() throws MyException {
    for (int i = 1; i < 2; i++) {
        try {
            throw new MyException("try");
        } finally {
            // ...
        }
    }
    return 0;
}
  ```
- **G.EXP.01 不要在单个表达式中对相同的变量赋值超过一次** CWE-1076：不要在单个表达式中对相同的变量赋值超过一次
  ❌ 反例:
  ```java
##### 场景1：使用count对循环计数，而实际count最终结果却为0
- 错误示例：

  ```java
  int count = 0;
  for (int i = 0; i < 100; i++) {
      ...
      count = count++;
  }
  System.out.println(count); // count的值为0
  ```
  ```
  ✅ 正例:
  ```java
##### 场景1：使用count对循环计数，而实际count最终结果却为0
- 修复示例1：

  ```java
  int count = 0;
  for (int i = 0; i < 100; i++) {
      ...
      count++;
  }
  System.out.println(count); // count的值为100   
  ```
  ```
- **G.TYP.05 浮点型数据判断相等不要直接使用==，浮点型包装类型不要用equals()或者 flt.compareTo(another) == 0作相等的比较** CWE-1077：使用误差判等。
  ❌ 反例:
  ```java
float f1 = 1.0f - 0.9f;
float f2 = 0.9f - 0.8f;
if (f1 == f2) {
    // 预期进入此代码块，执行其他业务逻辑
    // 但事实上 fl == f2 的结果为 false
}
Float flt1 = Float.valueOf(f1);
Float flt2 = Float.valueOf(f2);
if (flt1.equals(flt2)) {
    // 预期进入此代码块，执行其他业务逻辑
    // 但事实上 equals 的结果为 false
}
  ```
  ✅ 正例:
  ```java
考虑浮点数的精度问题，可在一定的误差范围内判定两个浮点数值相等。这个误差应根据实际需要进行定义。另外，对于符号不同的两个浮点数，即使在误差范围内也不应该判为相等。如下示例中，两个浮点数值误差在1e-6f内判为相等。
```java
private static final float EPSILON = 1e-6f;

float foo = ...;
float bar = ...;
if (Math.abs(foo - bar) < EPSILON) {
    ...
}
```
Float或Double包装类型可由BigDecimal代替做运算操作。
  ```
- **G.OTH.04 禁止代码中包含公网地址** CWE-547：不要硬编码公网IP地址
  ❌ 反例:
  ```java
##### 场景1：代码中存在硬编码IP。
- 错误示例：代码中硬编码IP。

```java
public void test01Bad() {
    String publicIp = "10.90.0.1"; // 【POTENTIAL FLAW】IP地址硬编码
}
  ```
  ✅ 正例:
  ```java
##### 场景1：代码中存在硬编码IP。
- 修复示例1：可以将IP放入配置文件中：

```java
config.ip = 10.90.0.1 // 【GOOD】公网IP地址调整为在配置文件中配置，代码从配置文件中读取该IP地址并使用。
  ```

### 🟡 一般

- **G.CON.12 避免不加控制地创建新线程，应该使用线程池来管控资源** CWE-770：避免单独创建线程，尽量使用线程池来复用线程。线程池的从创建推荐使用ThreadPoolExecutor。
- **G.ERR.05 方法抛出的异常，应该与本身的抽象层次相对应** CWE-544：方法抛出的异常应该是含有明确异常产生原因的具体异常类型（非基类异常）。
- **G.ERR.01 不要通过一个空的catch块忽略异常** CWE-1069：代码中避免出现空的catch块，确实需要空catch块，建议添加注释，解释为什么可以忽略该异常。
- **G.DCL.03 禁止C风格的数组声明** CWE-1076：使用类似`String[] array`风格的数组声明方式；    数组初始化时，删除数组中最后一个元素后多余的逗号。
- **G.PRM.04 不要对正则表达式进行频繁重复预编译** CWE-1050：扩大Pattern的作用域，如用类属性的方式，避免正则表达式从重复编译。
- **G.EXP.03 条件表达式?:的第2和第3个操作数应使用相同的类型** CWE-843：三目运算符(`?:`)的第2和第3个操作数类型要保持一致。
- **G.ERR.04 防止通过异常泄露敏感信息** CWE-209,497：不要调用printStackTrace方法。
- **G.TYP.07 避免在代码中硬编码用于表示换行、文件路径分隔的字符--不要在代码中硬编码用于表示文件路径分隔的字符** CWE-1102：使用`java.io.File`中的`separator`或`pathSeparator`静态属性或统一使用`/`作为文件路径分隔符。
- **G.PRM.01 将集合转为数组时使用Collection<T>.toArray(T[])方法；Java 11后使用Collection<T>.toArray(IntFunction<T[]>)** CWE-1176：将集合转为数组时推荐使用`Collection<T>.toArray(T[])`方法，参数应采用**零长度的数组**；Java 11后使用`Collection<T>.toArray(IntFunction<T[]>)`
- **G.LOG.02 日志工具Logger类的实例必须声明为private static final或者private final** CWE-1090：日志工具实例，应该声明为`private static final`或`private final`。
- **G.DCL.01 每行声明一个变量** CWE-1076：每个变量声明都单独占一行。
- **G.OBJ.03 构造方法如果有多个，尽量重用** CWE-1041：由于可选参数导致的存在多个构造方法时，参数少的构造方法重用参数更多的构造方法。
- **G.TYP.07 避免在代码中硬编码用于表示换行、文件路径分隔的字符--不要在代码中硬编码用于表示换行字符** CWE-1102：用`PrintStream`、`PrintWriter`的`println()`来代替在字符串中使用硬编码换行符，也可以使用`System.lineSeparator()`获取运行时环境的换行符。
- **G.PRM.09 禁止使用Finalizer机制** CWE-459：删除对象的`finalize()`方法调用。  删除覆写`finalize()`方法;  删除调用`System.runFinalization()`与`Runtime.runFinalization()`。
- **G.CON.07 创建新线程时必须指定线程名** CWE-1099：创建线程时为线程指定具体的名称。
- **G.OTH.03 不用的代码段包括import，直接删除，不要注释掉--不用的代码段，直接删除，不要注释掉** CWE-546：删除注释或无用import语句。
- **G.ERR.10 尽量消除非受检的异常，不应该在整个类上使用SuppressWarning** CWE-391：如果需要使用@SuppressWarning注解来抑制告警信息，@SuppressWarning注解的应用范围应该最小化，避免直接为Class、Enum添加@SuppressWarning注解。
- **G.CON.01 对共享变量做同步访问控制时需避开同步陷阱--不要使用实例锁来保护静态共享数据** CWE-413：禁止使用一个实例锁来同步静态共享数据。
- **G.COL.02 优先使用泛型集合，而不是数组** CWE-471：相对于数组，推荐优先使用泛型集合。
- **G.DCL.04 避免枚举常量序号的产生依赖于ordinal()方法** CWE-758：为枚举常量赋固定的值，消除对ordinal()方法的依赖。
- **G.ERR.02 不要直接捕获异常的基类Throwable、Exception、RuntimeException** CWE-396：捕获具体的子异常类型，使用语法`(ExceptionType1 | ... | ExceptionTypeN 变量)`合并处理逻辑相同的异常。
- **G.TYP.13 在引用类型向下转换前用instanceof进行判断** CWE-1287：引用类型向下转换前用`instanceof`进行判断；除此之外其他的类型检查方式也是可行的（如直接判断Class类型），只要能保证类型可正确转换即可。
- **G.OBJ.02 不要在父类的构造方法中调用可能被子类覆写的方法** CWE-1062：1. 将需要调用的方法修改为private修饰（构造方法中调用private方法）  2. 将需要调用的方法修改为final修饰（构造方法中调用final方法）  3. 将类修改为final类
- **G.CON.10 线程中断由业务代码来协作完成，慎用Thread.interrupt方法** CWE-460：1、优先使用协作式的线程同步机制来通知一个线程中止作业，如java.util.concurrent包中的各种synchronizer，加锁的共享变量、volatile共享变量等。    2、如果需要一个线程让另一个线程中止执行，Java API推荐的方式...
- **G.TYP.08 字符串大小写转换、数字格式化为西方数字时，必须加上Locale.ROOT或Locale.ENGLISH** CWE-173：数字格式化为西方数字或字符串大小写转换时，加上`Locale.ROOT`或`Locale.ENGLISH`；
- **G.CON.06 使用新并发工具代替wait()和notify()** CWE-676：新开发的代码应避免使用wait()和notify()方法。
- **G.TYP.11 基本类型优于包装类型，注意合理使用包装类型** CWE-1235：尽量直接使用基本类型
- **G.CON.09 不要依赖线程调度器、线程优先级和yield()方法** CWE-1102：线程的运行应避免依赖通过setPriority()、Thread.yield()等方法设置的线程优先级。
- **G.CTL.03 switch语句要有default分支** CWE-478：switch语句中增加default分支。
- **G.OBJ.05 避免基本类型与其包装类型的同名重载方法** CWE-1107：对于重载方法，方法的参数类型要清晰明确，避免出现参数类型差别为封装类型与基本类型的重载方法。当方法的参数类型确实仅存在封装类型与基本类型的差别时，建议通过方法名进行区分。
- **G.PRM.10 不要创建临时变量作为return语句的返回值** CWE-1041：去除临时变量和赋值，直接内联到return语句中
- **G.SER.02 实现Serializable接口的可序列化类应该显式声明serialVersionUID** CWE-1066：对于需要实现序列化接口的Class，应该显式声明serialVersionUID。
- **G.OBJ.10 接口定义中去掉多余的修饰词** CWE-1041：删除接口中的属性与非默认方法的缺省修饰符。    通过类名调用
- **G.CTL.01 不要在控制性条件表达式中执行赋值操作或执行复杂的条件判断** CWE-1120：1、对于boolean型变量，在if判断中避免重复与true/false进行比较；  2、在条件判断中不要进行赋值操作；  3、对于复杂条件判断，建议结合业务场景进行合理的优化，比如：结合业务逻辑进行合理拆分、封装独立方法等，具体可参考代码示例中的场景3。
- **G.TYP.09 字符与字节的互相转换操作，要指明正确的编码方式** CWE-175：字符与字节的互相转换操作，要指明编码方式，推荐优先采用UTF_8编码。
- **G.OTH.03 不用的代码段包括import，直接删除，不要注释掉--不用的import语句，直接删除，不要注释掉** CWE-546：删除注释或无用import语句。
- **G.PRM.02 使用System.arraycopy()或Arrays.copyOf()进行数组复制** CWE-1176：使用`System.arraycopy()`或`Arrays.copyOf()`进行数组复制。
- **超大函数[JAVA]** CWE-1080：函数行数超过阈值（新增/修改均 >50 行，非空非注释）。
- **超大源文件[JAVA]** CWE-1080：源文件行数超过阈值（新增/修改均 >2000 行）。
- **超大圈复杂度[JAVA]** CWE-1121：圈复杂度超过阈值（新增/修改均 >20）。
- **超大深度函数[JAVA]** CWE-1124：函数嵌套深度超过阈值（新增/修改均 >4 层）。
- **冗余代码[JAVA]** CWE-1041：存在冗余/无效代码（工具判定，无固定阈值）。

### 🟢 提示

- **G.NAM.04 方法名应采用小驼峰命名** CWE-1099：方法名采用小驼峰命名。
- **G.FMT.07 应该避免空块，必须使用空块时，应采用统一的大括号换行风格** CWE-1078：建议将代码中的无效空块删除。
- **G.FMT.19 类和成员修饰符（如果存在）按Java语言规范建议的顺序显示** CWE-1076：对代码进行格式化处理。
- **G.FMT.18 块注释的缩进级别应与上下文代码相同** CWE-1113：对代码进行格式化处理。
- **G.OBJ.08 正确实现单例模式** CWE-1042：可通过如下方式保证正确实现单例模式：  - 将其构造方法设为私有；  - 防止对象在初始化被多个线程同时运行；  - 确保该对象不可序列化；  - 确保该对象无法克隆。
- **G.CMT.04 不写空有格式的方法头注释** CWE-1116：注释中对方法的描述信息不能为空，且应该使用@param、@return、@throws注解分别对方法的参数、返回值、抛出的异常信息做描述。    对于不需要添加注释的方法，将空有格式的javadoc注释删除。
- **G.DCL.02 局部变量被声明在接近它们首次使用的行** CWE-1126：将局部变量声明接近它们首次被使用的点，并在声明时初始化。
- **G.FMT.15 枚举常量间用逗号隔开， 换行可选** CWE-1078：删除多余空行。
- **G.NAM.07 避免使用具有否定含义布尔变量名** CWE-1099：修改变量名，去除否定含义的单词。
- **G.FMT.09 每行不超过一个语句** CWE-1078：对代码进行格式化处理。
- **G.FMT.01 源文件编码格式（包括注释）应该是UTF-8** CWE-174：将源文件、资源文件统一使用UTF-8编码格式进行保存。
- **G.EXP.02 用括号明确表达式的操作顺序，避免过分依赖默认优先级** CWE-783：用括号明确表达式的操作顺序，避免过分依赖默认优先级
- **G.ERR.07 一个方法不应抛出超过5个异常，并在Javadoc的@throws标签中记录每个抛出的异常及其条件** CWE-755：方法抛出异常的类型超过maxThrowNum时，建议对方法进行合理拆分或对异常进行封装。
- **G.OBJ.01 应避免定义public且非final的类属性** CWE-1090：将public类型的属性更改为private或设置为final。
- **G.FMT.04 一个类或接口的声明部分应该按照类变量、静态初始化块、实例变量、实例初始化块、构造器、方法的顺序出现，且用空行分隔** CWE-1076：对代码进行格式化处理。
- **G.NAM.05 常量名采用全大写单词，单词间以下划线分隔** CWE-1099：对于常量，应该采用全大写单词与下划线进行命名。    对于魔鬼数字，可采用如下方法进行优化：  - 如果有现成的API，不要定义数字，比如判断集合内元素是否为空时，不应该使用size() == 0，应使用isEmpty()方法；比如时间的比较判断，用ja...
- **G.MET.01 方法要简短--方法行数不应超过50行** CWE-1080,1124：将单个超大方法分解成多个方法。
- **G.FMT.17 应用于类、方法、类属性的每个注解独占一行** CWE-1113：对代码进行格式化处理。
- **G.CMT.05 文件头注释应该包含版权许可信息** CWE-1115：为.java文件添加文件头注释，文件头注释中添加版权许可信息，版权许可信息中的时间信息要与实际情况保持一致。
- **G.NAM.02 包名中的字母应小写，包名以点号分隔层级** CWE-1099：包名修改为仅使用小写字母、数字、下划线组成。
- **G.FMT.05 在条件语句和循环块中应该使用大括号** CWE-1078：对代码进行格式化处理。
- **G.NAM.03 类、枚举和接口名应采用大驼峰命名** CWE-1099：类、枚举和接口名应采用大驼峰命名。
- **G.CMT.06 注释与代码之间应该有空行或空格，注释符与注释内容之间应该有空格** CWE-1113：对代码进行格式化处理。
- **G.NAM.06 变量采用小驼峰命名** CWE-1099：变量名采用小驼峰命名。
- **G.CMT.03 方法的Javadoc中应该包含功能说明，根据实际需要按顺序使用@param、@return、@throws标签对参数、返回值、异常进行注释** CWE-1117：增加功能说明和相应标签。
- **G.CMT.03 方法的Javadoc中应该包含功能说明，根据实际需要按顺序使用@param、@return、@throws标签对参数、返回值、异常进行注释--功能描述和标签之间要有一个空行** CWE-1117：增加功能说明和相应标签。
- **G.FMT.16 case语句块结束时如果不加break，需要有注释说明(fall-through)** CWE-484：建议为每个case语句添加break，如果确实不需要添加break时，需要添加`$FALL-THROUGH$`注释。
- **G.FMT.14 不应插入多余空格使代码垂直对齐** CWE-1114：删除不必要的空格。
- **G.FMT.08 使用空格进行缩进，每次缩进4个空格** CWE-1114：使用空格进行缩进，每次缩进4个空格。
- **G.CMT.01 public或protected修饰的元素应添加Javadoc注释** CWE-1113：为public或protected修饰的元素应添加Javadoc注释。
- **G.FMT.06 对于非空块状结构，左大括号应该放在行尾，右大括号应该另起一行** CWE-1078：对代码进行格式化处理。
- **G.CMT.07 正式交付给客户的代码不应包含TODO/FIXME注释** CWE-546：正式交付的代码中，排查所有的TODO、FIXME注释，保证功能是完整的，已知缺陷都已经被修复，并将所有的TODO、FIXME注释删除。
- **G.FMT.10 行宽不超过120个窄字符** CWE-1078：代码行宽超过maxLineLength个窄字符时，在合理的位置进行换行处理。
- **G.NAM.01 标识符应由不超过64字符的字母、数字和下划线组成** CWE-1099：删除变量名称中的不合规字符或缩短变量名长度。
- **G.SER.01 尽量避免实现Serializable接口** CWE-499：对于支持序列化操作的类，其实例属性需支持序列化操作，不需要进行序列化操作的属性可以设置为transient。
- **G.MET.01 方法要简短--方法的代码块嵌套深度不应超过4层** CWE-1080,1124：重构和简化方法。
- **G.CMT.02 顶层public类的Javadoc应该包含功能说明和创建日期/版本信息** CWE-1115：在Javadoc中添加功能说明、添加@since注解，并在后面添加时间，例如：@since 2023-08-29
- **G.TYP.12 明确地进行类型转换，避免依赖隐式类型转换** CWE-704：直接明确进行类型转换
- **G.MET.05 对于返回数组或者容器的方法，应返回长度为0的数组或者容器，代替返回null** CWE-476：用长度为`0`的数组或者容器，来代替返回`null`,或者通过@Nullable标明返回值可以为`null`
- **G.FMT.20 数字字面量应该设置合适的后缀，long类型应该使用L作为后缀** CWE-1107：增加相应后缀。
- **G.MET.03 不应把方法的参数当做临时变量** CWE-471：在方法体中，应该避免对方法参数进行修改，包括重新赋值、自增/自减运算。如果需要，可以定义一个新的临时变量替代方法参数。
- **G.MET.01 方法要简短--方法的参数不应超过5个** CWE-1080,1124：重构和简化方法。
- **G.FMT.13 用空格突出关键字和重要信息** CWE-1076：对代码进行格式化处理。
- **G.FMT.02 一个源文件按顺序包含版权、package、import、顶层类，且用空行分隔** CWE-1115：对代码进行格式化处理。
