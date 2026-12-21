# 门禁规则 - Python

> 来源：蓝区规则集（黄区Python门禁规则集，20260126）
> 共 81 条门禁编码规则（G.* + 度量类）

---

## Python（.py）

### ⚪ 致命

- **G.EDV.03 避免在命令解析器中使用通配符** CWE-88：函数'chown','chmod'，'subprocess'等操作文件访问许可的函数或执行子进程的函数参数中不要使用包含有‘*’通配符
  ❌ 反例:
  ```python
##### 场景1：执行子进程的函数参数中包含"*"通配符
- 错误示例：
```python
import subprocess
import os

os.system('/bin/chmod 640 *')  # 不符合
subprocess.Popen('/bin/chown user:user *', shell=True)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：执行子进程的函数参数中包含"*"通配符
- 修复示例：执行子进程的函数参数中不要包含"*"通配符
```python
import subprocess
import os

file_path = 'test.txt'
subprocess.Popen(['/bin/chmod', '640', file_path], shell=False)  # 符合
subprocess.Popen(['/bin/chown', 'user:user', file_path], shell=False)  # 符合
os.chown(file_path, uid, gid, follow_symlinks=False)  # 符合，禁止对软链接对应的目标文件操作
  ```
- **G.PRJ.03 产品代码不要包含任何调试入口点** CWE-489：代码在交付前务必删除所有调试相关的代码。
  ❌ 反例:
  ```python
##### 场景1：代码中引入pdb模块
- 错误示例：代码包含pdb模块
```python
if not flag:
    import pdb
    pdb.set_trace()  # 不符合
print('.....')
  ```
  ✅ 正例:
  ```python
##### 场景1：代码中引入pdb模块
- 修复示例：删除所有调试相关的代码
```python
if not flag:
    ...  # 符合
print('.....')
  ```

### 🔴 严重

- **G.ERR.14 不要使用return、break、continue或抛出异常使finally块非正常结束** CWE-584：finnaly语句应该做try-except语句正常结束的代码总处理。
  ✅ 正例:
  ```python
##### 场景1：finally里出现return语句
- 修复示例：正确处理try代码块中可能产生的异常，不要在finally代码块中出现return语句
```python
def control_statement_in_finally(param):
    ret = -1
    try:
        ret = 1 / param
    except ZeroDivisionError:
        do_something()
    finally:
        # 符合
        do_finally()
    return ret
```
##### 场景2：finally语句非正常结束
- 修复示例：判断文件是否关闭，确保finally正常结束
```python
fp = None
try:
    fp = open('test_read.txt', encoding='utf8')
    print(fp.read())
except FileNotFoundError:
    print('文件不存在')
except UnicodeDecodeError:
    print('编码格式错误')
finally:
    if fp:   # 符合，关闭文件之前，增加判断，避免异常
        fp.close()
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--index** CWE-843：重写类的魔法函数`__index__`时返回int类型。
  ❌ 反例:
  ```python
##### 场景1：`__index__`返回类型
- 错误示例：  __index__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __index__(self, i):
        return 'repostory'  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__index__`返回类型
- 修复示例： __index__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __index__(self, i):
        return self.objs_repo.index(i)  # 符合
  ```
- **G.VAR.02 禁止使用global关键字声明不存在的外部变量** CWE-1092：1. 禁止使用global关键字声明不存在的外部变量。  2. 函数中修改全局变量时，需要使用`global`进行声明，对于仅需要读的场景，不需要使用`global`关键字。
  ❌ 反例:
  ```python
##### 场景1：global声明不存在的外部变量
- 错误示例：外部作用域中没有全局变量`variable`，在`test`函数内使用`global`创建了全局变量`variable`，这是不好的实践。
```python
def test():
    global variable  # 不符合，不存在全局变量variable
    variable = 1

test()
print(variable)
```
- 错误示例：函数中仅读取全局变量时，不需要使用`global`进行声明。
```Python
_variable = 1

def test():
    global _variable  # 不符合，仅读取全局变量时，不需要使用global进行声明
    print(_variable)

test()
  ```
  ✅ 正例:
  ```python
##### 场景1：global声明不存在的外部变量
- 修复示例：函数中修改全局变量时，需要使用`global`进行声明
```python
_variable = 1

def test():
    global _variable  # 符合
    _variable = 2

test()
print(_variable)
  ```
- **G.OPR.03 禁止使用is或is not运算符在内置类型之间作比较** CWE-1024：内置类型数值之间用`==`或`!=`来比较。
  ❌ 反例:
  ```python
##### 场景1：内置类型之间作比较
- 错误示例：
```python
def literal_comparison(param):
    return param is 2000   # 不符合，整数比较用is

literal_comparison(2000)  # True
literal_comparison(int("2000"))  # False
print(() is tuple())  # 不符合，元组比较用is，结果为True
print((1,) is tuple([1]))  # 不符合，元组比较用is，结果为False
  ```
  ✅ 正例:
  ```python
##### 场景1：内置类型之间作比较
- 修复示例：
```python
def literal_comparison(param):
    return param == 2000   # 符合，整数比较用==

literal_comparison(2000)  # True
literal_comparison(int("2000"))  # True
print(() == tuple())  # 符合，元组比较用==，结果为True
print((1,) == tuple([1]))  # 符合，元组比较用==，结果为True
  ```
- **G.FIO.03 禁止使用tempfile.mktemp创建临时文件** CWE-676：可以使用替代函数NamedTemporaryFile() 、mkstemp() 和 mkdtemp() ，这些函数调用的同时立即创建临时文件，避免攻击者利用时间差进行符号链接攻击。
  ❌ 反例:
  ```python
