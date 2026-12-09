# MTG 查牌与项目牌册（WorkBuddy 插件）

首次使用先设定工作区并向用户展示、确认完整项目路径。未建册时可选择「创建本地牌册」或「暂时只查牌」。

在 WorkBuddy 中输入「查牌 Sol Ring」可查看卡图与规则说明。每个牌面优先显示官方中文印刷文字，缺中文的牌面直接显示英文 Oracle。

点击「展开规则」可查看 Scryfall 官方裁定。配置翻译服务后，英文裁定自动译为简体中文，开头标注「原文无中文，AI 翻译」。可切换查看英文原文，翻译失败时可重试。

工作区内的讨论和库存汇报默认给正文中每张牌的牌名加查牌链接。所有链接打开同一个右侧面板，面板聚焦主讨论牌，「本对话提及」列出本轮全部牌。

输入「创建本地牌册」可在当前项目建册。「录入本人套牌」「录入牌友套牌」和「查库存」由 `mtg-project-vault` 技能处理，牌册数据完全保存在当前项目目录内。

本地连接器需要 Node.js 20+，项目牌册引擎需要 Python 3.10+。连接器无需密钥即可启动。完整安装、订阅与可选翻译配置请参见项目仓库文档：<https://github.com/magetechstudio-GH/mtPlugin-mtg-card-viewer-2612/blob/main/docs/INSTALL.md>。

## 许可证与第三方权利声明

- 本插件源代码采用 [MIT License](LICENSE) 开源，分发副本须保留版权与许可声明。
- **Wizards of the Coast Fan Content Policy**：本插件为非官方粉丝内容（unofficial Fan Content），依据 Wizards of the Coast Fan Content Policy 允许创建，未经威世智批准或背书。万智牌（Magic: The Gathering）相关卡牌名称、卡图、法术力符号与规则文本版权归 Wizards of the Coast LLC 所有，不适用 MIT 协议。
- **第三方数据源**：卡牌元数据、卡图与官方裁定来自 [Scryfall API](https://scryfall.com/docs/api)，可选战术组合来自 [Commander Spellbook](https://commanderspellbook.com/)。
