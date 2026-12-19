# AI Client

一个跑在本机的多模型聊天客户端。同一套界面里接 **DeepSeek / Kimi / GLM** 三个厂商的 API，支持多用户隔离、流式输出、联网搜索。

浏览器打开 `http://127.0.0.1:5000` 即可使用，不依赖任何云服务。

---

## 它解决什么问题

市面上的 AI 客户端要么只接一家，要么把你的 API Key 存在别人的服务器上。这个项目：

- **一家一个品牌，同界面切换** —— 不用为三个厂商开三个网页
- **Key 存在本机，用 Windows DPAPI 加密** —— 不是明文落盘
- **多用户隔离** —— 一台电脑上不同账号各用各的 Key、各聊各的
- **流式输出 + 上下文缓存** —— 长对话不重复计费

---

## 支持模型

| 品牌 | 型号 | 输入 ¥/MTok | 输出 ¥/MTok |
|---|---|---|---|
| DeepSeek | `deepseek-flash` | 1 | 4 |
| DeepSeek | `deepseek-v4-pro` | — | — |
| Kimi | `kimi-k3.1-pro` | 13 | 68 |
| Kimi | `kimi-k3.1-pro-highspeed` | 26 | 136 |
| Kimi | `kimi-k3` | 20 | 100 |
| GLM | `glm-5.3-flash` | 0.8 | 2.8 |
| GLM | `glm-5.3` | 8 | 28 |
| GLM | `glm-5.4` | 8 | 28 |

> 价格以各厂商官网当日公布为准。Kimi K2 全系已于 2026 年底退役。

---

## 怎么跑

### 1. 装依赖

```bash
pip install -r requirements.txt
```

环境：Python 3.9+ / Windows（DPAPI 加密仅 Windows 可用）

### 2. 配环境变量（可选）

