# watermark-web 开发方案与技术路线

> P06 更新：六项拍摄信息统一由 EXIF 管理且只读；P01–P05 已验收的图像处理、布局与导出能力保持不变。两张原始参考图为私有输入，不随公开仓库发布。

## 1. 需求落地结果

本项目实现一个可部署为静态网站的在线照片水印工具。用户首先看到风格选择页，选择 `POETRY OF NATURE` 风格后进入编辑页，再选择本地照片、调整文字和导出参数，最后下载带白色版式与照片主色块的图片。

首个风格完整覆盖两张参考图的共同结构，并按用户要求做两处明确修改。

- 顶部标题固定默认为 `POETRY OF NATURE`，全部大写。
- 不读取、不展示、不导出经纬度或其他 GPS 信息。
- 其余结构保持参考图的视觉语言，包括白色背景、纤细无衬线字体、拍摄时间、完整照片、左下等宽主色块、右下器材名称和拍摄参数。

首个版本所需功能不做简化。后续风格通过注册机制加入，不在首个风格的页面或渲染器中硬编码“只有一个风格”的假设。

## 2. 总体架构

采用纯前端单页应用。图片选择、EXIF 读取、预览生成、主色提取、水印合成和导出均在浏览器内完成，图片不上传服务器。

这种架构直接满足在线使用、原图导出和隐私保护，也避免服务端大图上传带宽、临时存储、任务队列和鉴权体系带来的额外开销。部署产物为静态文件，可放在任意静态托管服务。

### 技术选型

| 层级 | 选择 | 理由 |
|---|---|---|
| 语言 | TypeScript | 图片状态、EXIF、风格契约和导出参数需要明确类型 |
| 工程 | Vite + React + pnpm | 启动快、静态部署简单、适合两页式编辑器 |
| 页面导航 | React Router | 风格选择页与编辑页有独立路由，便于后续增加风格 |
| 状态 | React `useReducer` + Context | 当前规模无需引入大型全局状态库 |
| 图像合成 | Canvas 2D | 预览与导出共用渲染逻辑，避免 DOM 截图造成字体和尺寸偏差 |
| 图片解码 | `createImageBitmap` | 支持按目标尺寸解码、EXIF 方向处理和 `ImageBitmap` 资源释放 |
| 离屏计算 | Web Worker + OffscreenCanvas，带主线程回退 | 主色聚类与可用时的导出编码不阻塞编辑交互 |
| EXIF | `exifr`，按字段白名单解析 | 只获取拍摄时间和器材参数，不解析 GPS |
| 主色提取 | Color Thief 的 OKLCH 量化能力，封装在独立适配器中 | 有感知色彩空间、采样和透明像素过滤能力，适合少量代表色 |
| 测试 | Vitest + Testing Library + 当前环境浏览器能力 | 覆盖纯函数、组件行为、真实上传编辑导出流程 |
| 字体 | 随站点打包的 Inter Light/Regular，系统字体回退 | 避免 Canvas 在字体未加载或跨平台替换时产生明显版式漂移 |

依赖安装后必须核对实际版本的 API 并锁定版本，不根据过期示例猜测接口。

## 3. 页面与交互

### 风格选择页

首页只承担风格发现和进入编辑器的任务。

- 页面展示风格卡片，不默认跳过上一步。
- 首张卡片使用首个风格的示例效果图，名称使用 `POETRY OF NATURE`。
- 点击卡片或“使用此风格”按钮进入 `/editor/poetry-of-nature`。
- 卡片数据由风格注册表生成，新增风格只需注册定义和示例资源，不改首页布局。
- 未选择照片时不进入伪编辑状态。

### 图片编辑页

桌面端采用左侧预览、右侧设置的布局，窄屏改为预览在上、设置在下的单列布局。

编辑内容包含：

- 标题，默认 `POETRY OF NATURE`。
- 拍摄时间文字，只从 EXIF 白名单结果填充。
- 器材名称，只组合 EXIF 相机 Make 与 Model，去除重复品牌词。
- 焦距、光圈、快门和 ISO，只从 EXIF 白名单结果填充。
- 上述六项使用可聚焦、可选择复制的 readOnly 文本输入（非 disabled），显示“来自 EXIF，暂不可修改”；缺失为空值并提示未记录，reducer 拒绝 edit/select 写入。标题仍可编辑。
- 色块数量，提供 4 和 5 两档，默认 5，以覆盖两张参考图。
- 导出格式，提供 JPEG 和 PNG，默认 JPEG。
- 尺寸比例，提供 100%、75%、50%、25%，默认 100%。
- JPEG 质量，提供 10–100% 的滑块，默认 92%；PNG 时禁用该项并解释原因。

