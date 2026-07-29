# Data Analysis Agent

面向本地和内部内测的数据分析 Agent：提供网页工作台，以及项目内的对话、文件、执行、问卷分析与交付物接口。

## 快速开始

### 环境要求

- Python 3.11+
- Node.js 与 npm

后端会稳定读取仓库根 `.env`，不受启动时工作目录影响。请从根目录模板创建唯一的本地真账本（禁止提交真实配置）：

```powershell
Copy-Item .env.example .env
```

按需修改根 `.env` 中的配置；本地开发脚本与 Compose 共用这一份真账本。`ADMIN_EMAILS` 是逗号分隔的管理员邮箱白名单；留空则不授予管理员身份。

安装开发依赖后启动：

```powershell
.\.venv\Scripts\python.exe -m pip install -e "server[dev]"
npm --prefix apps/web install
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev.ps1
```

在 macOS/Linux 上：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -e './server[dev]'
npm --prefix apps/web install
./scripts/dev.sh
```

脚本会分别在 `server/` 和 `apps/web/` 启动后端与前端；可从任意调用目录运行。它只会清理自己启动的进程树，不会按端口终止已有服务。

开发脚本只从根 `.env` 读取精确的 `NEXT_PUBLIC_API_BASE` 键并传给前端进程，不会执行 `.env` 内容。修改这个公开变量后，需要重启前端开发脚本才能生效。

- 前端：<http://127.0.0.1:3000>
- 后端健康检查：<http://127.0.0.1:8000/api/health>

### Docker Compose

从仓库根目录运行；显式指定根 `.env`，并在启动时重建镜像：

```bash
docker compose --env-file .env -f infra/docker-compose.yml up --build
```

`NEXT_PUBLIC_API_BASE` 在 Next.js Web 镜像的构建期写入浏览器 bundle。修改该公开变量后，必须再次运行上述带 `--build` 的命令重建 Web 镜像；仅重启容器不会更新浏览器中的值。

## 验证

```powershell
Push-Location server
..\.venv\Scripts\python.exe -m pytest -q
Pop-Location
npm --prefix apps/web test
npm --prefix apps/web run lint
npm --prefix apps/web run build
```

## 目录结构

```text
apps/web/     Next.js 网页工作台
server/       FastAPI 接口、数据模型、分析与执行服务
sandbox/      本机 Python 子进程执行器
infra/        Docker Compose 与镜像构建文件
scripts/      本地开发启动脚本
doc/          设计、计划、验收与归档记录
```

## 已验证的能力范围

- 账号注册、登录、项目级数据隔离、配额与审计接口。
- 文件上传、Python 执行、问卷分析与版本化交付物接口，以及对应网页工作台。
- 本地 FastAPI 与 Next.js 双服务启动，并提供 `/api/health` 健康检查。

## 已知限制

- 当前执行器是本机 Python 子进程隔离，不是执行级 Docker 沙箱。虽然 Compose 可容器化整套服务，但不等同于不受信任代码的 Docker 沙箱；在达到该门槛前，不能向外部不受信任用户开放执行能力。
- Docker 执行沙箱与桌面端打包属于后续里程碑。
- 会话内自动触发分析链路属于 M2，当前版本不承诺该自动化行为。
- 正式订阅与计费尚未上线。

## 技术栈

- 后端：Python、FastAPI、SQLAlchemy、Pydantic、Uvicorn
- 前端：Next.js、React、TypeScript、Tailwind CSS、ECharts
- 分析与交付：pandas、SciPy、statsmodels、Matplotlib、openpyxl、python-docx
- 运行与部署：SQLite（默认）、Docker Compose
