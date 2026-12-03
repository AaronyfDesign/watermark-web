# Watermark

纯前端、本地处理的照片水印工具。先选择 **POETRY OF NATURE** 或 **I AM SLOGAN**，再导入本地 JPEG / PNG / WebP、编辑文字并下载。Poetry 提供留白版式和 4 / 5 个主色，I AM 提供原片内的双块宣言；不上传照片，不复制原始 EXIF / GPS 到导出文件。

## 编辑与隐私边界

- **标题可编辑**，默认 `POETRY OF NATURE`，在预览和导出中统一呈现为全大写。
- **Poetry 六项 EXIF 自动填充后允许编辑**：拍摄时间、器材名称、焦距、光圈、快门、ISO。缺失或读取失败时从空值开始，可手动填写或清空，不伪造默认拍摄信息。编辑值同步进入预览和导出，不改写源 EXIF；成功换图后重新读取新照片的 EXIF，并重置标题，失败换图保留当前内容。方向标签仅用于图像处理，不是可编辑文字字段。
- 主色块可选 4 / 5 色；导出支持 JPEG / PNG、100 / 75 / 50 / 25% 和 JPEG 质量调整。
- 图片选择、解码、EXIF 白名单解析、主色提取及导出均在浏览器内进行。不解析、不展示、不导出 GPS，不复制原始 EXIF / XMP 等元数据。拍摄时间和器材参数会作为**可见像素文字**写入导出图；本工具不会抹除照片画面本身的敏感内容，也不修改本地原文件。
- 首页及编辑器使用授权静态照片封面：Poetry 保留 `©️丁满`，I AM 保留原图的 `I AM THE ONLY WITNESS` 并添加右下角 `©️Aaronyf`。署名只存在于封面，不进入动态导出。I AM 封面为 2300×1534、192,230 bytes 的 WebP，仅含图像块，无 EXIF/GPS/XMP/ICC 等元数据。授权范围见各风格的 `ASSET-LICENSE.md`。
- **共享 `StyleCover` square box**：首页横竖封面容器等宽等高，`aspect-ratio: 1 / 1`；图片保持真实 width/height/alt，自动宽高、双轴最大 100%，长边完整 contain，不裁切。桌面双列、390px 单列；编辑器复用同一组件。
- 自动化大图、方向、颜色和隐私回归样本由固定种子合成；其中 GPS、器材和隐私标记是测试数据，不代表用户的照片或位置。合成样本通过不等于任意真实照片均已验证。
- 页面及静态资源仍需从托管站点加载，托管服务可能记录常规 HTTP 访问日志；“照片本地处理”不等于离线使用、网络匿名或整个设备没有数据留存。浏览器下载、测试报告及导出图由使用者自行保管。

公开仓库只保留源码、文档、必要依赖补丁、上述两张授权且无元数据的优化 WebP 封面及合成素材生成代码：`tests/fixtures/synthetic-images.ts` 生成小尺寸真实 EXIF 容器，`tests/browser/fixtures.mjs` 生成完整浏览器矩阵。`.gitignore` 排除 `coordination/`、`handover/`、`docs/references/`、`tests/fixtures/photos/`、下载证据和摄影二进制；不要强制加入这些文件。单元/集成测试不依赖历史证据、参考图或任何本机照片。六字段为空时，Canvas 的日期行保留 `YYYY.MM.DD HH:mm:ss` 模板提示，不代表真实拍摄日期。

## I AM 编辑契约

- 新编辑会话初始化时，从 `SLOGAN`、`DEFAULT`、`whatever it takes` 中等概率随机选择一次。`createIAmInitialContent(random)` 支持注入随机源测试三分支与边界；静态封面不随之变化。
- 上传、换图、位置/尺寸/底衬调整及重绘不重掷。用户修改后的宣言（包括空值）在当前会话换图时保持；重新进入该风格创建新的会话。Canvas 英文统一大写，空宣言只画左侧 `I AM`。
- 深色底衬开关默认关闭；`底衬不透明度` 为 0–100%、步长 1%、默认 50%。关闭时滑杆禁用且实际填充完全透明，保留上次数值供重新开启。开启后只填充右块边框内部的黑底：0% 透明、50% 半透明、100% 纯黑。
- 双块相接、同高、整体水平居中；上/中/下位置、水印 50–150%、长文本整体缩放和 Unicode 输入保留。I AM 不读取展示 EXIF、不启动主色 Worker，不引入 AI、模型、API Key 或额外说明小字。
- I AM 100% 导出保持方向校正后的原照片尺寸，不增加外框；PNG 保留照片透明通道，JPEG 按既有导出规则合成。预览与导出使用同一 renderer。

