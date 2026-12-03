// 合成编码作业契约（comp-job/0.1）的判定函数：每条不变量一个，照 CONTRACT.md 第 4 节写。
const MASTER_FAMILIES = new Set(['ffmpeg-cpu', 'nvenc-verified', 'amf-verified', 'videotoolbox-verified']);
const ALL_FAMILIES = new Set([...MASTER_FAMILIES, 'vpu-proxy']);
const CAS_RE = /^cas:\/\/sha256\/([0-9a-f]{64})$/;

const on = (fn) => (obj) => (obj?.format === 'comp-job/0.1' ? fn(obj) : []);

function walkArtifacts(job) {
  const out = [];
  const inp = job.inputs ?? {};
  if (inp.lock && typeof inp.lock.uri === 'string') out.push(['inputs.lock', inp.lock]);
  for (const [shotId, seq] of Object.entries(inp.frames ?? {})) {
    (seq?.artifacts ?? []).forEach((ref, i) => out.push([`inputs.frames.${shotId}.artifacts[${i}]`, ref]));
    (seq?.overlay?.artifacts ?? []).forEach((ref, i) => out.push([`inputs.frames.${shotId}.overlay.artifacts[${i}]`, ref]));
  }
  if (inp.view?.lut) out.push(['inputs.view.lut', inp.view.lut]);
  (inp.view?.chainArtifacts ?? []).forEach((ref, i) => out.push([`inputs.view.chainArtifacts[${i}]`, ref]));
  (inp.tracks ?? []).forEach((t, i) => { if (t?.artifact) out.push([`inputs.tracks[${i}].artifact`, t.artifact]); });
  return out;
}

const checks = {
  CJ1: on((job) => {
    const tier = job.deliveryTier;
    const family = job.encoder?.family;
    if (tier === 'master') {
      return MASTER_FAMILIES.has(family) ? [] : [`母版交付禁止使用编码族 ${family}`];
    }
    return ALL_FAMILIES.has(family) ? [] : [`未登记的编码族 ${family}`];
  }),

  CJ2: on((job) => (
    job.deliveryTier === 'master' && job.encoder?.family === 'ffmpeg-cpu' && job.encoder?.hwEncoder !== undefined
      ? [`母版 ffmpeg-cpu 不得指定硬件编码器 ${job.encoder.hwEncoder}`]
      : []
  )),

  CJ3: on((job) => {
    const issues = [];
    const frames = job.inputs?.frames ?? {};
    const declared = new Set();
    for (const shot of job.inputs?.film?.shots ?? []) {
      declared.add(shot.id);
      const seq = frames[shot.id];
      if (!seq) {
        issues.push(`inputs.frames 缺少镜头 ${shot.id}`);
        continue;
      }
      if (Array.isArray(seq.artifacts)) {
        const expected = shot.out - shot.in;
        if (seq.artifacts.length !== expected) {
          issues.push(`镜头 ${shot.id} 的 artifacts 长度是 ${seq.artifacts.length}，应为 ${expected}`);
        }
      }
    }
    for (const key of Object.keys(frames)) {
      if (!declared.has(key)) issues.push(`inputs.frames 包含未在 film.shots 声明的额外镜头 ${key}`);
    }
    return issues;
  }),

  CJ4: on((job) => {
    const issues = [];
    for (const [where, ref] of walkArtifacts(job)) {
      const m = CAS_RE.exec(ref?.uri ?? '');
      if (m && ref.sha256 !== undefined && ref.sha256 !== m[1]) {
        issues.push(`${where} 的 cas uri 摘要 ${m[1]} 与 sha256 字段 ${ref.sha256} 不一致`);
      }
    }
    return issues;
  }),

  CJ5: on((job) => {
    const issues = [];
    for (const [shotId, seq] of Object.entries(job.inputs?.frames ?? {})) {
      const hasPattern = typeof seq?.pattern === 'string' && seq.pattern.length > 0;
      const hasArtifacts = Array.isArray(seq?.artifacts) && seq.artifacts.length > 0;
      if (!hasPattern && !hasArtifacts) {
        issues.push(`镜头 ${shotId} 必须提供 pattern 或非空 artifacts`);
      }
    }
    return issues;
  }),
};

export { checks };
