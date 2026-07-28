# Data Analysis Agent Web

Next.js 15 前端基础，包含黑曜观测站双主题、简体中文/英语、统一 API
客户端、共享 UI 原语及登录/注册流程。

## 本地运行

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

默认 API 地址为 `http://127.0.0.1:8000`，可通过
`NEXT_PUBLIC_API_BASE` 覆盖。

## 验证

```powershell
npm test
npm run lint
npm run build
```

界面只使用本地系统字体回退栈，不下载运行时网络字体。
