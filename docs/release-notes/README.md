# 发布说明归档

每个版本的发布说明（GitHub Releases 页上的正文也是同一份）。

新版本的说明写在仓库根目录，用 `publish.ps1 -NotesFile release-notes-x.y.z.md` 发版即可。
根目录的 `release-notes-*.md` 已被 `.gitignore` 忽略、不进仓库；发版成功后脚本会自动把它挪到这里并提交（`-NoArchive` 可关）。

完整版本列表见 https://github.com/EasyRain/lora-manager/releases
