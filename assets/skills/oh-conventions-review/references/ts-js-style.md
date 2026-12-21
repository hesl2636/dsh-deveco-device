# TypeScript/JavaScript 编码规范

源文档：
- [OpenHarmony应用TS&JS编程指南](https://gitcode.com/openharmony/docs/blob/master/zh-cn/contribute/OpenHarmony-Application-Typescript-JavaScript-coding-guide.md)
- [JavaScript语言通用编程规范](https://gitcode.com/openharmony/docs/blob/master/zh-cn/contribute/OpenHarmony-JavaScript-coding-style-guide.md)

> OpenHarmony 方舟编译运行时只支持严格模式的 TS/JS 代码。本规范适用于 `.ts`/`.js`/`.ets` 文件。

## 目录
1. [环境限制](#环境限制)
2. [命名规范](#命名规范)
3. [声明与初始化](#声明与初始化)
4. [数据类型](#数据类型)
5. [运算与表达式](#运算与表达式)
6. [函数](#函数)
7. [类与对象](#类与对象)
8. [异常与异步](#异常与异步)
9. [TypeScript 类型](#typescript-类型)

## 环境限制

### 规则 1.1：使用严格模式

OpenHarmony 方舟运行时只支持严格模式。TS/JS 代码须在严格模式下编写。

```typescript
'use strict';
```

### 规则 1.2：禁止 eval()

`eval()` 会导致代码混乱、可读性差、安全漏洞。

```typescript
// 禁止
console.log(eval('{ a: 2 }'));
```

### 规则 1.3：禁止 with() {}

`with` 让代码语义不清晰，对象属性可能与局部变量冲突。

```typescript
// 禁止
with (foo) { ... }
```

### 规则 1.4：禁止动态创建函数

禁止用 `new Function()` 构造函数，有安全漏洞风险。用函数声明或函数表达式。

```typescript
// 禁止
let add = new Function('a', 'b', 'return a + b');

// 正确
function add(a: number, b: number): number { return a + b; }
```

## 命名规范

### 规则 2.1：英文拼写命名

须使用正确的英文拼写，禁止拼音。

### 规则 2.2：命名风格

| 元素 | 风格 | 示例 |
|------|------|------|
| 类名/枚举名/命名空间 | `UpperCamelCase` | `UserService` |
| 变量/方法/参数 | `lowerCamelCase` | `userName` |
| 常量/枚举值 | 全大写下划线 | `MAX_USER_SIZE` |

## 声明与初始化

### 规则 3.1：用 const/let 而非 var

只读变量用 `const`，可变变量用 `let`。禁止 `var`。

```typescript
const number = 1;
let count = 1;
```

## 数据类型

### 规则 4.1：不省略浮点数前后 0

```typescript
// 禁止
const num = .5;
const num = 2.;

// 正确
const num = 0.5;
const num = 2.0;
```

### 规则 4.2：用 isNaN() 判断 NaN

`NaN !== NaN` 为 `true`，必须用 `isNaN()` 或 `Number.isNaN()`。

### 规则 4.3：浮点数不用 == / === 比较

浮点数精度问题导致 `0.1 + 0.2 === 0.3` 为 `false`。用 `Math.abs(a - b) < EPSILON`。

### 规则 4.4：数组不用非数字属性

数组只存有序数据。需添加属性时用 `Map` 或 `Object`。

### 规则 4.5：数组遍历用 Array 方法

优先 `forEach`/`map`/`filter`/`reduce`/`find`/`some`/`every`。禁止 `for-in` 遍历数组。

## 运算与表达式

### 规则 5.1：用 === / !== 而非 == / !=

`==` 会自动类型转换。类型确定时用 `===` 提高效率和准确性。

### 规则 5.2：不在控制条件中赋值

```typescript
// 禁止
if (a = b) { ... }
while (c = d) { ... }
```

## 函数

### 规则 6.1：一致的 return

函数要么所有路径都返回值，要么都不返回。禁止部分分支 return 部分不 return。

### 规则 6.2：不用 arguments，用 rest

```typescript
// 禁止
function foo() { return arguments[0]; }

// 正确
function foo(...args: number[]) { return args[0]; }
```

### 规则 6.3：约束 this 作用域

不要将 `this` 赋值给变量。约束 `this` 在一个 scope 内使用。用箭头函数绑定 `this`。

## 类与对象

### 规则 7.1：用点号访问属性

```typescript
obj.prop       // 正确
obj['prop']    // 禁止（计算属性例外）
```

### 规则 7.2：不修改内置对象原型

禁止修改 `Object.prototype`/`Array.prototype` 等内置对象原型。

### 规则 7.3：不删除可计算属性

禁止 `delete obj[key]`，用 `obj[key] = undefined` 或 `Map`。

## 异常与异步

### 规则 8.1：finally 不非正常结束

禁止在 `finally` 中用 `return`/`break`/`continue`/`throw`。

### 规则 8.2：禁用不必要的 return await

```typescript
// 禁止
async function foo() { return await bar(); }

// 正确
async function foo() { return bar(); }
```

### 规则 8.3：不等待非 Thenable

禁止 `await` 非 Promise 值。

## TypeScript 类型

### 规则 9.1：显式声明返回类型

函数和类方法必须显式声明返回值类型。

```typescript
function add(a: number, b: number): number { return a + b; }
```

### 规则 9.2：避免 any

- 不允许定义 `any` 类型
- 不允许用 `any` 作为参数传递
- 不允许在赋值中使用 `any`
- 不允许调用类型为 `any` 的变量
- 不允许访问类型为 `any` 的对象的成员
- 不允许函数返回值类型为 `any` 或 `any[]`

### 规则 9.3：类型导入导出一致

```typescript
// 正确
import { Foo } from './foo';
export { Foo };

// 或
import type { Foo } from './foo';
export type { Foo };
```

## 检视要点

1. 是否使用严格模式。
2. 是否使用 `eval`/`with`/`new Function`（禁止）。
3. 是否用 `const`/`let` 而非 `var`。
4. 是否用 `===`/`!==` 而非 `==`/`!=`。
5. 浮点数比较是否用 `Math.abs` 而非 `==`。
6. `NaN` 判断是否用 `isNaN()`。
7. 数组是否用了非数字属性。
8. 数组遍历是否用了 `for-in`（禁止）。
9. 是否在控制条件中赋值（禁止）。
10. `return` 是否一致（全返回或全不返回）。
11. 是否用 `arguments`（禁止，改用 rest）。
12. `this` 是否赋值给了变量（禁止）。
13. 是否修改了内置对象原型（禁止）。
14. `finally` 中是否有 `return`/`break`/`continue`/`throw`（禁止）。
15. 是否有不必要的 `return await`。
16. TS 函数是否显式声明返回类型。
17. 是否使用 `any` 类型（禁止）。
18. 类型导入导出是否一致。
