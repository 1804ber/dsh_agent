# bench-agent — Harness Bench 接入包装

把本仓库的 DeepSeek Harness（`dsh headless`）包装成 Harness Bench 平台要求的 Headless Agent 命令：

```
dsh-bench --baseurl <模型地址> --key <临时凭据> prompt "<完整提示词>"
```

固定 6 个参数；stdout 只输出一组 `<hb_result>…</hb_result>`（内含 `answer` / `outputs` / `trace`），其余日志全部走 stderr；退出码 0 表示成功。

## 目录

| 路径 | 作用 |
| --- | --- |
| `dsh-bench.mjs` | 包装器主程序：解析参数 → 启动 `dsh headless` → 生成轨迹与产物 → 输出结果 |
| `fetch-url.mjs` | Agent 下载附件用的 Node fetch 助手（`node "$env:HB_FETCH_SCRIPT" <url> <输出文件>`）；走平台代理与临时 CA |
| `plugin/bench-llm.ts` | Cordis 插件：注册 `bench` 模型提供方，把平台网关的**非流式** OpenAI Chat Completions 响应转成 harness 的流式块 |
| `plugin/firecrawl-web.ts` | Cordis 插件：向 harness 的 `ctx.web` 注册 Firecrawl 搜索（`/v2/search`）与抓取（`/v2/scrape`）provider，驱动 `web_search` / `web_fetch` |
| `plugin/tavily-web.ts` | Cordis 插件：向 harness 的 `ctx.web` 注册 Tavily 搜索（`/search`，带答案摘要）与抽取（`/extract`）provider |
| `plugin/cordis.patch.yml` | 叠加到 `headless` profile 的 patch：切到 bench 提供方与本地 web provider（Tavily/Firecrawl）、注入答题 persona、精简无用插件 |
| `.env` | **本地配置文件（已被根 `.gitignore` 忽略）**：填写 `FIRECRAWL_API_KEY`、`TAVILY_API_KEY`；包装器启动时读取并注入 dsh 子进程 |
| `test/mock-gateway.mjs` | 本地模拟网关（不访问真实平台） |
| `test/mock-firecrawl.mjs` | 本地模拟 Firecrawl v2 `/search`、`/scrape`（不访问真实 Firecrawl） |
| `test/mock-tavily.mjs` | 本地模拟 Tavily `/search`、`/extract`（不访问真实 Tavily） |
| `test/selftest.mjs` | 端到端自测：参数契约、提示词原样保留、附件链接剥离、工具调用、产物收集、轨迹校验、凭据脱敏、Firecrawl/Tavily 搜索与抓取注入 |
| `build-exe.mjs` | 用 esbuild + Node SEA 构建单文件 `bin/dsh-bench.exe` |

## 接入方式

包装器不修改仓库源码，仅通过 `--patch` 加载 `plugin/cordis.patch.yml`，并在独立临时 `DSH_HOME` 下启动：

```
node apps/cli/lib/bin.js --profile headless --patch bench-agent/plugin/cordis.patch.yml \
  --json --permission-mode danger-full-access --approval-policy never -
```

- 默认优先使用已编译的 `apps/cli/lib/bin.js`（每个任务比 tsx 源码入口省约 0.9s）；`lib` 不存在或设 `HB_DSH_ENTRY=src` 时回退到 `node --import tsx/esm apps/cli/src/bin.ts`。
- `plugin/cordis.patch.yml` 同时是**精简补丁**：禁用一次性无人值守任务用不到的 57 个 harness 插件（host/RPC、会话标题、storage、skill、subagent/agent-team、goal、plan、jobs、otel、mcp、其它模型 provider 等），profile 启动从约 9s 降到约 4.5s。若后续 harness 版本新增/改名插件，需要对照 `--dump-default-config` 检查 id 是否仍存在。
- 提示词通过 stdin 原样传入（保留空格、引号、换行、附件链接）。
- 子进程继承 `HTTP_PROXY` / `HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS`；检测到代理时自动补 `NODE_USE_ENV_PROXY=1`，让 Node 内置 fetch 走平台代理。
- 向 dsh 注入 `HB_FETCH_SCRIPT=<bench-agent>/fetch-url.mjs`，并把运行 dsh 的 Node 24 目录前置到 `PATH`。persona 要求 Agent 用该助手下载附件，**禁用 Windows 自带 `curl.exe`／`Invoke-WebRequest`**——它们走系统证书库，不信任平台临时 CA，会在启动预检时报「无法验证 HTTPS 连接」。
- 启动前包装器并行探测 `python` / `py` / `python3` 及已装库（Pillow、openpyxl、python-docx 等），把结果写入系统提示末尾的「环境探测」一节（`personaSuffix`），避免 Agent 把多轮模型调用浪费在「python 命令不存在 / pip install 失败」的反复试探上。探测结果缓存在系统临时目录 `dsh-bench-env-hint.json`（6 小时），可用 `HB_ENV_CACHE` 改路径、`HB_ENV_PROBE=0` 关闭。
- 显式设置 `TSX_TSCONFIG_PATH=<仓库>/tsconfig.json`，使 dsh 在题目工作目录下也能解析工作区包（tsx 源码入口需要）。
- 轨迹由 durable Session 日志（zstd jsonl）转换而来，事件流仅作兜底；写入 `<cwd>/.dsh_trace/trace-<时间戳>.jsonl`。会话日志是多帧 zstd，包装器按帧解码，Node 22 下也能完整读出。
- 轨迹与 answer 中剥离临时凭据；轨迹中的 `![附件 N](签名链接)` / `[附件 N](签名链接)` 仅保留 `![附件 N]` / `[附件 N]`。

