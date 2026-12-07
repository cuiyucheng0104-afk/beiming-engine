// 北冥 QA · layer-a：单个道具自身的几何质检，只看几何记录（lib/geometry.mjs），不看画面。
//   layer-a.contact-islands（硬门）  auditGeometry：宏观不连通件（悬空的大件）> 0 不通过；只有微小悬浮碎件记注意
//   layer-a.self-intersection（硬门）同一连通件（连成一块的网格）内的自相交对数 > 0 不通过；跨件穿插只记证据；交对数被截断记注意
//   layer-a.stability（软项）        standing 的道具按第 0 帧姿态变到世界坐标，computePhysicsReport 报不稳记注意；网格不闭合算不了也记注意
//   layer-a.surface-hygiene（软项）  面板折角均方根（度）超过 PANEL_RMS_WARN_DEG 记注意
//
//   runLayerA({ geometry }) → { checks, warnings, summary }
import { makeCheck, finding, settle } from '../lib/checks.mjs';
import { poseVerts } from '../lib/geometry.mjs';
import { auditGeometry } from '../../../engine/form/fair.js';
import { computePhysicsReport, inferDensityFromMaterial } from '../../../engine/form/physics.js';

// 面板起伏阈值（度）。依据：tests/engine 的光顺与审计造型在同一细分级别（正二十面体细分 4 次）实测，
// 光滑球 2.52°、带 3% 波纹的球 4.93°，盒子 0°；取 4° 把两者明显分开。这个量随网格疏密变化，
// 很粗的光滑网格（细分 3 次的球 5.03°）也会超过，所以只作软项。
export const PANEL_RMS_WARN_DEG = 4;

const m = x => +x.toFixed(4);