##### 场景1：使用tempfile.mktemp创建临时文件
- 错误示例：使用tempfile.mktemp创建临时文件

```python
import tempfile

filename = tempfile.mktemp()  # 不符合：生成的文件名与时间强相关，有可能引起重名风险
with open(filename, "w+") as tmp_file:
    ...
  ```
- **G.VAR.03 禁止覆盖外部作用域中的标识符** CWE-1092：避免局部变量和全局变量重名，以及参数，导入对象和本模块内部对象重名等。
  ❌ 反例:
  ```python
##### 场景1：局部变量和全局变量重名
- 错误示例：函数内部变量和外部的变量重名
```python
_global = 1

def test():
    _global = 2  # 不符合, 更外层作用域（模块命名空间）中变量被遮盖
    ...
  ```
  ✅ 正例:
  ```python
##### 场景1：局部变量和全局变量重名
- 修复示例：修改局部变量名称避免和外部变量重名
```python
_global = 1

def test():
    local_number = 2  # 符合
    if local_number == _global:
        raise MyException
  ```
- **G.EDV.10 禁止在处理XML数据时解析不可信的实体** CWE-611：在处理XML数据时必须关闭外部实体解析开关，若无法避免解析外部实体，则需对外部实体进行严格校验和净化；此外，建议使用defusedxml模块处理XML数据，详情可参考defusedxml官方文档。
  ❌ 反例:
  ```python
##### 场景1：XML外部实体漏洞
- 错误示例：存在XML外部实体漏洞
假设存在用户可配置的XML文件（xml_file.xml）如下：
```xml
<OSCONFIG version="v001">	
    <GuestOSType id="1" name="CentOS 7.4" OSType="linux" OSbit="64">		
        <MaxCPU>96</MaxCPU>		
        <MaxMemory>128</MaxMemory>	
    </GuestOSType>
</OSCONFIG>
```
##### 场景2：XML实体扩展漏洞
- 错误示例：存在XML实体扩展漏洞
```python
import xml.dom.minidom as dom

xml_path = input()
result = dom.parse(xml_path)  # 不符合：存在XML实体扩展漏洞
print(result)
  ```
- **G.FNM.01 禁止使用可变对象作为参数默认值** CWE-1056：仅可使用不可变对象作为参数默认值，例如：bool、int、float、complex、tuple、str、bytes、frozenset、None。
  ❌ 反例:
  ```python
##### 场景1：函数列表参数
- 错误示例：使用空列表作为默认值 
```python
# 不符合，函数参数使用空列表作为默认值
def fun(arg_a, list_arg=[]):
    list_arg.append(arg_a)
    print(list_arg)

fun(1)      # 打印[1]
fun(1)      # 打印[1, 1]
fun(1, [])  # 打印[1]
```
##### 场景2：函数字典参数
- 错误示例：使用空字典作为默认值
```python
# 不符合，函数参数使用空字典作为默认值
def fun(arg_a, list_arg={}):
    list_arg[arg_a] = arg_a
    print(list_arg)

fun(1)      # 打印{1: 1}
fun(2)      # 打印{1: 1, 2: 2}
fun(3, {})  # 打印{3: 3}
  ```
  ✅ 正例:
  ```python
##### 场景1：函数列表参数
- 修复示例：使用None作为默认值，在程序中重新初始化为空列表
```python
#  符合，函数参数使用None作为默认值，在函数体中初始化列表
def fun(arg_a, list_arg=None):
    list_arg = list_arg or []
    list_arg.append(arg_a)
    print(list_arg)

fun(1)  # 打印[1]
fun(1)  # 打印[1]
fun(1, [])  # 打印[1]
fun(1, {})  # 打印[1]
fun(1, ())  # 打印[1]
fun(1, False)  # 打印[1]
```
##### 场景2：函数字典参数
- 修复示例：使用None作为默认值，在程序中重新初始化为空字典
```python
# 符合，函数参数使用None作为默认值，在函数体中初始化字典
def fun(arg_a, list_arg=None):
    list_arg = {} if list_arg is None else list_arg
    list_arg[arg_a] = arg_a
    print(list_arg)
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--length_hint** CWE-843：重写类的魔法函数`__length_hint__`时返回非负整数。
  ❌ 反例:
  ```python
##### 场景1：`__length_hint__`返回类型
- 错误示例：  __length_hint__返回字符串类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __length_hint__(self):
        return 'repostory'  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__length_hint__`返回类型
- 修复示例： __length_hint__返回正整数类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __length_hint__(self):
        return len(self.objs_repo)  # 符合
  ```
- **G.FIO.04 临时文件使用完毕应及时删除** CWE-378,379：临时文件使用完毕后使用os.remove或os.unlink删除
  ❌ 反例:
  ```python
##### 场景1：临时文件使用完毕未及时删除
- 错误示例：
```python
import os
import tempfile

fd, path = tempfile.mkstemp()  # 不符合
try:
    with os.fdopen(fd, "w") as f:
        f.write('Hello, world!')
except Exception as e:
    doing_something()
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--len** CWE-843：重写类的魔法函数`__len__`时返回int类型。
  ❌ 反例:
  ```python
##### 场景1：`__len__`返回类型
- 错误示例：   __len__应该返回一个非负整数，此处返回float
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __len__(self):
        return len(self.objs_repo) / 10  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__len__`返回类型
- 修复示例：__len__应该返回一个非负整数，取整
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __len__(self):
        return len(self.objs_repo) // 10  # 符合
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--hash** CWE-843：重写类的魔法函数`__hash__`时返回int类型。
  ❌ 反例:
  ```python