## 安装与启动

- Node.js：`^22.22.2 || ^24.15.0 || >=26.0.0`（以 `package.json` 的 `engines` 为准）。
- pnpm：12.11.2（以 `package.json` 的 `packageManager` 为准）。

```bash
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1
```

打开终端显示的地址（默认 `http://127.0.0.1:5173`）。依赖版本由 `pnpm-lock.yaml` 固定；必须保留 `pnpm-workspace.yaml` 及 `patches/colorthief@3.5.0.patch`，补丁修复量化器颜色边界计算，不应直接删除。测试用 `sharp` 使用平台预编译包，安装脚本显式禁用；运行时应用不依赖它。

## 测试与构建

```bash
pnpm lint
pnpm typecheck
pnpm test --run
pnpm build
pnpm preview --host 127.0.0.1
```

生产文件在 `dist/`，预览首页为 `http://127.0.0.1:4173/watermark-web/`，编辑器为 `http://127.0.0.1:4173/watermark-web/editor/poetry-of-nature`。开发仍使用根路径 `/`。单元/集成测试包含布局、方向坐标、EXIF 白名单与自动填充/可编辑规则、I AM 随机初始化与透明度、双封面资产与 square box、主色确定性、任务取消、预览提交、导出与生命周期，以及 Pages base、路由和构建产物；它们不能代替浏览器真实下载验证。

仅验证 Pages 改动可运行 `pnpm test --run tests/unit/pages.test.ts tests/unit/pages-router.test.tsx`。产物测试在内存中构建，不写入 `dist/`，不启动服务器或浏览器。

### 可复跑真实浏览器验收

此验收只连接**已有的 CatDesk 集成浏览器**，不依赖 Playwright，不会启动 Chrome、Safari、Firefox 等外部进程，也不使用系统截屏、窗口置前或修改浏览器安全设置。CI 只运行单元/集成测试和构建，不自动执行此浏览器验收。

前提：`catdesk` CLI 可用，已有集成浏览器会话，目标服务器已经启动，浏览器下载允许保存到默认下载目录。运行期间不要让其他任务操作同一集成标签页。若需保留旧 preview 并启动新端口，Vite 提供 `pnpm preview --host 127.0.0.1 --port 4174 --strictPort --bypass-lock`；对应 `ACCEPTANCE_URL` 使用 `http://127.0.0.1:4174/watermark-web`。该参数仅允许本项目多个 preview 实例，不修改浏览器设置。

```bash
pnpm test:browser
ACCEPTANCE_URL=http://127.0.0.1:4173/watermark-web ACCEPTANCE_RUN=production pnpm test:browser
```

可通过 `ACCEPTANCE_DOWNLOADS=/absolute/download-directory` 指定实际下载目录。验收不更改浏览器下载设置；只回读并移走本次动作新产生的文件，不触碰用户已有下载。测试观察真实下载目录，要求文件字节数与页面回执一致，再用独立 `sharp` 解码核验，**不以页面 Blob 代替下载文件**。

- `tests/browser/fixtures.mjs`：固定种子生成 18 项矩阵，包括真实编码的 6000×4000、15–25 MB JPEG、竖图、透明方图、Orientation 1/3/6/8、方图旋转、纯色、浅色、暗部、WebP 与损坏文件。
- `tests/browser/acceptance.test.mjs`：首页全流程、标题与六项 EXIF 编辑/源值核对、比例质量、真实下载回读、18 样本、能力/故障注入、同轮 10 次换图导出、30 次大图标题编辑及窄屏流程；另含 I AM 全矩阵、随机三分支、换图保留、PNG 底衬 0/50/100% 及关闭 alpha 核验、桌面/390px 两种封面等尺寸截图。每项、样本、连续轮次和下载前检查会话身份。
- `tests/browser/probe.mjs`：仅验收时注入，记录事件到预览提交、Worker、URL、位图、画布、JS heap 和阶段 spans。以弱引用追踪图像资源；性能记录完整分片落盘后才释放测试自身缓冲，不强制 GC、不更改堆读数。
- 可指定 `ACCEPTANCE_PHASE=P10 ACCEPTANCE_RUN=production-p10`，报告与截图写入 `coordination/p10-evidence/production-p10/`；每次启动先将整个已有证据目录归档为 `<run>-before-<timestamp>`，不仅备份 JSON。小型预览和下载样本保存在对应目录。大型样本只在系统临时目录生成，源图和临时导出在该轮结束时自动清理；报告 `artifacts` 字段仅记录曾使用的目录。不要把大型临时文件加入仓库。
- 断连时保存首个真实错误、最后页面状态、HTTP/进程只读诊断；停止所有后续浏览器动作，不自动重启或接续后冒充整轮通过。连接错误本身不能区分产品、宿主崩溃或外部会话干扰。
- 保留失败断言和非零退出码；修复后应完整重跑，不能删断言或减少样本以获取通过。