export function runLayerA({ geometry }) {
  const { props } = geometry;
  const audits = props.map(p => ({ p, a: auditGeometry(p.mesh) }));

  const islands = makeCheck('layer-a.contact-islands', { expected: '每个道具都没有悬空的大件（宏观不连通件为 0）' });
  let macroTotal = 0;
  for (const { p, a } of audits) {
    macroTotal += a.macroDisconnectedCount;
    if (a.macroDisconnectedCount > 0) {
      const gap = Math.min(...a.floating.filter(f => f.macro).map(f => f.gap));
      finding(islands, { key: `macro@${p.name}`, target: p.name, detail: { macro: a.macroDisconnectedCount, minGap: m(gap) },
        message: `道具 ${p.name} 有 ${a.macroDisconnectedCount} 个大件悬空（不和主体接触），最小悬空间隙 ${m(gap)} 米`,
        hint: '把悬空的件挪到和主体接触，或拆成单独的道具' });
    } else if (a.microFloatingCount > 0) {
      finding(islands, { key: `micro@${p.name}`, target: p.name, status: 'warn', detail: { micro: a.microFloatingCount, minGap: m(a.minFloatingGap) },
        message: `道具 ${p.name} 有 ${a.microFloatingCount} 个微小碎件悬浮，最小间隙 ${m(a.minFloatingGap)} 米`,
        hint: '多半是建模残留，删掉或贴回主体' });
    }
  }
  islands.value = `${props.length} 个道具，悬空大件共 ${macroTotal} 个`;
  islands.evidence = { props: audits.map(({ p, a }) => ({ name: p.name, components: a.components, contactIslands: a.contactIslands,
    macro: a.macroDisconnectedCount, micro: a.microFloatingCount, minFloatingGap: m(a.minFloatingGap), floatingShare: m(a.floatingShare) })) };

  const selfX = makeCheck('layer-a.self-intersection', { expected: '每个道具连成一块的网格内没有自相交的三角形' });
  for (const { p, a } of audits) {
    if (a.withinIntersections > 0) {
      finding(selfX, { key: `within@${p.name}`, target: p.name, detail: { pairs: a.withinIntersections },
        message: `道具 ${p.name} 连成一块的网格内有 ${a.withinIntersections} 对三角形互相穿过`,
        hint: '修网格：去掉重叠或折回的面；本来就是分开的几块就别共用顶点' });
    }
    if (a.intersectionsTruncated) {
      finding(selfX, { key: `truncated@${p.name}`, target: p.name, status: 'warn',
        message: `道具 ${p.name} 相交的三角形对太多，只数了一部分，结果可能不全`,
        hint: '先修掉明显的穿插再重跑' });
    }
  }
  selfX.value = `件内自相交 ${audits.reduce((s, { a }) => s + a.withinIntersections, 0)} 对，跨件穿插 ${audits.reduce((s, { a }) => s + a.crossIntersections, 0)} 对（不判）`;
  selfX.evidence = { props: audits.map(({ p, a }) => ({ name: p.name, within: a.withinIntersections, cross: a.crossIntersections,
    intersectingFaces: a.intersectingFaces, truncated: a.intersectionsTruncated })) };

  const stab = makeCheck('layer-a.stability', { expected: '立在地上的道具重心落在支撑面内' });
  const rows = [];
  for (const p of props.filter(x => x.standing)) {
    const density = inferDensityFromMaterial(p.material);
    const mesh = { verts: poseVerts(p.mesh.verts, p.frames, 0), tris: p.mesh.tris };
    let r;
    try { r = computePhysicsReport(mesh, { density }); } catch (e) {
      rows.push({ name: p.name, density, error: e.message });
      finding(stab, { key: `not-closed@${p.name}`, target: p.name,
        message: `道具 ${p.name} 的稳定性算不了：${e.message}`, hint: '网格要闭合才能算体积和重心；补上开口，或不标 standing' });
      continue;
    }
    rows.push({ name: p.name, density, stable: r.stable, margin: m(r.margin), tipAngleDeg: m(r.tipAngleDeg), aboveGround: m(r.yMin - geometry.ground) });
    if (!r.stable) {
      finding(stab, { key: `unstable@${p.name}`, target: p.name, frames: p.frames ? [0, 1] : undefined, detail: { margin: m(r.margin), tipAngleDeg: m(r.tipAngleDeg) },
        message: `道具 ${p.name} 站不稳：重心在支撑面外 ${m(-r.margin)} 米，倾覆角 ${m(r.tipAngleDeg)}°`,
        hint: '加宽底座、降低重心，或让它靠在别的道具上并写进 contact' });
    }
  }
  stab.value = rows.length ? `${rows.length} 个立着的道具，${rows.filter(r => r.stable === false).length} 个不稳，${rows.filter(r => r.error).length} 个算不了` : '没有立在地上的道具';
  stab.evidence = { props: rows };

  const hyg = makeCheck('layer-a.surface-hygiene', { expected: `面板折角均方根 ≤ ${PANEL_RMS_WARN_DEG}°` });
  for (const { p, a } of audits) {
    if (a.panelRmsDeg > PANEL_RMS_WARN_DEG) {
      finding(hyg, { key: `panel@${p.name}`, target: p.name, detail: { panelRmsDeg: m(a.panelRmsDeg) },
        message: `道具 ${p.name} 表面起伏偏大：面板折角均方根 ${m(a.panelRmsDeg)}°，阈值 ${PANEL_RMS_WARN_DEG}°`,
        hint: '加密网格或做一次光顺（engine/form/fair.js 的 fairPositions）；本来就要的硬棱不计入这个量' });
    }
  }
  hyg.value = `面板折角均方根最大 ${m(Math.max(...audits.map(({ a }) => a.panelRmsDeg)))}°`;
  hyg.evidence = { thresholdDeg: PANEL_RMS_WARN_DEG, props: audits.map(({ p, a }) => ({ name: p.name, panelRmsDeg: m(a.panelRmsDeg), sharpEdgeFrac: m(a.sharpEdgeFrac) })) };

  return { checks: [settle(islands), settle(selfX), settle(stab), settle(hyg)], warnings: [], summary: { props: props.length } };
}
