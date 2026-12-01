// 测试片的补丁模块替身（index.html 的 check=毫秒 加载）：路径以 /shade/patch.js 结尾，渲染器把它当引擎的补丁模块读记录。
// 每次读记录都在页面里忙等 check 毫秒；只有页面在 render(t) 里置了 __PATCH_ERR 才报补丁未命中（验证逐帧守卫判定不丢）。
const ms = Number(new URL(import.meta.url).searchParams.get('check') || 0);
export const inject = {
  patchErrors() {
    const end = performance.now() + ms;
    while (performance.now() < end) { /* 忙等，模拟慢的补丁检查 */ }
    return globalThis.__PATCH_ERR
      ? [{ fn: 'inject', anchor: 'test', message: '[BEIMING_SHADER_PATCH_ERROR] test patch miss' }]
      : [];
  },
};
