// Windows 上游脚本 ESM 路径兼容钩子：上游 ThreeRT 的 tools/test-render.ts 把 path.join 拼出的绝对路径
// 直接传给动态 import()，在 Windows 上含盘符会被 Node 默认 ESM 加载器报 ERR_UNSUPPORTED_ESM_URL_SCHEME。
// 上游检出目录受提交号与洁净检查保护不可改写，经 node --import 注入本钩子把盘符绝对路径规整成 file:// URL。
import { register, registerHooks } from 'node:module';
import { isMainThread } from 'node:worker_threads';
import { winDriveSpecifierToUrl } from './build.mjs';

export function resolve(specifier, context, nextResolve) {
  return nextResolve(winDriveSpecifierToUrl(specifier), context);
}

if (typeof registerHooks === 'function') {
  registerHooks({ resolve });
} else if (isMainThread) {
  register(import.meta.url);
}
