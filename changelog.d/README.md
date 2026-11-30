# 更新日志片段

合入 main 的改动不再直接改根目录的 `CHANGELOG.md`，而是在这里新建一个片段文件。并行的 PR 各写各的文件，就不会都去改 `CHANGELOG.md` 的同一处而互相冲突。

## 写法

- 文件名：`<名字>.<分类>.md`。
  - 分类只能是 `added`、`changed`、`deprecated`、`removed`、`fixed`、`security`，对应 `CHANGELOG.md` 的六个分类。
  - 名字以字母或数字开头，只用字母、数字、点、横线、下划线，建议用分支名（把 `/` 换成 `-`），例如 `feat-foo.added.md`。
  - 一个 PR 涉及两个分类就写两个文件。
- 内容：一条或几条以 `- ` 开头的条目，写法与 `CHANGELOG.md` 的条目相同：写清改了什么，以及对作品或 agent 有什么影响；会改变《北冥》画面或混音的写明镜头，接口不兼容的在条目开头标「不兼容」。
- 不写标题（分类由文件名决定），不写 `[名字]: 地址` 这种链接定义（链接直接写在条目里），代码块要闭合。

```md
- 修复 `engine/render/video.mjs` 在……时挂起，对作品画面无影响。
```

## 校验与合并

- `node tests/ci/changelog.mjs check`（也是 `npm run check` 的一步）会一并校验这里的片段，文件名、分类或内容不对就退出 4。
- `node tests/ci/changelog.mjs notes --unreleased` 预览未发布的部分时会带上片段。
- 发版时先跑 `node tests/ci/changelog.mjs collect`：把片段按分类追加进 `[Unreleased]`，同一分类内按文件名排序，然后删掉片段文件；`--dry-run` 只预览。之后照 [tests/ci/README.md](../tests/ci/README.md#发布) 的步骤发布。
- 本文件（`README.md`）和点开头的文件不算片段。