所有可见文字修改后只重绘小图预览，不重新读取原图，也不重新执行主色聚类。更换照片或修改色块数量时才重新提取主色。

## 4. 首个风格的版式契约

### 坐标体系

所有尺寸以照片渲染宽度 `u` 为单位，预览与导出共用同一个纯函数计算布局。照片保持完整宽高比，不裁切、不拉伸。

| 元素 | 相对尺寸或位置 |
|---|---|
| 左右白边 | `0.030u`，允许视觉校准后在 ±0.002u 内调整 |
| 顶部区域高度 | `0.185u` |
| 底部区域高度 | `0.197u` |
| 标题字号 | `0.044u`，字重 300 |
| 标题顶部位置 | 约 `0.060u` |
| 副标题字号 | `0.0155u`，灰色，字距约 `0.18em` |
| 副标题顶部位置 | 约 `0.120u` |
| 色块组宽度 | `0.437u` |
| 色块组高度 | `0.034u` |
| 色块组与照片顶间距 | 照片底边下方约 `0.053u` |
| 器材名称字号 | 约 `0.034u`，字重 300，右对齐 |
| 拍摄参数字号 | 约 `0.0135u`，灰色，右对齐 |

这些数值来自两张参考图的共同比例，而不是固定输出像素。视觉校准应优先保持相对位置，不在不同照片宽高比上分别堆补丁。

导出尺寸按以下关系计算。

```text
photoW = round(orientedSourceW × scale)
photoH = round(orientedSourceH × scale)
canvasW = photoW + 2 × side
canvasH = header + photoH + footer
```

因此“原始尺寸导出”指照片区域在 100% 比例下保持方向校正后的原始像素宽高，最终图片还会增加白色外框，最终画布宽高会大于原照片宽高。

### 文字与颜色

- 背景使用接近参考图的暖白色，建议起点 `#FCFCFA`。
- 主文字使用近黑色，建议起点 `#171715`。
- 次要文字使用中灰色，建议起点 `#8A8A84`。
- 标题保持单行；只有文字超出可用宽度时等比缩小该文字字号，不改变其他布局。
- 副标题格式默认 `PHOTOGRAPHED IN : YYYY.MM.DD HH:mm:ss`，无 EXIF 时输入值为空且只读；共享渲染器保留 `YYYY.MM.DD HH:mm:ss` 模板提示，不将其当作真实拍摄日期。
- 拍摄参数保持 `61mm  f/5.0  1/50  ISO5000` 这一类单行形式。
- 色块之间无间隙、无圆角、无边框，所有色块等宽。
- 参考图中存在的经纬度行彻底删除，不保留空白输入项。

## 5. 大图处理与资源生命周期

### 预览管线

1. 用户选择 JPEG、PNG 或 WebP 文件后，先验证浏览器是否实际可解码。
2. 用 `createImageBitmap` 按最长边不超过 2048 像素生成预览位图，`resizeQuality` 使用 `high`；不支持缩放到目标尺寸时使用离屏 Canvas 二次缩小。
3. 预览合成图通过 JPEG 或 WebP Blob 输出，建议质量 0.82，页面使用 Object URL 显示。
4. 主色提取另用最长边 256–384 像素的小样，不读取原尺寸像素。
5. 屏幕适配只改变 CSS 显示尺寸，不把预览 Canvas 乘上 `devicePixelRatio`，避免高分屏意外扩大像素量。

`createImageBitmap` 的缩小解码能减少后续 Canvas 和像素数组开销，但浏览器仍可能在解码阶段短暂分配原图资源，因此不能宣称全程零原图解码或固定内存上限。

### 导出管线

1. 只有点击导出时才从原始 `File` 重新解码方向校正后的原尺寸位图。
2. 根据导出比例创建最终 Canvas，使用与预览相同的布局和渲染器。
3. 使用 `OffscreenCanvas.convertToBlob({ type, quality })`；不支持时回退到 `HTMLCanvasElement.toBlob()`。
4. 全程使用 Blob 和 Object URL，不通过 base64 Data URL 传递大图。
5. 导出完成后关闭 `ImageBitmap`，释放 Canvas 尺寸，撤销临时 Object URL。
6. 导出期间禁用重复提交并显示进度状态；失败时保留当前照片与编辑内容，允许重试。

浏览器存在最大 Canvas 尺寸和内存限制。超出限制时必须给出明确错误，不能静默缩小尺寸后仍声称按原尺寸导出。

## 6. 主色块提取算法

### 方案比较

