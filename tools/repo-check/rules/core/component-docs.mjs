// M7 / FX18：beiming/ 下每个一级目录都要有短入口，按 UTF-8 字节数估算 token。
// 组件就是实际存在的一级目录（旧平台的目录归属契约已随平台移出本仓库，决定 D22）。
const LIMIT = 1500;

export default {
  id: 'core.component-docs',
  title: '北冥一级组件的 README 入口预算',
  run(ctx) {
    if (!ctx.isDir('beiming')) return [];
    const components = ctx.walk('beiming', { dirs: true, files: false })
      .filter(dir => dir.split('/').length === 2)
      .map(dir => dir.split('/')[1]);
    const findings = [];
    for (const dir of components) {
      const file = `beiming/${dir}/README.md`;
      if (!ctx.exists(file) || !ctx.read(file).trim()) {
        findings.push({ level: 'error', file, message: '缺少组件入口说明', hint: '写明组件职责、入口和验证命令' });
        continue;
      }
      const tokens = Math.ceil(Buffer.byteLength(ctx.read(file), 'utf8') / 3.5);
      if (tokens > LIMIT) {
        findings.push({
          level: 'error', file, message: `估算 ${tokens} token，超过入口预算 ${LIMIT} token`,
          hint: '将细则移到组件的详细说明，入口保留职责、命令和链接',
        });
      }
    }
    return findings.length ? findings : [{
      level: 'info', message: `${components.length} 份一级组件入口说明均在 ${LIMIT} token 预算内`,
    }];
  },
};