##### 场景1：`__hash__`返回类型
- 错误示例：  __hash__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __hash__(self):
        return 'repostory'  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__hash__`返回类型
- 修复示例： __hash__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __hash__(self):
        return len(self.objs_repo)  # 符合
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--bytes** CWE-843：重写类的魔法函数时`__bytes__`返回bytes类型。
  ❌ 反例:
  ```python
##### 场景1：`__bytes__`返回类型
- 错误示例：  __bytes__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __bytes__(self):
        return 'repostory'  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__bytes__`返回类型
- 修复示例：  __bytes__返回bytes类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __bytes__(self):
        return b'repostory'  # 符合
  ```
- **G.CLS.10 未实现的数值运算类型魔法函数必须返回NotImplemented而不是抛出NotImplementedError** CWE-755：数值运算类型魔法函数返回NotImplemented而不是抛出NotImplementedError。
  ❌ 反例:
  ```python
在魔法函数中抛出NotImplementedError
```python
class Entity:
    def __init__(self, eid=0):
        self.eid = eid

class EntityA(Entity):
    def __eq__(self, other):
        raise NotImplementedError()

class EntityB(Entity):
    def __eq__(self, other):
        return self.eid == other.eid

if __name__ == '__main__':
    a = EntityA(eid=1)
    b = EntityB(eid=2)
    print(a == b)  # NotImplementedError
  ```
  ✅ 正例:
  ```python
在`a == b`的比较中解释器会先调用`a.__eq__`，发现`a.__eq__`方法返回`NotImplemented`后，会调用`b.__eq__`方法来完成功能。
```python
class Entity:
    def __init__(self, eid=0):
        self.eid = eid

class EntityA(Entity):
    def __eq__(self, other):
        return NotImplemented

class EntityB(Entity):
    def __eq__(self, other):
        return self.eid == other.eid

if __name__ == '__main__':
    a = EntityA(eid=1)
    b = EntityB(eid=2)
    print(a == b)  # False
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--getnewargs** CWE-843：重写类的魔法方法`__getnewargs__`时返回tuple类型。
  ❌ 反例:
  ```python
##### 场景1：`__getnewargs__`返回类型
- 错误示例：  __getnewargs__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __getnewargs__(self):
        return len(self.objs_repo)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__getnewargs__`返回类型
- 修复示例： __getnewargs__返回tuple类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __getnewargs__(self):
        return (1, 2)  # 符合
  ```
- **G.TYP.06 同一个字典表达式中各个键值不要相同** CWE-462：字典表达式不能包含相同的键值。
  ❌ 反例:
  ```python
##### 场景1：字典初始化键值
- 错误示例：字典变量包含相同的键值，并且对应的值不相同
```python
dict_duplicate_values = {"lilei": 20, "hanmeimei": 30, "wangqiang": 45, "lilei": 23}    # 不符合，键值有2个`lilei`
print(dict_duplicate_values)  # {'lilei': 23, 'hanmeimei': 30, 'wangqiang': 45}
  ```
  ✅ 正例:
  ```python
##### 场景1：字典初始化键值
- 修复示例：字典的键值各不相同

```python

dict_duplicate_values = {"lilei": 20, "hanmeimei": 30, "wangqiang": 45}    # 符合，键值没有重复的

print(dict_duplicate_values)  # {'lilei': 20, 'hanmeimei': 30, 'wangqiang': 45}
  ```
- **G.TYP.08 必须使用isinstance判断变量类型** CWE-241：使用isinstance而不是type来判断变量类型。
  ❌ 反例:
  ```python
使用type判断对象类型
```Python
is_integer = type(obj) is type(1)
  ```
  ✅ 正例:
  ```python
`isinstance`不仅会判断对象是否是目标类型的实例，还会判断对象是否是目标类型子类的实例，或者是否能通过目标类型的`__instancecheck__`校验。
```Python
is_integer = isinstance(obj, int)

is_integer_or_float = isinstance(obj, (int, float))
```
```Python
class B:
     pass

class C(B):
     pass

isinstance(C(), B)
```
```Python
class ABC(type):
    def __instancecheck__(cls, inst):
        return any(cls.__subclasscheck__(c)
                   for c in {type(inst), inst.__class__})

    def __subclasscheck__(cls, sub):
        candidates = cls.__dict__.get("__subclass__", set()) | {cls}
        return any(c in candidates for c in sub.mro())

class Integer(metaclass=ABC):
    __subclass__ = {int}

isinstance(1, Integer)
  ```
- **G.CLS.01 如果子类和父类中都有__init__方法，则子类中的__init__方法必须正确调用其父类__init__方法** CWE-573：在子类中使用super.__init__方法来调用父类的初始化方法。
  ❌ 反例:
  ```python
单继承场景，不调用父类初始化方法，导致父类初始化过程遗漏。
```python
class Base:
    def __init__(self):
        self.base_attr = 1

class Derived(Base):
    def __init__(self):
        self.derived_attr = 2

if __name__ == '__main__':
    derived_obj = Derived()
    print(derived_obj.base_attr)  # AttributeError: 'Derived' object has no attribute 'base_attr'
  ```
  ✅ 正例:
  ```python
单继承场景，子类调用父类初始化方法。
```python
class Base:
    def __init__(self):
        self.base_attr = 1

class Derived(Base):
    def __init__(self):
        super().__init__()
        self.derived_attr = 2

if __name__ == '__main__':
    derived_obj = Derived()
    print(derived_obj.base_attr)  # 1
  ```
