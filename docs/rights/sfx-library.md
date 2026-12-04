# 通用 BYO 商用/本地音效库接入与许可边界

> 登记：R16（[register.md](register.md)）｜架构：通用 BYO（Bring Your Own）本地/内网共享盘扫盘 + 本机 SQLite FTS5 索引（公仓不存私有音频本体，不存私有静态索引，不硬编码云盘地址）。

## 一、公仓边界与 Step 0 门禁

1. **零私有索引入仓**：仓库不再分发 `sfx_library_index.jsonl` 或云盘 `sfx_library_gids.json.gz`，仅保留通用清单骨架 [engine/audio/sfx_library_manifest.json](../../engine/audio/sfx_library_manifest.json)（`beiming.sfx-manifest/2`）。
2. **零云盘与宿主机信息硬编码**：公仓内禁止 Google Drive 链接/ID、`rclone` 远端名、内网主机名、私网 IP 及宿主机绝对路径。
3. **许可白名单**：BYO 配置与清单中每个根目录必须显式声明白名单许可之一：`cc0`、`byo-commercial`、`owner-confirmed`、`procedural-generated`、`mit`、`apache-2.0`；未知或空 license 均会被 `tools/verify_provenance.py`（Fail-Closed）与运行时校验拒绝。
4. **门禁命令**：`python3 tools/verify_provenance.py --json`（退出码 0 通过，退出码 4 阻断）。

## 二、典型商用音效库许可口径（BYO 使用者自查参考）

判定口径：**商用成片**＝素材用于对外交付/出售的影视成片；**渲染进交付**＝混音渲染进成片音轨后分发；**再分发**＝把库内音频（原样或处理后）作为素材再次分发；**衍生转换**＝从库内音频提取的可重建声音的中间产物。

- **标准商用媒体许可（如 BOOM Library / SoundMorph 等 MEDIA LICENSE）**：
  - 允许在商业与非商业影视、广播、游戏成品中进行同步与机械复制；
  - 严禁再分发、打包进另一素材库或做成采样回放系统；
  - 派生参数文件与切片缓存等中间体只留制作机本地，**严禁入仓或对外分发**；
  - 单用户许可与内网共享盘（SMB/NAS）使用须遵守对应厂商 EULA 的坐席/设备数量限制，团队共用须采购多用户许可并归档书面凭证。
- **CC0 / 公开开源许可（如 Freesound CC0、`mit`、`apache-2.0`）**：按各自公开许可条款使用与署名。
- **程序化生成（`procedural-generated`）**：由引擎 DSP / 物理建模生成，归属项目自有。

## 三、工程接入（BYO 本地/内网共享盘）

1. **初始化配置**（默认 `~/.config/beiming/sfx.json`，可用 `BEIMING_SFX_CONFIG` 指定）：
   ```sh
   node tools/env/py.mjs tools/sfx_library.py init-config \
     --root local=/path/to/your-sfx|byo-commercial
   ```
   支持多目录 `roots: [{ name, path, license, weight? }]`，兼容 Windows UNC（`\\server\share\...`）、盘符（`Z:\...`）、macOS `/Volumes/...` 与 Linux SMB/NFS 挂载点 `/mnt/...`，拒绝 `..` 路径穿越。
2. **扫盘建/增量更新本地 FTS5 索引**：
   ```sh
   node tools/env/py.mjs tools/sfx_library.py scan
   ```
   递归扫描 `.wav`/`.aif`/`.aiff`/`.flac`/`.mp3`/`.ogg`/`.m4a`，跳过 0 字节与损坏头，按 `(root_id, rel_path, mtime_ns, size)` O(1) 增量更新；SQLite FTS5 数据库落于 `BEIMING_SFX_CACHE` 或 `~/.cache/beiming/sfx/index.sqlite`，不入仓。
3. **检索与状态检查**：
   ```sh
   node tools/env/py.mjs tools/sfx_library.py status
   node tools/env/py.mjs tools/sfx_library.py search "金属 机关" --norm-cat mechanical --dur-max 3
   ```
   在无外部库的 CI 环境中，`available()` 返回 `False`，`search()` / `load_index()` 优雅返回空列表 `[]`（0 网络请求、不报错），作品自动回退程序化合成与 CC0 流程。
4. **环境变量优先级**：`BEIMING_SFX_ROOT` 覆盖配置文件中的库根；`BEIMING_SFX_CACHE` 覆盖缓存与 FTS5 数据库目录；`BEIMING_SFX_CONFIG` 覆盖配置文件路径。

## 四、义务与红线（agent 与人共用）

- 音频本体仅在制作机本地或内网只读挂载使用，不入仓、不复制到仓库或公开作品目录。
- 派生参数文件、本地 FTS5 数据库与缓存只留制作机本地缓存目录，不入仓、不分发。
- 提交代码前必须通过 `python3 tools/verify_provenance.py --json` 与 `node tools/compliance/scan.mjs --staged`。
