# LoRA 管理器 / LoRA Manager

一个给 ComfyUI 用的 **LoRA 文件管理器 + 提示词笔记本**：左边是真目录树，每个 LoRA 一张卡片，卡片下面挂任意多条提示词，勾选几条就能合并复制成一行粘进工作流。

A **LoRA file manager + prompt notebook** for ComfyUI: browse your real folder tree, one card per LoRA, any number of prompt entries under it, tick a few and copy them merged as a single line.

![中文界面](docs/screenshot-zh.png)

![English UI](docs/screenshot-en.png)

双击卡片按 markdown 预览 / Double-click a card for a rendered preview:

![markdown 预览](docs/screenshot-preview.png)

---

## 它解决的问题 / Why

LoRA 一多，触发词、推荐权重、几套服装的提示词就散在各处：便笺贴在画布边上、记事本里、脑子里。这个工具把这些东西**绑回 LoRA 文件本身**，并且直接操作磁盘上的真实目录。

When you have dozens of LoRAs, their trigger words and prompt variants end up scattered across sticky notes and text files. This tool binds that knowledge to the LoRA file itself, and works directly on your real folders.

## 功能 / Features

- **真目录**：文件夹就是磁盘上的文件夹；左栏目录树、面包屑、磁贴三层导航
- **两层卡片**：大卡片 = 一个 `.safetensors`，小卡片 = 一组提示词（人设 / 服装 / 触发词…）
- **多选合并复制**：按点选顺序拼成一行，分隔符可选逗号/换行/空格，可去重
- **预览**：双击卡片按 markdown 渲染（标题、加粗、代码、列表、表格、分隔线）
- **格式化**：全角标点转半角、逗号与空格规范化；选中文字时只格式化那一段
- **文件操作**：重命名、移动、隐藏（不改文件）、删除（进回收站）、拖放或右键导入
- **Civitai 匹配**：按文件 SHA256 找到模型页，一键打开；批量匹配、三态标记、结果本地缓存
- **拖动排序**：手动顺序会保留；「按规则排序」是右键里的一次性操作
- **TAG 中英文检索**：左下角「TAG 检索」独立页，输入中文或英文从 8.2 万 booru 词表里挑 tag；点选进下方暂存区，可拖动排序、一键复制
- **编辑器 Tab 查 tag**：编辑提示词时按 `Tab` 弹出 tag 查询框，`Enter`/单击填入光标处并关闭，`Tab` 连续填入，`Esc` 只关查询框
- **语法高亮**：提示词按 booru 分类、触发词、权重、LoRA 标签、通配符等上色，悬停显示中文译名
- **图片导入统一 PNG**：JPG / WebP 等静态图导入自动转无损 PNG（GIF 动图保留原格式）
- **元数据与触发词**：右键「LoRA 信息…」查看 safetensors 头信息并复制触发词
- **主题**：跟随系统 / 亮色 / 暗色；**语言**：中文 / English；单实例运行
- **搜索**：在当前目录及其所有子目录里搜

## 环境 / Requirements