- **G.PRJ.05 不用的代码段直接删除，不要注释掉** CWE-546：对不使用的旧代码应该及时删除，以免暴露程序接口，造成不安全的因素。
  ✅ 正例:
  ```python
##### 场景1：被注释的代码
- 修复示例：删除注释的代码
```python
 if __name__ == "__main__":
     if sys.argv[1].startswith('--'):
         option = sys.argv[1][2:]
         if option == "load":
             # 安装应用
             LoadCmd(option, sys.argv[2:3][0])
         elif option == "unload":
             # 卸载应用
             UnloadCmd(sys.argv[2:3][0])
         elif option == "unloadproc":
             # 卸载流程
             UnloadProcessCmd(sys.argv[2:3][0])
         else:
             Loginfo("Command {} is unknown".format(sys.argv[1]))
  ```
- **G.DSP.03 必须使用ssl.SSLSocket代替socket.Socket来进行安全数据交互** CWE-319：使用SSL/TLS安全协议保护传输的报文。
- **G.ERR.05 使用有明确业务属性的异常类型** CWE-544：尽量使用具体的异常类型，少使用范围很大的异常类型。
  ❌ 反例:
  ```python
##### 场景1：捕获异常
- 错误示例：捕获异常未指定异常类型
```python
try:
    ...
    exit(1)
except:  # 不符合，会将exit(1)抛出的SystemExit异常捕获
    ...
  ```
  ✅ 正例:
  ```python
##### 场景1：捕获异常
- 修复示例：捕获具体的异常类型,并将Exception放在最后捕获，用于处理未知异常。
```python
try:
    with open(file_name) as fd:
        ...
# 符合
except FileNotFoundError as e:
    ...
# 符合
except PermissionError as e:
    ...
# 符合
except Exception as e: 
    ...
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--bool** CWE-843：重写类的魔法函数时`__bool__`返回bool类型。
  ❌ 反例:
  ```python
##### 场景1：`__bool__`返回类型
- 错误示例：  __bool__返回要求bool类型，此处返回int
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __bool__(self):
        return len(self.objs_repo)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__bool__`返回类型
- 修复示例： 重写`__bool__`应该返回一个bool类型，True or False
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __bool__(self):
        return True if self.objs_repo else False  # 符合
  ```
- **G.DSP.02 安全场景下必须使用密码学意义上的安全随机数** CWE-338：出于安全加密目的的应用中禁止使用random模块生成的伪随机数，必须使用安全随机数。
  ❌ 反例:
  ```python
##### 场景1：使用random模块生成伪随机数
- 错误示例：使用random模块生成伪随机数
```python
import random

# 不符合：使用random模块生成伪随机数
sr = random.randint(0, 100)
  ```
- **G.OPR.01 对除法运算和模运算中的除数为0的情况做相应保护** CWE-369：1. 在除法运算前，对除数是否为0进行判断。 2. 通过捕获除0异常ZeroDivisionError的方式，来防止程序意外终止。
  ❌ 反例:
  ```python
##### 场景1：未对除数进行非零判断
- 错误示例：未对除数进行非零判断
```python
dividen_num = 0
divisor_num = 0

# 不符合：未对除数进行非0判断
division_result = dividen_num / divisor_num
remainder_result = dividen_num % divisor_num
  ```
  ✅ 正例:
  ```python
##### 场景1：未对除数进行非零判断
- 修复示例1：对除数进行非零判断
```python
dividen_num = 0
divisor_num = 0

# 符合：在进行除法运算前，先对除数做非0判断
if divisor_num != 0:
  division_result = dividen_num / divisor_num
  remainder_result = dividen_num % divisor_num
else:
  ...
```
- 修复示例2：捕获除零异常

```python
dividen_num = 0
divisor_num = 0

# 符合：通过捕获除0异常ZeroDivisionError的方式，来防止程序意外终止
try:
  division_result = dividen_num / divisor_num
except ZeroDivisionError:
  ...
else:
  ...
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--format** CWE-843：重写类的魔法函数`__format__`时返回str类型。
  ❌ 反例:
  ```python
##### 场景1：`__format__`返回类型
- 错误示例：  __format__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __format__(self):
        return len(self.objs_repo)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__format__`返回类型
- 修复示例： __format__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __format__(self):
        return 'repostory'  # 符合
  ```
- **G.FIO.01 在多用户系统中创建文件时应根据需要指定合适的权限** CWE-285：使用os.open函数，并指定第三个参数为0o755或更低级别。建议按照文件使用场景严格限制文件访问许可，阻止未授权的访问。
  ❌ 反例:
  ```python
##### 场景1：创建文件时没有指定权限
- 错误示例：创建文件时没有指定权限

```python
with open('testfile.txt', 'w') as fout:  # 不符合：创建文件时没有指定权限
    fout.write('hi, 2012')
  ```
  ✅ 正例:
  ```python
##### 场景1：创建文件时没有指定权限
- 修复示例：创建文件时指定了合适的权限

```python
import os
import stat

flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL  # 注意根据具体业务的需要设置文件读写方式
mode = stat.S_IWUSR | stat.S_IRUSR  # 注意根据具体业务的需要设置文件权限
with os.fdopen(os.open('testfile.txt', flags, mode), 'w') as fout:  # 符合：创建文件时在os.open的第三个参数指定了合适的权限
    fout.write('secrets!')
  ```
- **G.CTL.02 所有的代码都必须是逻辑可达的** CWE-561：必须保持代码逻辑可达。
  ❌ 反例:
  ```python
下面的几段代码都存在一些无法被执行到的代码。
```python
def function_with_return_dead_code(a):
    i = 10
    return i + a
    i += 1  # 这里的代码无法被执行到
```

```python
def function_with_raise_dead_code(a):
    if a:
        return a
    else:
        raise Exception("invalid value")
        do_something_else()  # 这里的处理将永远无法被执行
  ```
  ✅ 正例:
  ```python