## Firecrawl 接入

`plugin/firecrawl-web.ts` 直接把 Firecrawl v2 REST API 注册成 harness 的 web provider（不依赖额外 npm 包，走 Node 内置 fetch，因此同样继承平台代理和临时 CA）：

1. 在 `bench-agent/.env` 里填上 `FIRECRAWL_API_KEY=fc-...`（在 https://www.firecrawl.dev/app/api-keys 获取）。
2. 下次运行 `dsh-bench.exe` 时包装器自动读取 `.env` 并注入 dsh 子进程；stderr 会打印一行 `Firecrawl：搜索 + 抓取启用` 便于确认。
3. 效果：
   - `web_search` 工具自动出现（Firecrawl `/v2/search`），结果标题、URL、摘要进入 `web_search` 返回；未配置 key 时该工具保持隐藏，不会浪费轮次去调用失败的工具。
   - `web_fetch` 改用 Firecrawl `/v2/scrape`（`onlyMainContent`，返回干净 Markdown）；Firecrawl 调用失败时自动回退到本地 HTTP 抓取（默认 4s），再回退 Tavily `/extract`（5s），不会整条失败。同一域名在本任务内连续失败 2 次后直接跳过（同域熔断，快速返回错误让模型换来源），成功后重置计数。
   - 系统提示末尾的「环境探测」会同步提示 `web_search` 是否可用，persona 的检索规则也据此调整；探测缓存按 Firecrawl 是否启用来区分，填完 key 后首题会重新探测一次。
4. `.env` 可选变量：`FIRECRAWL_BASE_URL`（默认 `https://api.firecrawl.dev`）、`FIRECRAWL_FETCH=0`（只让 `web_search` 走 Firecrawl，`web_fetch` 仍用本地 HTTP，省额度）、`FIRECRAWL_SEARCH_TIMEOUT_MS` / `FIRECRAWL_SCRAPE_TIMEOUT_MS`。shell 里已设置的非空同名环境变量优先于 `.env`；也可用 `HB_ENV_FILE` 指向别的 .env 文件。
5. 额度：`web_search` 按其官方计费（instant lane 约 2 credits / 10 条结果），`web_fetch` 走 scrape 每页约 1 credit；traces/answer/stderr 中不会出现 Firecrawl key（包装器已把它加入脱敏列表）。

## Tavily 接入

`plugin/tavily-web.ts` 把 Tavily REST API 注册为 id 为 `tavily` 的 web provider（同样只用 Node 内置 fetch，继承平台代理与临时 CA）：

1. 在 `bench-agent/.env` 里填上 `TAVILY_API_KEY=tvly-...`（在 https://app.tavily.com/home 获取）。
2. 路由规则（包装器根据 `.env` 算好 `HB_WEB_SEARCH_PROVIDER` / `HB_WEB_FETCH_PROVIDER` 传给 patch，与 `cordis.patch.yml` 中的注释一致）：
   - **搜索**：配置了 `TAVILY_API_KEY` 时 `web_search` 走 Tavily `/search`（带生成式答案摘要 `answer` + 来源列表）；没配则仍走 Firecrawl；两者都没有时 `web_search` 隐藏。
   - **抓取**：默认仍走 Firecrawl `/v2/scrape`；设 `TAVILY_FETCH=1` 后 `web_fetch` 改走 Tavily `/extract`（`format: markdown`）。所选 provider 调用失败或没 key 时都会回退到本地 HTTP 抓取。
