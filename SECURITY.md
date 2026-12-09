# Security Policy

## 密钥与环境变量声明

1. **零密钥可运行**：本插件默认不需要任何 API Key 即可启动本地查牌面板、读取 Scryfall 资料与管理项目内牌册。
2. **宿主翻译密钥自动继承提示**：
   - 当你在查牌面板点击展开「官方裁定」译文（或调用 `mtg_get_rulings`）时，如果 WorkBuddy 启动 MCP 进程所继承的环境变量中已配置 `MTG_TRANSLATE_API_KEY`、`GEMINI_API_KEY`、`GOOGLE_API_KEY`（或 OpenAI 通道下的 `MTG_TRANSLATE_OPENAI_API_KEY`、`OPENAI_API_KEY`），插件会自动调用对应模型接口翻译英文裁定，**可能消耗你的 API 额度**。
   - 如不希望插件使用宿主机已有的翻译密钥，请在环境中设置 `MTG_TRANSLATE_DISABLED=1`，插件将完全禁用翻译请求并直接显示英文官方裁定。
3. **传输安全**：所有自定义翻译服务地址（`MTG_TRANSLATE_API_BASE`、`GEMINI_API_BASE`、`MTG_TRANSLATE_OPENAI_BASE_URL`）均强制要求 `https://`，仅对严格回环主机名（`127.0.0.1`、`localhost`、`::1`）放行 `http://`，且禁止在 URL 中嵌入用户名或密码。
4. **严禁落盘密钥**：切勿将任何 API Key 写入 `mcp.json`、`.mtg-vault.json`、项目 Markdown 或 Git 仓库。

## 本地服务与路径隔离

- 本地 HTTP/SSE 查牌面板仅监听回环地址 `127.0.0.1`（不对外网暴露），并通过 `projectId` 与会话隔离。
- 牌册引擎默认拒绝初始化在系统根目录、用户主目录本身以及 WorkBuddy 配置目录内；你也可以设置 `MTG_VAULT_PROTECTED_PATHS`（以系统路径分隔符 `:` 或 `;` 分隔）添加额外的本机保护目录。

## 报告安全漏洞

如发现潜在安全漏洞（例如路径穿越、命令注入、凭据泄露或 SSRF 风险），请**不要**直接在公开 Issue 中披露利用细节，请通过 GitHub 仓库的 **Security Advisories（私密漏洞报告）** 通道提交，我们将在收到后尽快响应并修复。