修改方法：要么清理无法执行到的代码，要么调整代码位置，把逻辑修改正确。
```python
def function_with_return_no_dead_code(a):
    i = 10
    return i + a
```

```python
def function_with_raise_no_dead_code(a):
    if a:
        return a
    else:
        do_something_else()  # 如果do_something_else确实需要执行，那么调整它的位置
        raise Exception("invalid value")
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--str** CWE-843：重写类的魔法函数`__str__`时返回str类型。
  ❌ 反例:
  ```python
##### 场景1：`__str__`返回类型
- 错误示例：  __str__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __str__(self):
        return len(self.objs_repo)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__str__`返回类型
- 修复示例： __str__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __str__(self):
        return 'repostory'  # 符合
  ```
- **G.SER.04 禁止使用jsonpickle模块的encode/decode或dumps/loads函数** CWE-676：使用其它安全的序列化模块，否则就要进行严格的白名单、黑名单过滤。
  ❌ 反例:
  ```python
##### 场景1：代码中使用了jsonpickle模块
- 错误示例：
```python
import jsonpickle

poc = '{"py/reduce": [{"py/type": "subprocess.Popen"}, {"py/tuple": [{"py/tuple": ["cmd.exe", "/c", "calc.exe"]}]}]}'
# 成功启动计算器
jsonpickle.decode(poc)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：代码中使用了jsonpickle模块
- 修复示例：使用json模块
```python
import json

poc = '{"py/reduce": [{"py/type": "subprocess.Popen"}, {"py/tuple": [{"py/tuple": ["cmd.exe", "/c", "calc.exe"]}]}]}'
json.decode(poc)  # 符合
  ```
- **G.ERR.03 异常的类型定义必须继承自Exception** CWE-755：异常类必须继承自Exception。
  ❌ 反例:
  ```python
class AuthenticationError(BaseException):
    def __init__(self, message=None):
        super(AuthenticationError, self).__init__(message)
        self.http_code = 404

def handle_request(req):
    try:
        ...
    # 对中断做例外处理，因为异常继承自BaseException，若不做例外处理，则会因为中断导致覆盖AuthenticationError，最终被BaseException捕获
    except (KeyboardInterrupt, SystemExit):
        raise
    except AuthenticationError as e:
        return Response(e.http_code, e.message)
    except BaseException as e:  # 不建议使用BaseException作为最终的异常捕获类型
        return Response(400, e.message)
  ```
  ✅ 正例:
  ```python
class AuthenticationError(Exception):
    def __init__(self, message=None):
        super(AuthenticationError, self).__init__(message)
        self.http_code = 404

def handle_request(req):
    try:
        ...
    except AuthenticationError as e:
        return Response(e.http_code, e.message)
    except Exception as e:
        return Response(400, e.message)
  ```
- **G.SER.02 禁止序列化未加密的敏感数据** CWE-499：在将某个包含敏感数据的类序列化时，程序必须确保敏感数据不被序列化。这包括阻止包含敏感信息的数据成员被序列化，以及不可序列化或者敏感对象的引用被序列化。
  ❌ 反例:
  ```python
##### 场景1：序列化未加密含敏感信息
- 错误示例：
```python
import pickle

class Password:
    def __init__(self, password, id):
        self.password = password
        self.id = id

    def __getstate__(self):
        state = dict(self.__dict__)
        return state

dump_str = pickle.dumps(Password(12, 3))  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：序列化未加密含敏感信息
- 修复示例：序列化之前删除敏感数据
```python
import pickle

class Password:
    def __init__(self, password, id):
        self.password = password
        self.id = id

    def __getstate__(self):
        state = dict(self.__dict__)
        del state['password']  # 符合
        return state

dump_str = pickle.dumps(Password(12, 3))
  ```
- **G.VAR.01 禁止在变量的生命周期内修改其类型** CWE-843：保证变量在生命周期内部不改变其类型。
  ❌ 反例:
  ```python
##### 场景1：变量类型被改变
- 错误示例：
```python
variable: str = 1  # 不符合
variable = b'hello world'
  ```
  ✅ 正例:
  ```python
##### 场景1：变量类型被改变
- 修复示例：
```python
variable: int = 1
variable = 2  # 符合
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--getnewargs_ex** CWE-843：重写类的魔法方法`__getnewargs_ex__`时返回tuple类型，并且元素是(tuple, dict)类型。
  ❌ 反例:
  ```python
##### 场景1：`__getnewargs_ex__`返回类型
- 错误示例：  __getnewargs_ex__返回tuple类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __getnewargs_ex__(self):
        return (1, 2)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__getnewargs_ex__`返回类型
- 修复示例： __getnewargs_ex__返回tuple((tuple, dict))类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __getnewargs_ex__(self):
        return ((1,2),{1:2})  # 符合
  ```
- **G.FNM.04 不要将没有返回值的函数调用结果赋值给变量** CWE-573：不要将没有返回值的函数调用结果赋值给变量。
  ❌ 反例:
  ```python
##### 场景1：没有返回值的函数赋值给变量
- 错误示例：没有返回值的函数赋值给变量
```python
def division(x, y):
    try:
        print(x / y)
    except ZeroDivisionError:
        print('除数不能为0')

# 不符合，函数没有返回值
result = division(1, 2)
  ```
  ✅ 正例:
  ```python
##### 场景1：没有返回值的函数赋值给变量
- 修复示例：有返回值的函数赋值给变量
```python
def division_if_success_return_true(x, y):
    try:
        print(x / y)
    except ZeroDivisionError:
        return False
    return True

# 符合，函数返回值赋值给变量
result = division_if_success_return_true(1, 2)
  ```
