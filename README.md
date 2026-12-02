# AI 测试用例生成：方案与原型

| 路径 | 内容 |
|---|---|
| [input.md](input.md) | 客户背景与需求（核心问题 3 项 + 其它问题 7 项） |
| [solution/解决方案.md](solution/解决方案.md) | 解决方案：总体架构、准确率度量、需求与信号依赖、垂域模型、平台集成、评测体系、实施路线 |
| [demo/](demo/) | 可运行的平台原型：后端 Python（仅标准库）+ 前端 React / Ant Design，模型接入 Azure AI Foundry |

## 快速开始

```bash
cd demo
cp .env.example .env                                  # 填写 Foundry 端点
cd frontend && npm install && npm run build && cd ..  # 构建前端（Node 20+）
az login                                              # Entra ID 鉴权
python3 server.py                                     # http://127.0.0.1:8765
```

不调用模型的离线演示：`TCG_MODE=mock python3 server.py`。

运行说明、示例文档、目录说明和演示脚本见 [demo/README.md](demo/README.md)。
