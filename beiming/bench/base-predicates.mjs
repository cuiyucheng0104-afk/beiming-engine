// 考题基础谓词共用的单位剥离、区间比较与离线量测求值实现。
// 供 validate-question.mjs、exam.mjs、solutions/renderers.mjs 与 negatives/level-1/run-b5-l1.mjs 共用单一口径。
import { checkAssertion, evaluateAssertion, scopeRange } from '../verify/predicates.mjs';

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 摘掉比较表达式末尾的单位后缀（如 `>= 359 deg`、`in [359, 361] deg`），引号内原文不动。 */
export function dropComparisonUnit(text) {
  const masked = text.replace(/"[^"]*"/g, (quoted) => `"${'_'.repeat(quoted.length - 2)}"`);
  const hit = /((?:>=|<=)\s*-?\d+(?:\.\d+)?|\bin\s*\[[^\][]*\])\s*(?:deg|mm|f|s)(?=\s*(?:@|$))/.exec(masked);
  return hit ? text.slice(0, hit.index + hit[1].length) + text.slice(hit.index + hit[0].length) : text;
}

export function cmpHolds(value, cmp) {
  if (!cmp || !isFiniteNum(value)) return false;
  if (cmp.op === '>=') return value >= cmp.value;
  if (cmp.op === '<=') return value <= cmp.value;
  if (cmp.op === 'in') return value >= cmp.lo && value <= cmp.hi;
  return false;
}

/**
 * 统一求值单条基础谓词：
 * - 已上线谓词交 verify/predicates.mjs 的 evaluateAssertion，可经 onPassedBuiltin 附加交付额外检查；
 * - planned 谓词（bbox_w / bbox_h / margin_lr / margin_tb / orbit_total / onset）
 *   基于真实量测按作用域严格比对，拒绝非有限尺寸/包围盒、原型链属性或越界作用域。
 */