3. 启动日志会给出当前生效组合，例如：
   `Firecrawl：搜索 + 抓取启用；Tavily：搜索启用（web_fetch 由 Firecrawl/本地 HTTP 提供）；检索=tavily，抓取=firecrawl`
   填充 key 后首题环境提示会重探一次（「环境探测」中检索文案切换为 Tavily）。
4. `.env` 可选变量：`TAVILY_BASE_URL`（默认 `https://api.tavily.com`）、`TAVILY_FETCH=1`、`TAVILY_SEARCH_DEPTH`（`basic` 默认 / `advanced` 2 credits / `fast` / `ultra-fast`）、`TAVILY_INCLUDE_ANSWER`（`basic` 默认 / `advanced` / `off`）、`TAVILY_TOPIC`（`general` 默认 / `news` / `finance`）、`TAVILY_EXTRACT_DEPTH`（`basic` 默认 / `advanced`）、`TAVILY_SEARCH_TIMEOUT_MS`、`TAVILY_EXTRACT_TIMEOUT_S`（1–60）。
5. 额度：`/search` basic 1 credit、advanced 2 credits；`/extract` basic 每 5 个 URL 1 credit、advanced 每 5 个 2 credits。Tavily key 同样加入脱敏列表。

## 环境变量（可选）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HB_MODEL` | `deepseek-v4-flash` | 请求体中携带的 model 名 |
| `HB_VISION` | `1` | 设为 `0` 时把图片内容替换为占位文本 |
| `HB_HTTP_TIMEOUT_MS` | `300000` | 单次模型请求超时 |
| `HB_CONTEXT_WINDOW` | `200000` | 上报给 harness 的上下文窗口 |
| `HB_NODE` | 自动探测 | 指定 Node 24 可执行文件（默认找 `~/.dsh/dsh-runtimes/*/dependencies/node/bin/node.exe`） |
| `HB_DSH_ENTRY` | `auto`（优先 built） | `src` 强制 `apps/cli/src/bin.ts`（tsx），`built` 强制 `apps/cli/lib/bin.js` |
| `HB_ENV_PROBE` | `1` | 设为 `0` 关闭 Python/库环境探测（不注入「环境探测」提示） |
| `HB_ENV_CACHE` | 系统临时目录下 `dsh-bench-env-hint.json` | 环境探测提示的缓存文件路径 |
| `HB_ENV_FILE` | `bench-agent/.env` | 指定 Firecrawl / Tavily 等本地变量的 .env 文件路径 |
| `HB_AGENT_DIR` / `HB_REPO_ROOT` | 由脚本位置推导 | 单文件 exe 被移动位置时指回 `bench-agent` 与仓库根 |
| `HB_WRAPPER` | — | 仅自测用：换用 `bin/dsh-bench.exe` 跑同一套用例 |

## 构建

```powershell
# 仓库依赖（仅 CLI 闭包，见下方说明）
pnpm install --frozen-lockfile --offline --ignore-scripts `
  --filter @deepseek-ai/dsh... --filter @deepseek-ai/dsh-root `
  --filter '!@deepseek-ai/dsh-client-ui-sidebar-documentpreview'

node bench-agent/build-exe.mjs      # 产出 bench-agent/bin/dsh-bench.exe（约 90 MiB）
```

## 自测

```powershell
node bench-agent/test/selftest.mjs                                        # 直接跑源码包装器
$env:HB_WRAPPER = "$PWD\bench-agent\bin\dsh-bench.exe"; node bench-agent/test/selftest.mjs   # 跑 exe
```

## 平台侧命令（暂未执行）

```powershell
harness-bench login https://bench.ainami.tech:3072
harness-bench run --data-id <bench@version> -- C:\Users\chen\deepseek-harness\bench-agent\bin\dsh-bench.exe
```

## 依赖安装说明

仓库已通过离线过滤安装补齐全量依赖（含 `xlsx@0.20.3`，tarball 留在 `C:\Users\chen\dl_xlsx_tmp`），现在可直接 `pnpm install --frozen-lockfile`。仓库受版本控制的文件未做任何修改，仅新增 `bench-agent/` 目录（`node_modules/` 被 git 忽略）。
