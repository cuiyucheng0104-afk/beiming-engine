# 卡文件契约与配套数据

本仓库的 `beiming/` 只留内容卡（[cards/](../cards/README.md)）。这里是内容卡要用的少量契约：

- `contracts/card-file/`：卡文件的写法（[CONTRACT.md](contracts/card-file/CONTRACT.md)）、结构校验 `check.mjs`、正例与反例。
- `contracts/predicates/`、`contracts/source/`：卡的适用条件与帧源名的词表。
- `eval/rng.mjs`：卡求值用的确定性随机数。

验证：`node tools/run-tests.mjs --only beiming`。