- **G.ERR.09 在单个except代码块内，禁止重复捕获同类异常** CWE-754：捕获异常不要同时捕获父类异常和子类异常，不要重复捕获同一个异常。
  ❌ 反例:
  ```python
##### 场景1：同时捕获多个异常
- 错误示例：同时捕获父子异常类型
```python
try:
    with open(file_name) as fd:
        ...
except (FileNotFoundError, OSError):  # 不符合，FileNotFoundError继承自OSError，逻辑冗余
    ...
  ```
  ✅ 正例:
  ```python
##### 场景1：同时捕获多个异常
- 修复示例：捕获异常属于不同异常类型
```python
try:
    with open(file_name) as fd:
        ...
except (FileNotFoundError, PermissionError):    # 符合
    ...
  ```
- **G.EDV.04 禁止使用subprocess模块中的shell=True选项** CWE-1322：安全的做法是将shell参数置为False，前面的参数转成list列表，这样传入的参数里即使有注入指令也不会被解析执行。切记第1个参数中的list列表的第一个元素不允许是“bash”、“cmd”、“/bin/sh”，第二个元素不允许是“-c”；只有满足了...
  ❌ 反例:
  ```python
##### 场景1：在subprocess模块中开启shell=True
- 错误示例：在subprocess模块中开启shell=True
```python
import subprocess

# 不符合：开启shell=True
subprocess.check_call('/bin/ls -l', shell=True)
subprocess.Popen('/bin/ls *', shell=True)
subprocess.Popen('/bin/ls %s' % ('something',), shell=True)
subprocess.Popen('/bin/ls *', shell=True)
subprocess.Popen('/bin/ls %s' % ('something',), shell=True)
subprocess.Popen('/bin/ls {}'.format('something'), shell=True)
  ```
  ✅ 正例:
  ```python
##### 场景1：在subprocess模块中开启shell=True
- 修复示例：设置shell=False
```python
import subprocess

# 符合：设置shell=False
subprocess.check_call(['/bin/ls', '-l'], shell=False)
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--iter** CWE-843：重写类的魔法函数`__iter__`时返回iterator迭代器类型。
  ❌ 反例:
  ```python
##### 场景1：`__iter__`返回类型
- 错误示例：  __iter__返回要求iterator类型，此处返回列表
```python
class FirstBadIterator(object):
    """ __iter__ returns a list """

    def __iter__(self):
        return []  #  不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__iter__`返回类型
- 修复示例： __iter__应该返回一个iterator类型
```python
import six

class IteratorMetaclass(type):
    def __next__(cls):
        return 1

    def next(cls):
        return 2

@six.add_metaclass(IteratorMetaclass)
class IteratorClass(object):
    """Iterable through the metaclass."""

class FifthGoodIterator(object):
    """__iter__ returns a class which uses an iterator-metaclass."""
    def __iter__(self):
        return IteratorClass  # 符合
  ```
- **G.TYP.02 浮点型数据判断相等不要直接使用==** CWE-1077：浮点型数据判断相等不要直接使用==，使用math.isclose方法来处理，不要把浮点数作为HashMap的Key使用。
  ❌ 反例:
  ```python
##### 场景1：浮点数的比较
- 错误示例：使用浮点数比较数值是否相等
```python
first = 1.0 - 0.8
last = 0.8 - 0.6
if first == last:    
    do_something_true()  # 不符合，预期进入此代码块，执行其他业务逻辑，但事实上data1 == data2的结果在很多情况下可能为False
else:    
    do_something_false()  # 不符合，实际上会进入这里
  ```
  ✅ 正例:
  ```python
##### 场景1：浮点数的比较
- 修复示例：考虑浮点数的精度问题，可在一定的误差范围内判定两个浮点数值是否相等。这个误差应根据实际需要进行定义
```python
first = 1.0 - 0.8
last = 0.8 - 0.6
EPSILON = 1e-15
if abs(first - last) < EPSILON:    # 符合，预期会进入这里
    pass
```
- 修复示例：Python3.5以后的版本新增了math.isclose()方法，可以实现两个浮点数的比较，如果指接近相等则返回True，否则返回False
```python
import math

first = 3.0
last = 2.99998
print(math.isclose(first, last, rel_tol=1e-5))  # 符合，输出结果为True
  ```
- **G.CLS.09 重写类的魔法函数时必须返回其原型指定的类型--repr** CWE-843：重写类的魔法函数`__repr__`时返回str类型。
  ❌ 反例:
  ```python
##### 场景1：`__repr__`返回类型
- 错误示例：  __repr__返回int类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __repr__(self):
        return len(self.objs_repo)  # 不符合
  ```
  ✅ 正例:
  ```python
##### 场景1：`__repr__`返回类型
- 修复示例： __repr__返回str类型
```python
class Repostory:
    def __init__(self):
        self.objs_repo = list()

    def __repr__(self):
        return 'repostory'  # 符合
  ```
- **G.PRJ.06 正式发布的代码及注释内容不应包含开发者个人信息** CWE-215：删除身份证号码等敏感信息。应存储在代码外部的受强保护的加密配置文件或数据库中。
  ❌ 反例:
  ```python
##### 场景1：代码中包含个人信息
- 错误示例：代码中包含个人信息
```python
# 不符合: 代码中包含了个人工号信息
employee_no = 'a00123456'
  ```
  ✅ 正例:
  ```python
##### 场景1：代码中包含个人信息
- 修复示例：代码中没有个人信息
```python
# 符合: 代码中没有个人信息
line_no = 1
  ```
- **G.SER.03 禁止使用yaml模块的load函数** CWE-676：下载PyYAML模块的最新版本，并使用其提供的安全函数：  - yaml.load(data, Loader=SafeLoader) - yaml.load_all(data, Loader=SafeLoader) - yaml.safe_load(da...
  ❌ 反例:
  ```python
