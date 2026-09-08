# Worker 资源与 Windows 安全门禁

沿 M5 Task 1 完成已授权执行安全范围：当前 Node 超时/取消只结束直接子进程，Python CLI 尚无系统内存限制。保持只执行已注册 Worker 操作、未知原生执行工具拒绝，不把资源限制宣传为不受信任代码沙箱。

1. WorkerLimits 增加可选 maxMemoryBytes（64 MiB–8 GiB，默认 2 GiB），同步 TS/Python/schema；CLI 在加载分析依赖前实施资源限制，限制不可用时返回失败。Windows 使用不可继承句柄的 Job Object，限制总提交内存并在主进程退出后回收继承子进程；Linux 用 RLIMIT_AS 限制各进程虚拟地址空间，明确两者语义差异。
2. Node 在 timeout/cancel/stdout 超限时回收自有进程树，等待退出或明确报告终止失败；POSIX 使用自有进程组，Windows 使用 taskkill /T /F。补监听建立期间取消竞态；固定数值库线程数，减少不可控内存并发。
   实际探测发现 Windows Store/venv 启动器会经激活代理创建不继承本作业的进程，因此完整 Worker guard 在创建前拒绝任意子进程，仅允许可选 Playwright 安装包内的 Node 驱动。单独检验 Job 原语时使用当前运行映像的原生可执行路径，另验证未注册启动器被拒绝；不把更换测试入口当作已支持 Store 子进程。
3. 补实际内存分配、后代进程、失败无 artifact、路径/审批重放与原生代码拒绝的最小充分验证；正式 security-gates.ps1 汇总现有与新测试，不重复实现业务检查。
4. 独立阶段验收记录 `doc/验收/验收-M5资源与Windows门禁-2026-09-08.md`。本阶段不代表 Linux CI、打包或 M4 归档盲评通过。

依据：Microsoft [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)、[extended limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information)，Python [resource](https://docs.python.org/3/library/resource.html)，于 2026-09-08 核对。