| 方案 | 优势 | 局限 | 决策 |
|---|---|---|---|
| RGB 平均值 | 实现最简单、速度快 | 容易得到浑浊色，无法形成多个代表色 | 不采用 |
| RGB MMCQ | 成熟、快速、依赖少 | RGB 距离与人眼差异不完全一致 | 作为回退基线 |
| OKLCH 量化 | 更符合感知明度与色差，适合摄影图片 | 需要色彩空间转换 | 首选 |
| OKLab K-means | 聚类效果可精细控制 | 迭代成本更高，初始化和排序需要固定 | 首选用例不达标时再做对照实验 |
| node-vibrant 语义色板 | 能给出 Vibrant、Muted 等语义色 | 目标是语义角色而不是 4/5 个主要色，可能出现空角色 | 不作为本风格默认算法 |

### 推荐管线

1. 只从照片区域取样，不能把白色外框送入算法。
2. 将照片缩到最长边约 320 像素，或使用不超过约 3 万个像素的等距采样。
3. 跳过透明像素，但不默认忽略白色、浅色和近黑色。参考图本身包含奶油色和多个近黑色块。
4. 在 OKLCH/OKLab 感知色彩空间内量化成 4 或 5 个颜色簇。
5. 按颜色簇像素占比降序排列；占比相同时使用固定色彩分量作次级排序，保证相同输入得到相同输出。
6. 输出 sRGB 色值供 Canvas 使用。单色图或极低色彩图允许重复色，不凭空制造不存在的高饱和色。
7. 色块宽度始终为 `色块组宽度 / 色块数量`，不能用像素占比改变宽度。

Color Thief 当前源码提供 OKLCH 色彩空间、采样、透明像素过滤和可替换量化器。其默认白色过滤与本需求不符，接入时必须显式关闭 `ignoreWhite`，并用浅色照片做回归测试。其文档也建议把库放进自己的 Worker，而不是只在主线程计算后搬运大型数组。

算法适配层只暴露 `extractPalette(imageData, count, signal)`，页面与渲染器不依赖具体库。若首个算法在暗部照片、浅色系照片和高饱和照片上视觉效果不稳定，可在同一接口后增加固定种子的 OKLab K-means 对照，不改 UI 和导出流程。

## 7. 可扩展风格契约

每个风格由独立定义和注册项组成。共享部分只抽象已经明确重复的能力，不提前搭建过度通用的可视化模板系统。

```ts
interface WatermarkStyleDefinition {
  id: string;
  name: string;
  thumbnail: string;
  defaultContent: StyleContent;
  fields: FieldDefinition[];
  computeLayout(photoWidth: number, photoHeight: number): Layout;
  render(context: RenderContext): Promise<void>;
}
```

`RenderContext` 同时携带位图、内容、色板、布局和字体资源。预览与导出调用同一个 `render`，禁止维护两套容易漂移的绘图代码。

建议目录边界如下。

```text
src/
  pages/
    StyleGalleryPage.tsx
    EditorPage.tsx
  styles/
    registry.ts
    types.ts
    poetry-of-nature/
      definition.ts
      layout.ts
      render.ts
  lib/
    image/
      decode.ts
      preview.ts
      exif.ts
      export.ts
    palette/
      extractor.ts
      color-thief.ts
  workers/
    palette.worker.ts
  state/
    editor.ts
tests/
  fixtures/
  unit/
  integration/
docs/
```

新增风格时增加定义、布局、渲染器、示例卡片和针对该风格的测试，然后注册。图片处理、EXIF、导出控制和页面框架继续复用。

## 8. 实施顺序

1. 建立工程、路由、风格注册表和风格选择页。
2. 建立图片导入、EXIF 白名单解析、小图预览和编辑器状态。
3. 完成首个风格的共享渲染器、文字编辑和 Worker 主色提取。
4. 完成原尺寸导出、尺寸比例、JPEG 质量和资源释放。
5. 完成视觉校准、异常分支、性能测量、浏览器实测和静态构建验证。

每个阶段只把已完成部分标记为阶段成果，不能把前一阶段的占位渲染或模拟导出当作最终交付。

## 9. 调研依据

以下资料查询于 2026-12-02。

- [Color Thief 源码与量化接口](https://github.com/lokesh/color-thief)
- [node-vibrant 仓库与 Worker/MMCQ 模块](https://github.com/Vibrant-Colors/node-vibrant)
- [Oklab 感知色彩空间说明](https://bottosson.github.io/posts/oklab/)
- [MDN createImageBitmap](https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap)
- [MDN OffscreenCanvas.convertToBlob](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas/convertToBlob)
