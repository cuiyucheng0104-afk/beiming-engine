// 双轨编码 Profile、母版围栏、执行能力门禁与亲和分组上行流量护栏。
import { HW_ENCODERS } from './encode.mjs';
import { CompError, bad } from './tool.mjs';

export const DELIVERY_TIERS = Object.freeze(['master', 'preview', 'proxy', 'social']);
export const MASTER_ENCODER_FAMILIES = Object.freeze(['ffmpeg-cpu', 'nvenc-verified', 'amf-verified', 'videotoolbox-verified']);
export const PROXY_ENCODER_FAMILIES = Object.freeze(['vpu-proxy']);
export const ALL_ENCODER_FAMILIES = Object.freeze([...MASTER_ENCODER_FAMILIES, ...PROXY_ENCODER_FAMILIES]);
export const PROXY_ALLOWED_TIERS = Object.freeze(['preview', 'proxy', 'social']);
export const DEFAULT_LOCALITY_GROUP = 'local';
export const DEFAULT_MAX_WAN_BYTES = 536870912; // 512 MiB

const TIER_TO_COMP = Object.freeze({ master: 'final', preview: 'preview', proxy: 'preview', social: 'draft' });
const FAMILY_HW_ENCODERS = Object.freeze({
  'nvenc-verified': Object.freeze(['h264_nvenc', 'hevc_nvenc']),
  'amf-verified': Object.freeze(['h264_amf']),
  'videotoolbox-verified': Object.freeze(['h264_videotoolbox', 'hevc_videotoolbox']),
  'vpu-proxy': HW_ENCODERS,
});
const EXIT_BY_PREFIX = Object.freeze([['usage.', 2], ['env.', 3], ['contract.', 4], ['auth.', 4], ['busy.', 5], ['timeout.', 124], ['failure.', 1]]);
const SAFE_SEG_RE = /^(?!\.\.?$)[^/\\:\0]+$/;
const WIN_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function errorExitCode(code) {
  if (typeof code !== 'string') return 1;
  return EXIT_BY_PREFIX.find(([p]) => code.startsWith(p))?.[1] ?? 1;
}

