# Watermark

为照片选择一种留白。纯前端、本地处理的照片水印工作室。

导入本地照片，套用 **POETRY OF NATURE** 或 **I AM SLOGAN** 排版，编辑文字与参数后导出高清成片。图片选择、解码、主色提取与合成全部在浏览器内完成，**照片不上传服务器**，导出文件也不复制原图的 EXIF / GPS 元数据。

[![Deploy to GitHub Pages](https://github.com/AaronyfDesign/watermark-web/actions/workflows/pages.yml/badge.svg)](https://github.com/AaronyfDesign/watermark-web/actions/workflows/pages.yml)

<p align="center">
  <img src="src/styles/poetry-of-nature/cover.webp" alt="POETRY OF NATURE 风格封面" width="36%" />
  &nbsp;&nbsp;
  <img src="src/styles/i-am-slogan/cover.webp" alt="I AM SLOGAN 风格封面" width="58%" />
</p>
<p align="center"><sub>POETRY OF NATURE · 自然成诗　|　I AM SLOGAN · 我的宣言</sub></p>

## 功能特性

- **两种水印风格**：`POETRY OF NATURE` 为暖白留白画框，标题 + 拍摄信息 + 主色块版式；`I AM SLOGAN` 为照片内双块宣言排版，支持位置、大小与深色底衬。
- **本地处理，隐私优先**：照片不上传；EXIF 仅白名单解析（方向、时间、器材、焦距、光圈、快门、ISO），不读取 GPS、XMP、ICC 或厂商注释。
- **EXIF 自动填充**：Poetry 从照片读取六项拍摄信息并带入预览和导出，缺失时留空可手动编辑，不伪造数据；I AM 只读取方向信息。
- **主色提取**：Poetry 自动采样照片生成 4 / 5 色主色块，默认在 Web Worker 中计算，失败时降级主线程或中性灰并明确提示。
- **高清导出**：支持 100% / 75% / 50% / 25%，JPEG（质量 10–100）或 PNG；100% 会重新解码原始文件，按方向校正后的原始像素渲染。
- **零后端**：构建产物为静态文件，可直接部署到 GitHub Pages 等静态托管。

## 使用流程

```mermaid
flowchart LR
  A[选择风格] --> B[导入本地照片]
  B --> C[编辑文字 / 参数 / 主色]
  C --> D[实时预览]
  D --> E[按比例导出并下载]
```

## 快速开始

环境要求（以 `package.json` 为准）：

- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`
- pnpm `12.11.2`

```bash
pnpm install --frozen-lockfile
pnpm dev
```

打开终端提示的地址（默认 <http://127.0.0.1:5173>）。

构建与本地预览生产产物：

```bash
pnpm build
pnpm preview
```

预览地址为 <http://127.0.0.1:4173/watermark-web/>（生产 `base` 固定为 `/watermark-web/`，开发服务仍使用根路径）。

> `pnpm-workspace.yaml` 与 `patches/colorthief@3.5.0.patch` 是构建必需项，请勿删除。

## 项目结构

```text
watermark-web/
├── src/
│   ├── pages/            # 风格选择页、编辑器页、404 页
│   ├── components/       # AppShell、照片预览、导出面板、风格卡片与封面
│   ├── styles/           # 风格注册表与两套风格（定义 / 布局 / 渲染 / 字体 / 封面）
│   ├── lib/
│   │   ├── image/        # 导入、解码、EXIF 白名单、预览、导出
│   │   └── palette/      # 主色采样、colorthief 提取与 Worker 调度
│   ├── workers/          # 主色提取 Web Worker
│   ├── state/            # useReducer 编辑器状态
│   ├── App.tsx           # 路由与风格注册
│   └── app.css
├── tests/                # 单元 / 集成 / 浏览器验收
├── docs/                 # 开发方案、验收策略、风格需求
├── patches/              # colorthief 依赖补丁（必需）
├── .github/workflows/    # GitHub Pages 部署
└── vite.config.ts
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动开发服务器 |
| `pnpm build` | 类型检查并构建到 `dist/` |
| `pnpm preview` | 预览生产构建（`/watermark-web/`） |
| `pnpm lint` | ESLint 检查 |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm test` | Vitest 单元 / 集成测试 |
| `pnpm test:browser` | 真实浏览器验收（需 CatDesk 集成浏览器） |

## 测试

```bash
pnpm lint
pnpm typecheck
pnpm test --run
pnpm build
```

- 单元与集成测试覆盖布局、方向校正、EXIF 白名单、主色确定性、导出产物、路由与页面结构等，使用固定种子生成合成素材，不依赖任何真实照片。
- 浏览器验收（`pnpm test:browser`）连接已有的 CatDesk 集成浏览器，验证真实上传、编辑与下载文件；该验收不在 CI 中自动运行。

## 部署

推送到 `main` 会触发 [`.github/workflows/pages.yml`](.github/workflows/pages.yml)：安装依赖 → lint → typecheck → 测试 → 构建，并通过 GitHub Pages 官方 Action 发布 `dist/`。仓库需在 **Settings → Pages → Build and deployment** 中选择 **GitHub Actions**。

预期站点地址：

- 首页：`https://<owner>.github.io/watermark-web/`
- 编辑器：`https://<owner>.github.io/watermark-web/editor/poetry-of-nature`

> GitHub Pages 不支持服务端 rewrite：直接访问编辑器等深层路径时，初始 HTTP 状态可能为 404，由构建生成的 `404.html` 加载应用后按原 URL 恢复路由。需要深层路径始终返回 200 时，请选择支持 rewrite 的托管方案。

## 隐私说明

- 图片选择、解码、EXIF 解析、主色提取与导出均在浏览器内完成，不产生照片上传请求。
- EXIF 仅解析白名单字段，不读取、不展示、不导出 GPS；导出时重新绘制画布，不复制原始 EXIF / XMP 等元数据。
- 拍摄时间、器材与参数会作为可见文字写入导出图，本工具不会抹除照片画面本身的敏感内容，也不修改本地原文件。
- 页面与静态资源仍需从托管站点加载，托管服务可能记录常规 HTTP 访问日志。

## 已知限制

- 输入格式仅支持 JPEG / PNG / WebP；不支持 RAW、HEIC、SVG、GIF 或视频。
- “100% 原尺寸”指方向校正后的照片像素；最终画布包含留白边框（如 6000×4000 原片导出为 6360×6292）。画布上限为单边 32767 px、总计 6400 万像素。
- 已在 CatDesk 集成 Chromium 实测；Safari、Firefox 与移动真机尚未验证。
- 390 px 窄屏仅验证结构，移动端系统文件选择器与相册保存流程仍待真机验证。

## 扩展风格

在 [`src/styles/registry.ts`](src/styles/registry.ts) 注册新的 `WatermarkStyleDefinition`，风格选择页与编辑器路由会自动生成；布局、渲染、字段与字体接口见 [`src/styles/types.ts`](src/styles/types.ts)。

## 文档与素材

- 设计文档：[开发方案](docs/01-development-plan.md)、[验收策略](docs/03-acceptance-strategy.md)、[I AM SLOGAN 需求](docs/04-i-am-slogan-requirements.md)
- 首页封面为授权静态照片，署名与授权范围见各风格的 `ASSET-LICENSE.md`；署名只存在于封面，不进入动态导出。
- 仓库不包含任何真实照片；测试素材由固定种子代码生成，请勿用个人照片替换公开测试素材。