- Windows 10 / 11
- [.NET 10 桌面运行时](https://dotnet.microsoft.com/download)（Desktop Runtime）
- WebView2 运行时（Win10/11 的 Edge 自带）

## 运行 / Run

从源码构建：

```bash
git clone https://github.com/EasyRain/lora-manager.git
cd lora-manager
dotnet publish shell -c Release -r win-x64 --self-contained false -o out
```

把 `out/` 里的 exe 取名 `LoRA管理器.exe`，和这些放在同一个目录：

```
LoRA管理器.exe
*.dll  *.json           # dotnet publish 的其余产物
web/                    # 界面
data/                   # 自动创建：library.json + images/
```

双击即可。**第一次运行**会提示设置 LoRA 根目录：点顶栏「根目录」，选你的 `ComfyUI/models/loras`。

也可以提前用环境变量指定：

```bash
set LORA_MANAGER_ROOT=D:\ComfyUI\models\loras
```

## Civitai 匹配 / Civitai lookup

给本地 LoRA 找到它在 Civitai 上的**模型页地址**（顺带记下页面标题用于提示）。只取这两样，触发词、封面、卡片名都不动——手工写比自动填可靠。

- 右键 **在 Civitai 打开**（仅已匹配时出现）
- 顶栏 **匹配 Civitai**：批量处理还没匹配的
  - 先做 3 秒连通性检测，连不上直接停
  - 一次性算完缺的 SHA256（实测 1.4 GB/s，10 GB 全库约 7 秒）
  - 逐个请求、间隔 250ms，再点一次可中断
- 三种状态：`↻` 未匹配（悬停出现，点一下单查）/ `↗` 已匹配 / 无标记 = 查过但没有，不再重试
- 没建卡片的 LoRA 也能匹配：状态按文件记录，建卡时自动继承
- 结果按 SHA256 缓存进 `library.json`，命中缓存**不再联网**；文件改名、移动都不影响

> 这是**可选**的联网功能，不联网时其它功能完全不受影响。
> 查询只发送模型哈希到 `civitai.com`，不上传任何本地内容；但如果在意「别人知道你在用什么模型」，就不要开它。

Find the Civitai **model page** for a local LoRA by SHA256 — nothing else is imported. Fully optional; when offline the rest of the app is unaffected.

## 数据在哪 / Where is my data

```
data/library.json      # 卡片内容，纯 JSON，UTF-8，可以手改
data/images/           # 卡片配图
library.json.bak       # 每次保存自动留的上一版
```

**备份就是复制整个 `data` 文件夹。**

`library.json` 结构：

```json
{
  "version": 3,
  "root": "D:/ComfyUI/models/loras",
  "hidden": ["Style/mylora.safetensors"],
  "cards": [
    {
      "id": "g_xxx",
      "path": "角色 Character/碧蓝航线 塔什干.safetensors",
      "dir": "",
      "title": "碧蓝航线 塔什干",
      "w": "0.7-1.0",
      "order": 3,
      "h": "d2f148e0...bf72",
      "civitai": "https://civitai.com/models/2900180?modelVersionId=3279360",
      "ctitle": "Azur Lane Tashkent | 碧蓝航线 塔什干",
      "children": [
        { "id": "k_1", "title": "人设", "body": "tashkent, purple hair, ...", "img": "", "tags": [] }
      ]
    }
  ],
  "files": { "Style/没有建卡的.safetensors": { "civitai": "", "h": "..." } },
  "civcache": { "d2f148e0...bf72": { "url": "https://civitai.com/models/...", "title": "..." } }
}
```

- `path` 相对 LoRA 根目录；`dir` 只对没绑定文件的纯文本卡有效
- `civitai` 三种状态：不存在=没查过、空串=查过但没有、有地址=已匹配
- `files` 存没建卡文件的匹配状态；`civcache` 是按 SHA256 的查询缓存

## 注意 / Caveats

- **重命名和移动会改磁盘上的真实文件**。ComfyUI 的工作流里存的是相对路径（`lora_name`），改完旧工作流就找不到它了；而且 **ComfyUI 要重启一次**才能看到新路径。顶栏「撤销移动」只记得最近一次。
- **隐藏不改文件**，只是不在这里显示，ComfyUI 照样能加载。
- **Civitai 匹配需要能访问 civitai.com**（会走系统代理）；查不到的条目会标记为「无匹配」，之后不再自动重试，右键「刷新 Civitai 信息」可以强制重查。
- 只支持 Windows（用了 WinForms + WebView2）。
- 界面中英双语，但**你自己的卡片内容不会被翻译**。

## 第三方数据 / Third-party data

提示词高亮用的 tag 分类与中文翻译来自 [ffdkj 的 danbooru 中英文对照表](https://github.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table)（MIT），
见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。数据文件是 `web/tags.txt`。

## 未签名说明 / Unsigned build

发布包**没有做代码签名**（个人项目没买证书）。所以第一次运行时 Windows SmartScreen 会拦一下：

> Windows 已保护你的电脑 → **更多信息** → **仍然运行**

点过一次之后同一台机器不再提示。嫌麻烦可以自己核对 SHA256（写在每个 Release 的说明里），或者干脆从源码自己编译。

The release is **not code-signed**. SmartScreen will warn on first launch — click *More info → Run anyway*. Verify the SHA256 in the release notes if you want to be sure.

## 从哪来 / Origin

最初是为了把 ComfyUI 工作流里十几个便笺（约 3 万字）抽成可检索的结构，后来一路长成了完整的 LoRA 管理器。

## 发版 / Publishing

维护者用，需要 `repo` 权限的 GitHub token：

```powershell
$env:GH_TOKEN = "ghp_xxx"
powershell -File publish.ps1 -Version 0.1.4
```

它会：编译 → 组装 → 打 zip → 算 sha256 → 建 Release → 上传附件，最后打印页面地址。

常用参数：

| 参数 | 作用 |
|---|---|
| `-NotesFile release-notes-x.y.z.md` | 用自己的发布说明（默认用内置模板，记得改「更新」那段）。这类文件被 `.gitignore` 忽略、不进仓库；发版成功后会自动挪到 `docs/release-notes/` 并提交（`-NoArchive` 可关） |
| `-Draft` | 发草稿，先自己看一眼再公开 |
| `-SkipBuild` | 复用 `release/` 里已有的 zip |
| `-Repo owner/name` | 默认从 `git remote` 推断 |
| `-NoProxy` | 不走代理 |
| `-NoArchive` | 不发版后自动归档发布说明 |

只想要 zip 不要发版：`powershell -File build-release.ps1 -Version 0.1.4`

## 许可 / License

[MIT](LICENSE)
