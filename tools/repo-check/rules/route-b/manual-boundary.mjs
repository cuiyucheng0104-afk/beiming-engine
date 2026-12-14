// route-b.manual-boundary：B 路线手册写明 BNE 释义，并说清本仓库不带 B 路线的运行时与出片入口、去哪里看它们的登记
// （routes/routes.json 里 B 路线的 runsElsewhere 记着运行仓库；手册正文作为内容保留）。
const MANUAL = 'routes/b-native/README.md';
const NEED = [
  [/Beiming Native Edition/, 'BNE 的释义「Beiming Native Edition」（D04）'],
  [/(不带|不在)[^。\n]{0,20}B 路线的运行时[和与]出片入口|B 路线的运行时[和与]出片入口[^。\n]{0,10}不在本仓库/, '说明本仓库不带 B 路线的运行时与出片入口'],
  [/routes\/routes\.json/, '指向 routes/routes.json 里 B 路线的登记（运行仓库记在 runsElsewhere）'],
];

export default {
  id: 'route-b.manual-boundary',
  title: 'B 路线手册写明 BNE 释义，并说明运行时与出片入口不在本仓库',
  run(ctx) {
    if (!ctx.exists(MANUAL)) return [{ level: 'error', file: MANUAL, message: 'B 路线手册不存在' }];
    const text = ctx.read(MANUAL), out = [];
    for (const [re, what] of NEED) if (!re.test(text)) out.push({ level: 'error', file: MANUAL, message: `缺少：${what}`, hint: '写在手册开头的说明里' });
    if (!out.length) out.push({ level: 'info', message: '手册写明 BNE 释义，并说明运行时与出片入口不在本仓库、登记在 routes/routes.json' });
    return out;
  },
};
