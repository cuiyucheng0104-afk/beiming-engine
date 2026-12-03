// 双轨编码 Profile、母版围栏与亲和分组上行流量护栏。
import { CompError, bad } from './tool.mjs';

export const DELIVERY_TIERS = Object.freeze(['master', 'preview', 'proxy', 'social']);
export const MASTER_ENCODER_FAMILIES = Object.freeze(['ffmpeg-cpu', 'nvenc-verified', 'amf-verified', 'videotoolbox-verified']);
export const PROXY_ENCODER_FAMILIES = Object.freeze(['vpu-proxy']);
export const ALL_ENCODER_FAMILIES = Object.freeze([...MASTER_ENCODER_FAMILIES, ...PROXY_ENCODER_FAMILIES]);
export const PROXY_ALLOWED_TIERS = Object.freeze(['preview', 'proxy', 'social']);
export const DEFAULT_LOCALITY_GROUP = 'local';
export const DEFAULT_MAX_WAN_BYTES = 536870912; // 512 MiB

const TIER_TO_COMP = Object.freeze({ master: 'final', preview: 'preview', proxy: 'preview', social: 'draft' });
const EXIT_BY_PREFIX = Object.freeze([['usage.', 2], ['env.', 3], ['contract.', 4], ['auth.', 4], ['busy.', 5], ['timeout.', 124], ['failure.', 1]]);

export function errorExitCode(code) {
  if (typeof code !== 'string') return 1;
  return EXIT_BY_PREFIX.find(([p]) => code.startsWith(p))?.[1] ?? 1;
}

/** 校验双轨编码 Profile；母版禁用代理族或白名单外编码族时 fail-closed 抛出 contract.proxy-profile-forbidden-for-master。 */
export function resolveEncoderProfile({ deliveryTier = 'master', encoder = { family: 'ffmpeg-cpu' } } = {}) {
  if (!DELIVERY_TIERS.includes(deliveryTier)) throw bad(`deliveryTier 只能是 ${DELIVERY_TIERS.join('、')}，给的是 ${String(deliveryTier)}`);
  if (!encoder || typeof encoder !== 'object' || Array.isArray(encoder)) throw bad('encoder 必须是对象');
  const { family, hwEncoder, preset } = encoder;
  if (typeof family !== 'string' || !family.trim()) throw bad('encoder.family 必须是非空字符串');
  if (deliveryTier === 'master') {
    if (!MASTER_ENCODER_FAMILIES.includes(family)) {
      throw new CompError('contract.proxy-profile-forbidden-for-master',
        `母版交付（deliveryTier=master）禁止使用编码族 ${family}；仅允许 ${MASTER_ENCODER_FAMILIES.join('、')}`,
        '母版终渲请使用 ffmpeg-cpu 或经校验的母版编码族；vpu-proxy 仅可用于 preview/proxy/social 档位');
    }
    if (family === 'ffmpeg-cpu' && hwEncoder !== undefined) {
      throw new CompError('contract.proxy-profile-forbidden-for-master', `母版 ffmpeg-cpu 禁止指定硬件编码器 ${hwEncoder}`);
    }
  } else if (!ALL_ENCODER_FAMILIES.includes(family)) {
    throw bad(`未登记的编码族 ${family}：仅支持 ${ALL_ENCODER_FAMILIES.join('、')}`);
  }
  return Object.freeze({
    deliveryTier, family, compTier: TIER_TO_COMP[deliveryTier],
    isMaster: deliveryTier === 'master', isProxy: PROXY_ENCODER_FAMILIES.includes(family),
    ...(hwEncoder !== undefined ? { hwEncoder } : {}), ...(preset !== undefined ? { preset } : {}),
  });
}

/** 收集 comp-job/0.1 输入中的所有 ArtifactRef 引用。 */
export function collectInputArtifacts(job) {
  const refs = [];
  const inp = job?.inputs ?? {};
  if (inp.lock && typeof inp.lock === 'object' && typeof inp.lock.uri === 'string') refs.push(inp.lock);
  for (const seq of Object.values(inp.frames ?? {})) {
    if (Array.isArray(seq?.artifacts)) refs.push(...seq.artifacts);
    if (Array.isArray(seq?.overlay?.artifacts)) refs.push(...seq.overlay.artifacts);
  }
  if (inp.view?.lut) refs.push(inp.view.lut);
  if (Array.isArray(inp.view?.chainArtifacts)) refs.push(...inp.view.chainArtifacts);
  for (const t of inp.tracks ?? []) if (t?.artifact) refs.push(t.artifact);
  return refs;
}

/** 亲和分组与跨广域网流量护栏：跨亲和域且 hardAffinity=true 时超预算直接 fail-closed 拒收。 */
export function checkLocalityGuard(job, { workerLocalityGroup } = {}) {
  const loc = job?.locality;
  if (!loc || typeof loc !== 'object' || typeof loc.group !== 'string' || !loc.group.trim()) throw bad('comp-job 缺少有效的 locality.group');
  const workerGroup = (typeof workerLocalityGroup === 'string' && workerLocalityGroup.trim())
    ? workerLocalityGroup.trim() : DEFAULT_LOCALITY_GROUP;
  const hardAffinity = loc.hardAffinity !== false;
  const maxWanBytes = loc.maxWanBytes ?? DEFAULT_MAX_WAN_BYTES;
  if (!Number.isInteger(maxWanBytes) || maxWanBytes < 0) throw bad(`locality.maxWanBytes 必须是非负整数，给的是 ${String(maxWanBytes)}`);
  let totalBytes = 0, wanBytes = 0;
  for (const ref of collectInputArtifacts(job)) {
    const b = Number.isInteger(ref?.bytes) && ref.bytes >= 0 ? ref.bytes : 0;
    totalBytes += b;
    const refGroup = (typeof ref?.localityGroup === 'string' && ref.localityGroup.trim()) ? ref.localityGroup.trim() : loc.group;
    if (refGroup !== workerGroup) wanBytes += b;
  }
  const sameLocality = loc.group === workerGroup && wanBytes === 0;
  if (hardAffinity && wanBytes > maxWanBytes) {
    throw new CompError('contract.locality-wan-budget-exceeded',
      `跨亲和域输入字节数 ${wanBytes} 超过上限 ${maxWanBytes}（worker=${workerGroup}，job=${loc.group}）`,
      '请将合成作业调度到与输入产物相同的 localityGroup，或降低跨区输入体积/显式放宽 hardAffinity');
  }
  return Object.freeze({ workerLocalityGroup: workerGroup, jobLocalityGroup: loc.group, hardAffinity, maxWanBytes, totalBytes, wanBytes, sameLocality });
}