## GitHub Pages 部署

生产 Vite `base` 固定为 `/watermark-web/`，`BrowserRouter` 的 `basename` 读取 `import.meta.env.BASE_URL`；开发服务仍使用 `/`。预期的 GitHub 项目站点 URL 为：

- 首页：`https://<owner>.github.io/watermark-web/`
- 编辑器：`https://<owner>.github.io/watermark-web/editor/poetry-of-nature`

`<owner>` 替换为 GitHub 用户或组织名。这是部署后的地址形式，**不是已上线声明**。仓库更名、用户根站点或不同子路径部署需要重新配置 `base` 并构建验收。

`.github/workflows/pages.yml` 在推送到 `main` 时运行，也允许手动触发；部署任务仅在 `main` 执行。工作流使用 Node 24 和 `packageManager` 指定的 pnpm，依次执行 `pnpm install --frozen-lockfile`、lint、typecheck、`test --run`、build，通过官方 `actions/configure-pages`、`actions/upload-pages-artifact` 和 `actions/deploy-pages` 上传并部署 `dist/`。仓库需在 **Settings → Pages → Build and deployment** 中选择 **GitHub Actions**，并允许部署任务使用 `pages: write` 与 `id-token: write` 权限；还需满足仓库的环境保护规则。请保留锁文件、补丁、测试夹具及合成样本生成器，不要用个人照片替换公开测试素材。

### SPA 深层路径与 HTTP 404 限制

Vite 构建插件自动输出与最终 `index.html` **字节一致**的 `404.html`，同时输出空 `.nojekyll`，无需复制脚本或外部构建步骤。GitHub Pages 直接访问或刷新编辑器等深层路径时，会返回该自定义 404 页面；应用加载后按原 URL 恢复路由，不依赖重定向、HashRouter 或 query 参数转存。

**这不是服务端 200 rewrite：深层路径的初始 HTTP 状态仍可能为 404。**应用可交互不代表网络状态是 200，爬虫、链接预览和只接受 2xx 的监控仍可能判为失败。`pnpm preview` 的 SPA 回退也不能证明 GitHub Pages 的实际 HTTP 行为。需要深层路径始终返回 200 时，应选择支持服务端 rewrite 的托管方案。

`dist/` 必须完整发布在 `/watermark-web/` 下，使用正常 HTTP(S) 服务，不要双击 `file://` 打开。字体、脚本和 Worker 均在构建产物中，服务器需要正确提供 JS / WOFF2 MIME。自托管时应将非静态资源路径回退到 `/watermark-web/index.html`，不存在的 `/watermark-web/assets/` 文件应返回 404 而不是 HTML。CSP 应允许本站 module Worker、字体和本地 Blob 图片；Worker 被 CSP 禁止时会使用主线程兼容路径。`pnpm preview` 仅用于验收，不是生产服务器。

## 原尺寸与导出

“100% 原尺寸”指**浏览器方向校正后的照片区域像素宽高**，不是最终画布大小，也不是 EXIF 中可能过时的 PixelX/YDimension 标签。预览照片最长边最多 2048；100% 导出重新解码原始 `File`，不放大预览。

设比例缩放并四舍五入后的照片为 `W × H`（每边至少 1 px）：

- 左右边框各 `round(0.030 × W)`。
- 上部留白 `round(0.185 × W)`，下部留白 `round(0.197 × W)`。
- 最终画布为 `(W + 2 × 边框) × (H + 上部留白 + 下部留白)`。
- 6000×4000 原片 100% 导出的照片仍为 6000×4000，最终为 **6360×6292**。

