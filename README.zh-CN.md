# EdgeEver Sync（Obsidian 插件）

把 [Obsidian](https://obsidian.md) 仓库与自建的 [EdgeEver](https://github.com/tianma-if/edgeever) 实例双向同步。

编辑器继续用 Obsidian，EdgeEver 存权威副本，所以同样的笔记在 EdgeEver 网页版和手机端都能看到。

**增量同步** —— 只传变化的部分。**冲突不丢数据** —— 任何情况下都不会静默覆盖。

[English](README.md)

---

## 为什么做这个

EdgeEver 已经有网页版和手机端，缺的是一个带插件生态的桌面编辑器。与其重写一套 UI，
不如让 Obsidian 当编辑器、EdgeEver 当同步后端。

两边都存 markdown，中间不需要任何格式转换。

## 环境要求

- Obsidian **1.15.1** 或更新（桌面版 / 手机版都行）—— 这是实际测试过的版本
- 一个能登录的 EdgeEver 实例
- Node.js 18+（仅从源码构建时需要）

## 安装

### 用发布包（推荐）

1. 从[最新发布](../../releases/latest)下载 `main.js`、`manifest.json`、`styles.css`
2. 放进 `<你的仓库>/.obsidian/plugins/edgeever-sync/`
3. Obsidian → **设置 → 第三方插件** → 如果**安全模式**开着就先关掉 → **启用**「EdgeEver Sync」

> `.obsidian` 目录以点开头，Finder 和资源管理器默认隐藏。
> macOS 按 `Cmd+Shift+.`、Windows 按 `Ctrl+H` 可以显示隐藏文件；
> 或者用下面的安装脚本，它会自动处理。

### 用安装脚本

```bash
git clone https://github.com/yidoer/edgeever-sync.git
cd edgeever-sync
npm install
npm run build
npm run install-plugin          # 自动识别你的仓库
```

有多个仓库时：

```bash
npm run install-plugin -- "D:\笔记\我的仓库"
```

### 手机上装

Obsidian 的 iOS / Android 版支持第三方插件。把三个文件放进
`<仓库>/.obsidian/plugins/edgeever-sync/`（比如通过同步盘），然后照常启用即可。

插件的 `manifest.json` 里是 `"isDesktopOnly": false`，且只用了手机端可用的 API。

## 配置

1. Obsidian → **设置 → EdgeEver Sync**
2. **实例地址** —— 例如 `https://demo.edgeever.org`
3. **用户名** + **密码** → 点**登录**

密码只用于换一次会话令牌，不会写入磁盘。账号开了两步验证的话，会多出一步让你输入
验证器代码或恢复码。

4. 点**立即同步**，或在命令面板执行 `立即同步`

## 同步范围

| 会同步 | 说明 |
|---|---|
| Markdown 笔记 | 双向、增量 |
| 标签 | 从 front-matter 读，三种 YAML 写法都支持 |
| 笔记本 → 文件夹 | 服务端的树映射成仓库里的文件夹 |
| 附件 | 上传并改写链接；反向下载暂未实现 |

不同步：Obsidian 自身设置、插件配置、canvas 画布、工作区布局。

## 冲突怎么处理

每次同步都三方比对：上次双方一致的状态、仓库里的文件、服务端的笔记。

| 情况 | 结果 |
|---|---|
| 只有本地改了 | 推到服务端 |
| 只有服务端改了 | 拉到本地 |
| 两边都改但内容一样 | 什么都不做 |
| 两边改得不同 | **本地副本存进 `.edgeever/conflicts/`，然后拉服务端版本** |
| 服务端删了，本地没动 | 删本地文件 |
| 服务端删了，本地改过 | **本地副本存进 `.edgeever/conflicts/`** |
| 本地删了，服务端没动 | 删服务端 |

冲突永远不删掉任何改动。服务端还有 `expectedRevision` + `expectedContentHash` 乐观锁，
"读取之后被别人改过"这种情况也能抓到。

冲突文件名带可读时间戳：`我的笔记 (conflict 2026-12-13 2210).md`

## 笔记和文件怎么对应

EdgeEver 的笔记有 id，Obsidian 的文件有路径，用 front-matter 桥接：

```yaml
---
edgeever-id: memo_0af31c9d
edgeever-notebook: nb_123
---
# 我的笔记

正文…
```

- **文件名就是标题** —— `我的笔记.md`。id 在 front-matter 里，不占文件名
- 重名时用 ` 2`、` 3`，和 Obsidian 自己的处理方式一致
- 你自己的 front-matter 键原样保留，不会被覆盖
- 早期版本会在文件名后加 id 后缀，已同步的文件启动时自动改名；只动带 `edgeever-id` 的笔记

## 命令

| 命令 | 作用 |
|---|---|
| `立即同步` | 马上同步一次 |
| `登录 EdgeEver` | 提示去哪里登录 |
| `重置同步状态（重新拉取全量）` | 忘掉游标，下次全量拉一遍 |

## 界面语言

设置页顶部有语言选择器：

- **跟随 Obsidian**（默认）—— 读 Obsidian 自己的语言设置
- **English** / **中文**

切换后立刻生效：命令名、状态栏、所有提示都会变，不需要重启。

## 安全

这个插件**会把笔记内容发到你的机器之外** —— 这正是它的用途所在。所以这里写清楚：
发到哪里、存了什么。

**网络目标。** 插件只访问**一个**主机：你在设置里填的实例地址。没有硬编码服务器、
没有遥测端点、没有更新检查。每个请求都在 `src/client.js` 里拼成
`${instanceUrl}${path}`，bundle 里没有别的地方构造 URL。请求走 Obsidian 的
`requestUrl`，所以自建实例放在任何域名都能用，不受浏览器 CORS 限制。

**凭据。** 密码只用一次去换会话令牌，**不写入磁盘**。本地只保存会话令牌，和实例地址、
用户名一起放在 `data.json`。要退出登录，清空该文件或那个令牌字段即可。

**本地存了什么。** `.edgeever/state.json` 保存同步游标，以及每条笔记的上次一致内容哈希
和 EdgeEver id —— **存的是哈希，不是笔记正文**。冲突副本写在 `.edgeever/conflicts/`。

**文件访问。** 插件只通过 Vault API 读写它所在的那个仓库，不打开任意路径。bundle 里
没有 `fs`、`path`、`child_process`、`eval` 或 `new Function`。

**请求范围。** 只用同步需要的端点：`/api/health`、`/api/v1/auth/*`、
`/api/v1/notebooks`、`/api/v1/sync/*`、`/api/v1/memos/*`、`/api/v1/resources/*`。

不想只靠信任的话：`src/client.js` 只有 236 行，包含了插件的全部网络调用。

## 参与开发

```bash
npm install
npm test           # 99 个单元测试
npm run dev        # 改完自动重新打包
npm run build      # 产出单个 main.js
```

```
src/mapping.js     路径、front-matter、哈希
src/reconcile.js   纯函数：三方合并决策
src/engine.js      拉取 → 对账 → 写回
src/client.js      EdgeEver REST 客户端
src/attachments.js 引用解析 + multipart 上传
src/mfa.js         验证码 / 恢复码
src/i18n.js        多语言文案
src/main.js        插件入口：设置页、命令、仓库适配层
tests/             99 个测试，不依赖网络和 Obsidian
```

`reconcile.js` 和 `mapping.js` 不依赖 Obsidian API —— **最容易写错的部分做到了最容易测**。

### 在真实仓库上验证

```bash
node scripts/verify-tags.mjs "<仓库路径>"   # 扫全库检查 front-matter 解析
node scripts/install.mjs --list             # 列出识别到的仓库
```

## 已知限制

- 附件只上传，远端资源拉到本地还没做
- 笔记本只从服务端拉；本地新建文件夹不会创建远端笔记本
- 冲突需要手工处理 —— 副本保住了，但没有合并界面
- Obsidian 的设置、canvas、工作区不同步

## 许可证

MIT，见 [LICENSE](LICENSE)。