##### 场景1：使用yaml.load加载外部数据
- 错误示例1：使用yaml.load加载外部数据
```python
# PyYAML<5.1 版本成功启动计算器
import yaml

poc = "!!python/object/apply:subprocess.check_output [[\\"calc.exe\\"]]"
# 不符合：等价于 yaml.load(poc, Loader=yaml.Loader)
yaml.load(poc)
```
- 错误示例2：使用yaml.load加载外部数据
```python
# PyYAML<5.4 版本成功启动计算器
import yaml

poc = """!!python/object/new:tuple 
        - !!python/object/new:map 
        - !!python/name:eval
        - [ "__import__('os').system('calc.exe')" ]"""
# 不符合：等价于 yaml.load(poc, Loader=yaml.Loader)
yaml.load(poc)
  ```
  ✅ 正例:
  ```python
##### 场景1：使用yaml.load加载外部数据
- 修复示例：使用安全的函数加载外部数据
```python
import yaml

poc = "!!python/object/apply:subprocess.check_output [[\\"calc.exe\\"]]"
# 符合：等价于 yaml.load(poc, Loader=yaml.SafeLoader)
yaml.safe_load(poc)
  ```
- **G.CTL.01 同一个函数所有分支的返回值类型和个数保持一致** CWE-241：同一个函数所有分支的返回值类型和个数保持一致。
  ❌ 反例:
  ```python
下面的函数都包含`if`条件分支，但多分支的返回对象类型不一致。
```python
def function_with_no_else_return_statement(x):
    if x >= 0:
        return x + 1

def function_return_type_inconsistent(x):
    if x < 0:
        return
    return  x + 1
  ```
  ✅ 正例:
  ```python
INVALID_VALUE = -1

def function_with_return_statement(x):
    if x >= 0:
        return x + 1
    else:
        return INVALID_VALUE  

def function_return_type_consistent(x):
    if x < 0:
        return INVALID_VALUE  
    return x + 1
```

也可以使用类型注解，显式地提示出函数/方法预期的返回对象类型。需要注意的是，类型注解并不真正检查返回值类型和参数类型，只是一种预期。
```python
INVALID_VALUE = -1

def function_with_return_statement(x: int) -> int:
    if x >= 0:
        return x + 1
    else:
        return INVALID_VALUE 

def function_return_type_consistent(x: int) -> int:
    if x < 0:
        return INVALID_VALUE 
    return x + 1
  ```

### 🟡 一般

