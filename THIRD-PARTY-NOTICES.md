# 第三方数据

## danbooru tag 中英文对照表

- 项目：https://github.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table
- 用途：`web/tags.txt` 里的 tag 分类与中文翻译（提示词语法高亮的悬停提示）
- 许可：MIT

```
MIT License

Copyright (c) 2026 ffdkj <2624696826@qq.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`web/tags.txt` 仅保留 danbooru 里 `post_count >= 100` 的 tag（约 8.2 万条），字段为
`分类<TAB>tag<TAB>中文`，分类沿用 danbooru 编号（0 一般 / 1 画师 / 3 版权 / 4 角色 / 5 元数据）。