支持 100 / 75 / 50 / 25%。JPEG 质量 10–100 只影响编码质量与字节数，不改变尺寸；PNG 不使用质量参数，控件会禁用。透明照片合成到暖白 `#FCFCFA` 背景。标题可编辑并绘制为全大写，六项拍摄信息按 EXIF 自动填充并允许编辑；预览和导出使用同一布局及渲染器。

本工具显式防护上限为最终画布单边 32767 px、总计 6400 万像素；这不是所有浏览器均能承受的容量保证。内存不足、画布不可用或编码失败时显示错误并保留编辑状态，**不会静默降低尺寸或改换格式**。

## 浏览器能力与回退

| 能力缺失或失败 | 行为 |
| --- | --- |
| `createImageBitmap` 不存在，缩放选项抛错或被忽略 | 预览使用已方向校正的 HTML 图片及小 Canvas 缩放；导出独立从原始文件解码，位图解码不可用时才回退 HTML 图片 |
| `OffscreenCanvas` 不存在或 2D 不可用 | 预览、取样、导出回退 HTML Canvas，导出尺寸不变 |
| Worker 不存在、CSP 拒绝或启动失败 | 小样本在主线程执行相同主色算法；页面标示“主线程” |
| 主色算法整体失败 | 明确提示中性灰回退，不冒充真实照片主色 |
| 字体无法加载 | 停止绘制并提示，不悄悄使用替代字体导出 |

主色仅采样照片，最多约 3 万像素，最长边不超过 320，保留浅色与黑色。标题编辑不重新解码或提取主色。Worker 仅用于主色；**导出并没有在 Worker 内执行**。大图解码和编码可能有内存峰值或短时主线程任务，浏览器原生编码调用不能立即中断，但迟到结果不会继续下载。

## 实测范围与限制

**下列数据为历史 P05 独立验收基线，不是本轮通过或已部署声明。**P10 的本地完整验收结果见 `coordination/p10-result.md`，仍须主控独立验收后再合并部署。P05 验证了 18 样本、44 次真实下载、比例质量、连续 10 次换图与原尺寸导出、卸载归零、五种能力回退、错误恢复、取消竞态和 390px 窄屏流程；这些是 P05 基线，不替代本轮子路径、可编辑 EXIF 与 I AM 行为验收。

P05 独立验收的性能样本：

- 首预览约 218.5–340.9ms；30 次大图文字更新约 1.4–8.5ms，未新增解码、Worker 或主色任务。
- 主色 Worker 计算约 13.8–41ms；100% 导出约 1.64–7.48 秒，照片始终 6000×4000、画布 6360×6292，未降低尺寸。
- 连续 10 轮 JS heap 约 6.30–6.48MB，斜率约 13.2KB/轮；卸载后受追踪的 Object URL、Worker、位图和临时 Canvas 均归零。有限轮次通过不能证明长期无泄漏。
- 记录到 20 个 51–318ms 长任务，主要处于原尺寸导出阶段；不能声称主线程长任务已消除。

计时从页面 `change/drop` 或 `input` 事件开始，到预览 Canvas 提交后 `data-render-sequence` 更新为止，不含系统文件选择器耗时，也不是屏幕合成完成时间。仅首预览 ≤2 秒与文字更新 ≤100 ms 有数值预算；主色、原尺寸导出和长任务需结合原始记录判断，没有导出耗时硬上限。探针区分同步调用段与 Promise 墙钟时间，不能将异步等待全部算作主线程阻塞。以上数据是历史实测样本，不是跨设备性能保证或本轮测试结果。

- 已有浏览器实测范围为 CatDesk 集成 Chromium，不等同于所有安装版 Chrome 的认证。
- **Safari、Firefox、移动真机未实测。**能力注入回退与窄屏模拟不能替代这些平台实测。
- 390 px 视口只能验证窄屏结构；移动系统文件选择器、分享/保存到相册、真实触摸和内存上限仍待真机验证。
- 资源统计包含活跃 Object URL / ImageBitmap / Canvas / Worker 和浏览器暴露的 JS heap；不等同于 GPU、原生解码器或整个进程内存的严格无泄漏证明。
- 格式支持仅 JPEG / PNG / WebP；不支持 RAW、HEIC、SVG、GIF 或视频。动画格式和广色域/HDR 保真不在交付承诺内；主色采样采用 sRGB。
- 不承诺旧浏览器的 EXIF 原生解码一致性；方向兼容性仅对实测内核和明确列出的方向样本给出结论。