- **G.CTL.04 建议使用 for x in iterable 的方式循环处理可迭代对象** CWE-129：1. 使用 for x in iterable 的方式循环处理可迭代对象。  2. 有些场合下，需要在处理时使用每个元素的序号，这时可以使用`enumerate`内置函数来给元素加上序号形成元组。
- **G.FMT.06 每行只能导入一个模块** CWE-1078：1. 每行只能导入一个模块  2. 如果导入语句太长，可以放到元组中，然后换行。
- **G.IMP.02 使用 from ... import ... 语句的注意事项** CWE-573：使用`from ... import ...`方式导入多个模块时要避免导入重名对象，禁止使用`from ... import *`方式导入模块所有对象。
- **G.FIO.06 解压文件必须进行安全检查** CWE-409：禁止直接一次性递归解压压缩包全部内容，在解压前最少进行以下几点基础安全检查： 1. 文件个数是否超出业务预期个数； 2. 文件大小是否超出业务预期大小； 3. 文件大小是否超出目标目录所在磁盘空间。  建议根据需要，依赖其它工程手段加强防范，这些工程手段...
- **G.CMT.04 代码的注释位置和格式应该在项目内保持统一** CWE-1113：1. 注释应该与其描述的代码保持同样的缩进，放在被注释代码块的上方相邻位置，使用#开头，#后面一个空格然后写注释文本。  2. 代码行的行尾添加注释，为了提高可读性，行尾注释应该至少离开代码2个空格，#后面一个空格然后写注释文本。
- **G.NAM.04 避免在无关的标识符或无关的概念之间重用名字， 避免因重名而导致的意外赋值和错误引用** CWE-1109：应避免重用名字的场景如下：    1. 标识符的命名避免和内置函数、内置类以及Python关键字重复。    2. 避免重复定义函数、类方法或类。    3. 标识符命名避免与当前导入的模块名称重名。    4. 避免在函数中定义与参数名称相同的变量，这...
- **G.FMT.04 用空格突出关键字和重要信息** CWE-1114：建议加空格的场景： - 逗号、分号、冒号（假如用到的话）只在后面加空格。  - 比较操作符">"、">="、"<"、"<="、"=="，赋值操作符"="、"+="，算术操作符"+"、"-"、"%"，逻辑 操作符"and"、"or"等双目操作符的前后加空格...
- **G.DSP.01 将敏感对象发送出信任区域前进行签名并加密** CWE-347：敏感信息跨信任域传递时要进行签名并加密。
- **G.FMT.04 用空格突出关键字和重要信息--关键字后** CWE-1114：关键字后面要有1个空格。
- **G.FNM.06 使用return代替StopIteration来结束生成器** CWE-573：用`return`代替`raise StopIteration`来结束生成器的迭代
- **G.TYP.07 使用dict[key]获取 value 时需要注意保证 key 在有效的范围内** CWE-129：1. 尽量避免直接使用dict[key]的方式从字典中获取value，如果一定要使用，需要注意对key not in dict的情况做异常处理。  2. 使用dict.get(key)方法获取value，并且在使用dict.get方法时应设置默认值并对返...
- **G.CMT.02 类的文档字符串写在类声明(class ClassName:)所在行的下一行，并向后缩进4个空格** CWE-1114：类的文档字符串应位于类定义头部的下一行，相对于class关键字缩进4个空格，与内部定义的方法、数据成员具有相同的缩进量。  1.使用单行文档字符串时，前导三引号和结束三引号保持在同一行。  2.使用多行文档字符串时，以前导三引号开头，结束三引号要自成一行。
- **G.ERR.08 禁止通过异常泄露敏感数据** CWE-209：当异常会被传递到信任边界以外时，必须同时对敏感的异常信息和敏感的异常类型进行过滤。
- **G.FMT.04 用空格突出关键字和重要信息--算术操作符** CWE-1114：建议加空格的场景： - 逗号、分号、冒号（假如用到的话）只在后面加空格。  - 比较操作符">"、">="、"<"、"<="、"=="，赋值操作符"="、"+="，算术操作符"+"、"-"、"%"，逻辑 操作符"and"、"or"等双目操作符的前后加空格...
- **G.FMT.04 用空格突出关键字和重要信息--分隔符** CWE-1114：标点符号后面要有1个空格。
- **G.CNP.01 建议为communicate传入超时参数来防止子进程死锁或失去响应** CWE-833：在使用subprocess模块来管理子进程时，给communicate方法传入timeout参数，以避免子进程死锁或失去响应。
- **G.DSP.04 禁止在用户界面、日志中暴露不必要信息** CWE-532：在日志中禁止记录口令、密钥等敏感信息，包括这些敏感信息的加密密文，防止产生敏感信息泄露风险。若因为特殊原因必须要记录日志，应该使用固定长度的星号（*）代替这些敏感信息。
- **G.FMT.03 合理安排空行--嵌套定义空1行** CWE-1114：嵌套定义前应有 1 个空行。
- **G.OPR.02 与None作比较要使用is或is not，不要使用等号** CWE-1024：与None作比较要使用`is`或`is not`。
- **G.CLS.06 类的方法建议统一按照一种规则进行排列** CWE-1078：建议类的多个方法按照如下的顺序组织：  1. `__new__`静态方法  2. `__init__`方法  3. `__post_init__`方法  4. 其它魔法函数  5. `@property`修饰的对象属性  6. `@staticmetho...
- **G.FMT.01 程序块应该采用4个空格缩进风格编写** CWE-1114：程序块采用4个空格缩进风格，不能使用tab键。
- **G.FIO.05 构造文件路径时应屏蔽操作系统的差异，建议使用库函数辅助构造** CWE-1100：使用`os`，`pathlib`库来操作路径。
- **G.FMT.08 一行只写一条语句--定义** CWE-1078：函数体要单起一行，不能和函数定义部分共用一行。
- **G.ERR.06 raise语句必须包含异常实例** CWE-687：raise语句抛出异常实例，或者在except语句范围内。
- **G.ERR.10 同时使用多个except语句时，要注意异常捕获的顺序** CWE-754：注意异常捕获的顺序，先捕获子异常类型，再捕获父异常类型。
- **G.FMT.03 合理安排空行--类内方法空1行** CWE-1114：类中的方法定义之间空一行。
- **G.FMT.05 导入部分(imports)应该置于模块注释和文档字符串之后，模块全局变量和常量声明之前** CWE-1078：1. 导入语句应该置于模块注释和文档字符串之后，模块全局变量和常量声明之前。  2. 非导入语句如全局变量等应置于导入语句之后，更改环境路径为目的的代码如sys.path.append以及猴子补丁等可以视作导入代码。  3. 如果文件中定义了类似`__a...
- **G.CMT.03 公共函数的文档字符串写在函数声明(def function_name(param):)所在行的下一行，并向后缩进4个空格** CWE-1114：公共函数的文档字符串写在函数声明(def function_name(param):)所在行的下一行，并向后缩进4个空格。  1.使用单行文档字符串时，使用三引号作为定界符，前导三引号和结束三引号应该保持在同一行。  2.使用多行文档字符串时，使用三引号...
- **G.CMT.01 模块文档字符串写在文件的顶部，Shebang和文件编码声明之后，导入(imports) 部分之前的位置，不需要缩进** CWE-1114：模块文档字符串应写在文件开始处，顶格不缩进，整体位置在Shebang和文件编码声明之后，导入(import) 部分之前。  文档字符串使用三引号作为定界符，以前导三引号开头，结束三引号要自成一行。
- **G.FMT.03 合理安排空行--类间空2行** CWE-1114：顶级的类定义或函数定义之间，需要2个空行。
- **G.TES.01 禁止在生产版本的业务代码中使用assert** CWE-617：正式发布代码中应删除assert语句。
- **G.NAM.01 使用统一的命名风格** CWE-1099：1. 常用标识符类型的命名风格推荐表：  | 类别  | 公有  |  私有 |  | ------------ | ------------ | ------------ |  |Modules |lower_with_under |_lower_wi...
- **超大函数[PYTHON]** CWE-1080：函数行数超过阈值（新增/修改均 >50 行，非空非注释）。
- **超大源文件[PYTHON]** CWE-1080：源文件行数超过阈值（新增/修改均 >2000 行）。
- **超大圈复杂度[PYTHON]** CWE-1121：圈复杂度超过阈值（新增/修改均 >20）。
- **超大深度函数[PYTHON]** CWE-1124：函数嵌套深度超过阈值（新增/修改均 >4 层）。
- **冗余代码[PYTHON]** CWE-1041：存在冗余/无效代码（工具判定，无固定阈值）。