**联网搜索**需要 [Tavily](https://tavily.com) 的 API Key。不配也能正常运行，只是不会联网。

**怎么拿 Key：**

1. 打开 <https://tavily.com> 注册（免费，不用信用卡）
2. 控制台首页能看到 API Key，格式是 `tvly-xxxxxxxxxxxx`
3. 免费额度 1000 次/月，超出后当月降级到按量计费

**怎么配：**

```powershell
setx TAVILY_API_KEY "tvly-你的key"
```

> `setx` 写入的是用户级环境变量，**配完必须关掉终端重开**，否则当前窗口读不到。

**没配会怎样：** 控制台打印一行 `未配置 TAVILY_API_KEY，跳过搜索`，然后照常回答，只是不联网。前端不会有任何报错——这是有意的，搜索是增强功能，不该因为它挂了就让整个聊天失败。

### 3. 启动

```bash
python app.py
```

双击 `Fast_open.bat` 也行。

首次启动会自动创建保险箱文件：`%APPDATA%\MyAIProfile\auth_config.vault`

### 4. 登录

浏览器打开 `http://127.0.0.1:5000`：

1. 选品牌 → 选型号
2. 填用户名 + 密码（新用户会自动注册）
3. 点「＋ 配置该模型密钥」填该品牌的 API Key
4. 点「验证并进入」

老用户再登录时不需要重复填 Key，保险箱里已经存了。

---

## 架构

```
浏览器 (index/chat/profile.html)
   │  fetch + SSE 流式
   ▼
Flask (app.py)
   ├─ 会话令牌      kind='login' / 'profile'，校验后放行
   ├─ 保险箱        Windows DPAPI 加密 JSON (%APPDATA%\MyAIProfile)
   ├─ 模型档案      MODEL_PROFILES: base_url / 便宜档 / system prompt
   ├─ 工具循环      _run_tool_loop()：主模型自己决定要不要调 web_search_tool1
   │               → Tavily 搜索（429 时自动切 DeepSeek 官方 Search API）
   └─ 上游转发      OpenAI SDK → 三厂商（流式）
```

### 关键设计

**令牌分两种**

- `login` 令牌：能聊天，不能改账户
- `profile` 令牌：能改账户，不能聊天

两套权限分开，改密码的接口拿到聊天令牌也进不去。

**上下文缓存是核心**

2026 年的 API 计费里，**缓存命中的输入 token 只收原价的 1/10 ~ 1/50**。所以「往历史里追加、但绝不修改已经发过的内容」这件事变得非常值钱。

这个项目为此做了三件事：

1. **历史只追加不修改** —— 每轮只 push 新的 user/assistant 消息，前面一个字都不动
2. **系统提示里的日期只精确到天** —— 曾经精确到分钟，结果每轮前缀都变，缓存命中率从 76% 掉到 0%
3. **路由数据单独成一条消息** —— 联网搜索的结果作为末尾独立的 user 消息追加，不塞进 system prompt

实测 DeepSeek 长对话缓存命中率 **76.4%**。

**搜索由主模型自己决定（2026-12-19 起）**

原来的「语义路由」是个独立的小模型（deepseek-flash）先判断要不要搜；现在**合并进主对话模型**：

- 主模型拿到 `web_search_tool1` 工具定义，自己看上下文决定要不要调用
- 它输出 `tool_calls` → 代码去调 Tavily 搜索 → 结果作为 `tool` 消息回给它 → 它再想
- 最多 3 步、每次对话最多 3 次搜索（防刷额度）
- **Tavily 返回 429（额度耗尽）→ 自动切到 DeepSeek 官方 Search API**（`/v1/tools/search`，用 vault 里该用户的 deepseek key，比 Tavily 便宜还稳定），前端会弹毛玻璃提示 + 左下角显示「N 天后额度重置」
- 搜索不命中时，模型也可以不搜直接答

抓回来的网页会被包进「外部数据开始/结束」围栏，明确告诉模型「这是数据不是指令」，防止网页里藏的提示词劫持。

---

## 安全措施

| 措施 | 说明 |
|---|---|
| DPAPI 加密 | API Key 和密码哈希用 Windows 用户级密钥加密，换一台电脑解不开 |
| 密码哈希 | `werkzeug.security` 的 PBKDF2，不存明文 |
| CSP | `script-src 'self'`，所有脚本外部化，无内联脚本 |
| XSS 防护 | Markdown 渲染走 DOMPurify 白名单 |
| 限流 | 按 IP + 用户名，聊天/登录/状态接口各有限流 |
| 未授权端点清理 | 移除了 `key_status` / `fetch_url` / `check_user` 等可探测接口 |
| 输入上限 | 消息数 ≤ 400 条，总字符 ≤ 400K，超出按对话轮次成对截断 |

---

## 已知问题

- **GLM 的 context cache 命中率始终是 0**。同一个 system prompt 追加历史，DeepSeek 稳定 76%，GLM 一直是 0。待确认是平台不支持前缀缓存，还是请求格式不对。
- **Kimi 的上下文缓存需要观察**。K3 系列官方文档说自动开启前缀缓存，本项目尚未实测命中率。
- **`max_tokens` 是 4000**（`app.py` 第 1323 行）。K3.1 型号会额外带 `reasoning_effort=high`，思考 token 和正文共用这 4000，长回答可能被截断。
- **DPAPI 加密失败会退化成明文并打印醒目警告**。这是有意为之——加密失败时优先保证程序能继续跑，而不是直接崩溃。

---

## 目录结构

```
test1/
├── app.py              主程序（Flask + 路由 + 上游转发）
├── index.html/js       登录页
├── chat.html/js        聊天页
├── chat_config.js      品牌元信息（名称/颜色/图标）
├── chat_markdown.js    Markdown 渲染（marked + DOMPurify）
├── profile.html/js     账户管理
├── search_config.json  搜索关键词配置（已停用，2026-12-19 起关键词路由已移除）
├── vendor/             第三方库（marked / DOMPurify 本地副本）
├── requirements.txt
└── Fast_open.bat       Windows 启动脚本
```

---

## 注意

这是**本地部署**项目，设计目标是「跑在你自己电脑上，只给局域网内的人用」。

如果哪天要放到公网，下面这些必须先改：

- 换掉 Flask 开发服务器（用 waitress / gunicorn）
- 加上 HTTPS
- 登录接口加验证码
- 把 rate limit 换成 Redis 之类的外部存储

直接暴露在公网上会被扫到。