export function evaluateBasePredicateDetail(text, film, measured, { onPassedBuiltin } = {}) {
  const stripped = dropComparisonUnit(text);
  const checked = checkAssertion(stripped);
  if (checked.ok) {
    const res = evaluateAssertion(stripped, film, measured);
    if (res.status === 'pass' && typeof onPassedBuiltin === 'function') {
      const extra = onPassedBuiltin(checked, res);
      if (extra && extra.ok === false) {
        return {
          predicate: text,
          pass: false,
          status: 'fail',
          detail: { ...res, ok: false, status: 'fail', ...extra.detail },
        };
      }
    }
    return { predicate: text, pass: res.status === 'pass', status: res.status, detail: res };
  }
  const onlyPlanned = Boolean(checked.assertion)
    && checked.errors.length > 0
    && checked.errors.every((e) => e.evidence === 'predicate.planned');
  if (!onlyPlanned) {
    return { predicate: text, pass: false, status: 'fail', detail: { errors: checked.errors } };
  }

  const a = checked.assertion;
  const bound = checked.bound;
  const range = scopeRange(a.scope, film);
  if (!range) {
    return { predicate: text, pass: false, status: 'fail', detail: { reason: '范围无法解析' } };
  }

  if (a.name === 'bbox_w' || a.name === 'bbox_h' || a.name === 'margin_lr' || a.name === 'margin_tb') {
    const entityName = bound.entity?.kind === 'ident' ? bound.entity.name : null;
    if (!entityName || !a.cmp || !Array.isArray(measured?.frames)) {
      return { predicate: text, pass: false, status: 'fail', detail: { reason: '缺少逐帧实体元数据' } };
    }
    const inRange = measured.frames.filter(
      (f) => Number.isInteger(f?.frame) && f.frame >= range[0] && f.frame < range[1],
    );
    if (inRange.length === 0) {
      return { predicate: text, pass: false, status: 'fail', detail: { reason: '范围内无帧元数据' } };
    }
    for (const f of inRange) {
      const size = f.meta?.size;
      if (!Array.isArray(size) || size.length !== 2 || !isFiniteNum(size[0]) || !isFiniteNum(size[1]) || !(size[0] > 0) || !(size[1] > 0)) {
        return { predicate: text, pass: false, status: 'fail', detail: { frame: f.frame, reason: '画幅尺寸非法' } };
      }
      const ent = Array.isArray(f.meta?.entities)
        ? f.meta.entities.find((e) => e?.name === entityName)
        : null;
      const box = ent?.bbox2d;
      if (!Array.isArray(box) || box.length !== 4 || !box.every(isFiniteNum)) {
        return { predicate: text, pass: false, status: 'fail', detail: { frame: f.frame, reason: '缺少合法 bbox2d' } };
      }
      const [x0, y0, x1, y1] = box;
      const [w, h] = size;
      let val;
      if (a.name === 'bbox_w') val = (x1 - x0) / w;
      else if (a.name === 'bbox_h') val = (y1 - y0) / h;
      else if (a.name === 'margin_lr') val = Math.min(x0, w - x1) / w;
      else val = Math.min(y0, h - y1) / h;
      if (!cmpHolds(val, a.cmp)) {
        return { predicate: text, pass: false, status: 'fail', detail: { frame: f.frame, value: val } };
      }
    }
    return { predicate: text, pass: true, status: 'pass', detail: { frames: inRange.length } };
  }

  if (a.name === 'orbit_total') {
    const cam = bound.camera?.kind === 'ident' ? bound.camera.name : null;
    const subj = bound.subject?.kind === 'ident' ? bound.subject.name : null;
    if (!cam || !subj || !a.cmp) {
      return { predicate: text, pass: false, status: 'fail', detail: {} };
    }
    const key = `${cam}:${subj}`;
    const filmFrames = Number.isInteger(film?.output?.frames) ? film.output.frames : 0;
    const coversWholeFilm = a.scope.kind === 'all'
      || (filmFrames > 0 && range[0] === 0 && range[1] === filmFrames);
    if (coversWholeFilm) {
      if (!isPlainObj(measured?.orbitTotalDeg) || !Object.hasOwn(measured.orbitTotalDeg, key)) {
        return { predicate: text, pass: false, status: 'fail', detail: {} };
      }
      const deg = measured.orbitTotalDeg[key];
      const ok = cmpHolds(deg, a.cmp);
      return { predicate: text, pass: ok, status: ok ? 'pass' : 'fail', detail: { deg } };
    }
    const series = isPlainObj(measured?.orbitAnglesDeg) && Object.hasOwn(measured.orbitAnglesDeg, key)
      ? measured.orbitAnglesDeg[key]
      : null;
    if (!Array.isArray(series)) {
      return { predicate: text, pass: false, status: 'fail', detail: { reason: '缺少逐帧环绕角序列' } };
    }
    const inRange = series
      .filter((s) => Number.isInteger(s?.frame) && isFiniteNum(s?.deg) && s.frame >= range[0] && s.frame < range[1])
      .sort((x, y) => x.frame - y.frame);
    if (inRange.length === 0) {
      return { predicate: text, pass: false, status: 'fail', detail: { reason: '范围内无环绕角样本' } };
    }
    let spanDeg = 0;
    for (let i = 1; i < inRange.length; i += 1) {
      spanDeg += Math.abs(inRange[i].deg - inRange[i - 1].deg);
    }
    const ok = cmpHolds(spanDeg, a.cmp);
    return { predicate: text, pass: ok, status: ok ? 'pass' : 'fail', detail: { deg: spanDeg } };
  }

  if (a.name === 'onset') {
    const audioRef = bound.audio?.kind === 'ident' ? bound.audio.name : null;
    const evId = bound.event?.kind === 'ref' && bound.event.ref === 'event' ? bound.event.id : null;
    if (audioRef !== 'audio' || !evId) {
      return { predicate: text, pass: false, status: 'fail', detail: { event: evId } };
    }
    if (isPlainObj(measured?.audioOnsets)) {
      if (!Object.hasOwn(measured.audioOnsets, evId)) {
        return { predicate: text, pass: false, status: 'fail', detail: { event: evId } };
      }
      const frame = measured.audioOnsets[evId];
      const ok = isFiniteNum(frame) && frame >= range[0] && frame < range[1];
      return { predicate: text, pass: ok, status: ok ? 'pass' : 'fail', detail: { event: evId, frame } };
    }
    if (isPlainObj(measured?.eventFrames) && Object.hasOwn(measured.eventFrames, evId)) {
      const targetFrame = measured.eventFrames[evId];
      const onsets = Array.isArray(measured?.audioOnsetFrames) ? measured.audioOnsetFrames : [];
      const ok = isFiniteNum(targetFrame)
        && targetFrame >= range[0]
        && targetFrame < range[1]
        && onsets.some((f) => isFiniteNum(f) && f >= range[0] && f < range[1] && Math.abs(f - targetFrame) <= 1);
      return { predicate: text, pass: ok, status: ok ? 'pass' : 'fail', detail: { event: evId, targetFrame } };
    }
    return { predicate: text, pass: false, status: 'fail', detail: { event: evId } };
  }

  return { predicate: text, pass: false, status: 'fail', detail: { reason: `未支持的 planned 谓词 ${a.name}` } };
}

export function evaluateBasePredicateStatus(text, film, measured) {
  return evaluateBasePredicateDetail(text, film, measured).pass ? 'pass' : 'fail';
}
