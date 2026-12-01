// 测试夹具 · 预加载钩子：记下本进程对文件系统的每一次写操作（建目录、建临时目录、写文件、复制、改名、建链接、以写方式打开、删除）
// 与每一次起子进程（child_process 的 spawn、exec、execFile、fork 及其同步版），一行一条「操作<TAB>路径或程序」追加进
// 环境变量 BEIMING_FS_SPY_LOG 指向的文件。起子进程也记：别的程序（例如 Python）建的目录 Node 的 fs 钩子看不到。
//   NODE_OPTIONS="--import <本文件的 file:// 地址>" BEIMING_FS_SPY_LOG=<日志> node tools/film/cli.mjs --help
// 经 NODE_OPTIONS 接上时出片命令起的 Node 子进程也一样记。用途：「--help 不建任何目录」只核对这次调用自己写了什么，
// 不再看仓库 out/ 的前后差（别的测试同时往 out/ 写临时目录会被误算进来）。
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const LOG = process.env.BEIMING_FS_SPY_LOG;
const append = fs.appendFileSync;
const note = (op, target) => {
  const p = target instanceof URL ? target.pathname : String(target);
  if (LOG && path.resolve(p) !== path.resolve(LOG)) append(LOG, `${op}\t${p}\n`);
};
const writes = flags => flags !== undefined && flags !== 'r' && flags !== 'rs' && flags !== 'sr' && flags !== fs.constants.O_RDONLY;
const wrap = (obj, name, pick = (args) => args[0], only = () => true) => {
  const real = obj[name];
  if (typeof real !== 'function') return;
  obj[name] = function (...args) {
    if (only(args)) note(name, pick(args));
    return real.apply(this, args);
  };
};
for (const name of ['mkdirSync', 'mkdir', 'mkdtempSync', 'mkdtemp', 'writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'createWriteStream', 'rmSync', 'rm', 'rmdirSync', 'unlinkSync', 'unlink']) wrap(fs, name);
for (const name of ['copyFileSync', 'copyFile', 'cpSync', 'cp', 'renameSync', 'rename', 'symlinkSync', 'symlink', 'linkSync', 'link']) wrap(fs, name, (args) => args[1]);
wrap(fs, 'openSync', (args) => args[0], (args) => writes(args[1]));
wrap(fs, 'open', (args) => args[0], (args) => writes(typeof args[1] === 'function' ? undefined : args[1]));
for (const name of ['mkdir', 'mkdtemp', 'writeFile', 'appendFile', 'rm', 'unlink']) wrap(fs.promises, name);
for (const name of ['copyFile', 'cp', 'rename', 'symlink', 'link']) wrap(fs.promises, name, (args) => args[1]);
wrap(fs.promises, 'open', (args) => args[0], (args) => writes(args[1]));
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) wrap(cp, name);
// 让 `import { mkdirSync } from 'node:fs'`、`import { spawn } from 'node:child_process'` 这类具名导入也拿到包过的函数
syncBuiltinESMExports();
