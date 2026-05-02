# ChatGPT2MD

用于将当前 ChatGPT 对话导出为 Markdown 的 Tampermonkey 脚本。

## 功能

- 导出当前会话为 `.md`
- 支持手动导出和自动保存
- 保留对话正文
- 保留代码块
- 保留正文中的普通链接
- 自动整理导出内容结构，便于在 Markdown 编辑器中阅读

## 导出结构

- 文档标题：`#`
- 对话角色：`## User` / `## Assistant`
- 消息正文中的标题会自动调整层级
- 代码块内容保持原样

## 安装

1. 安装 Tampermonkey
2. 新建脚本
3. 粘贴本仓库中的脚本代码
4. 保存并刷新 ChatGPT 页面

## 使用

- 点击右下角 `导出 MD`
- 快捷键：`Ctrl/Cmd + Alt + S`
- 自动保存开关：`Ctrl/Cmd + Alt + A`

## 说明

脚本基于 ChatGPT 当前网页会话数据导出。若页面或接口结构发生变化，脚本可能需要调整。

## 文件结构

```text
.
├── README.md
└── chatgpt2md.js