/** 严格单段安全文件名校验：拒绝路径分隔符、..、盘符冒号、空字节、尾随点/空格与 Windows 保留设备名。 */
export function assertSafeSegment(name, label = '文件名') {
  if (typeof name !== 'string' || !name || !SAFE_SEG_RE.test(name) || /[. ]$/.test(name) || WIN_RESERVED_RE.test(name)) {
    throw bad(`${label} 必须是安全的单段名称，给的是 ${JSON.stringify(name)}`);
  }
  return name;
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

/** 校验执行后端真实能力：拒绝未接入的硬件编码组合静默回退 CPU，返回真实生效的 effectiveEncoder。 */
export function resolveExecutionEncoder(profile) {
  const { family, compTier, hwEncoder, preset, isMaster } = profile;
  if (isMaster) {
    if (family !== 'ffmpeg-cpu') {
      throw new CompError('contract.unsupported-option', `当前合成执行器尚未接入母版硬件编码族 ${family}，拒绝静默回退 CPU`);
    }
    if (preset !== undefined && preset !== 'h264-crf14-bt709') {
      throw new CompError('contract.unsupported-option', `母版交付仅支持预设 h264-crf14-bt709，不支持 ${preset}`);
    }
    return Object.freeze({
      mode: 'deliver', compTier: 'final', hwEncoder: undefined,
      effectiveEncoder: Object.freeze({ family: 'ffmpeg-cpu', codec: 'libx264', hwEncoder: null, preset: 'h264-crf14-bt709' }),
    });
  }
  if (family === 'ffmpeg-cpu') {
    if (hwEncoder !== undefined) throw new CompError('contract.unsupported-option', `编码族 ffmpeg-cpu 不接受硬件编码器 ${hwEncoder}`);
    if (preset === undefined || preset === 'h264-crf14-bt709') {
      return Object.freeze({
        mode: 'deliver', compTier, hwEncoder: undefined,
        effectiveEncoder: Object.freeze({ family: 'ffmpeg-cpu', codec: 'libx264', hwEncoder: null, preset: 'h264-crf14-bt709' }),
      });
    }
    if (preset === 'preview') {
      return Object.freeze({
        mode: 'preview', compTier, hwEncoder: undefined,
        effectiveEncoder: Object.freeze({ family: 'ffmpeg-cpu', codec: 'libx264', hwEncoder: null, preset: 'preview' }),
      });
    }
    throw new CompError('contract.unsupported-option', `当前合成执行器不支持编码预设 ${preset}`);
  }
  const allowed = FAMILY_HW_ENCODERS[family] ?? [];
  if (preset !== 'preview' || typeof hwEncoder !== 'string' || !allowed.includes(hwEncoder)) {
    throw new CompError('contract.unsupported-option',
      `编码族 ${family} 仅支持非母版 preview 预设并显式指定受支持的硬件编码器（${allowed.join('、')}），拒绝静默回退 CPU`);
  }
  return Object.freeze({
    mode: 'preview', compTier, hwEncoder,
    effectiveEncoder: Object.freeze({ family, codec: hwEncoder, hwEncoder, preset: 'preview' }),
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

function collectUnmeasuredPaths(job) {
  const unmeasured = [];
  const inp = job?.inputs ?? {};
  for (const [shotId, seq] of Object.entries(inp.frames ?? {})) {
    if (!(Array.isArray(seq?.artifacts) && seq.artifacts.length > 0)) unmeasured.push(`inputs.frames.${shotId}.pattern`);
    if (seq?.overlay && !(Array.isArray(seq.overlay.artifacts) && seq.overlay.artifacts.length > 0)) {
      unmeasured.push(`inputs.frames.${shotId}.overlay.pattern`);
    }
  }
  if (inp.view?.chainDir && !(Array.isArray(inp.view.chainArtifacts) && inp.view.chainArtifacts.length > 0)) {
    unmeasured.push('inputs.view.chainDir');
  }
  return unmeasured;
}

/** 亲和分组与跨广域网流量护栏：跨亲和域且 hardAffinity=true 时超预算或存在未核算裸路径直接 fail-closed 拒收。 */
export function checkLocalityGuard(job, { workerLocalityGroup } = {}) {
  const loc = job?.locality;
  if (!loc || typeof loc !== 'object' || typeof loc.group !== 'string' || !loc.group.trim()) throw bad('comp-job 缺少有效的 locality.group');
  const jobGroup = loc.group.trim();
  const workerGroup = (typeof workerLocalityGroup === 'string' && workerLocalityGroup.trim())
    ? workerLocalityGroup.trim() : DEFAULT_LOCALITY_GROUP;
  const hardAffinity = loc.hardAffinity !== false;
  const maxWanBytes = loc.maxWanBytes ?? DEFAULT_MAX_WAN_BYTES;
  if (!Number.isSafeInteger(maxWanBytes) || maxWanBytes < 0) throw bad(`locality.maxWanBytes 必须是非负安全整数，给的是 ${String(maxWanBytes)}`);
  let totalBytes = 0, wanBytes = 0;
  for (const ref of collectInputArtifacts(job)) {
    if (!Number.isSafeInteger(ref?.bytes) || ref.bytes < 0) throw bad(`ArtifactRef.bytes 必须是非负安全整数，给的是 ${String(ref?.bytes)}`);
    totalBytes += ref.bytes;
    const refGroup = (typeof ref?.localityGroup === 'string' && ref.localityGroup.trim()) ? ref.localityGroup.trim() : jobGroup;
    if (refGroup !== workerGroup) wanBytes += ref.bytes;
  }
  const unmeasured = collectUnmeasuredPaths(job);
  if (hardAffinity && jobGroup !== workerGroup && unmeasured.length > 0) {
    throw new CompError('contract.locality-wan-budget-exceeded',
      `跨亲和域硬亲和模式禁止未声明字节数的裸路径输入（${unmeasured.join('、')}；worker=${workerGroup}，job=${jobGroup}）`);
  }
  const sameLocality = jobGroup === workerGroup && wanBytes === 0;
  if (hardAffinity && wanBytes > maxWanBytes) {
    throw new CompError('contract.locality-wan-budget-exceeded',
      `跨亲和域输入字节数 ${wanBytes} 超过上限 ${maxWanBytes}（worker=${workerGroup}，job=${jobGroup}）`,
      '请将合成作业调度到与输入产物相同的 localityGroup，或降低跨区输入体积/显式放宽 hardAffinity');
  }
  return Object.freeze({ workerLocalityGroup: workerGroup, jobLocalityGroup: jobGroup, hardAffinity, maxWanBytes, totalBytes, wanBytes, sameLocality });
}
