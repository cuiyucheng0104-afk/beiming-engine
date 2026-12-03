// OpenAI 兼容端点的推理适配器：llm-plan 与 vlm-qa 走 /v1/chat/completions，audio-tts 走 /v1/audio/speech。
// 一次 run 受作业的 budget.maxWallMs 与调用方 signal 约束；产出是内存里的字节，物化进 CAS 由 beiming/infer/index.mjs 做。
import { badValue, unreachable } from '../errors.mjs';
import { checkBaseUrl, jsonHeaders, parseJson, request, withBudget } from '../transport.mjs';

const TASKS = Object.freeze(['llm-plan', 'vlm-qa', 'audio-tts']);
export const OPENAI_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

// 图片魔数判 MIME：输入引用没写 mime 时按内容判
function sniffImage(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  return null;
}

// 按 RIFF/WAVE 头算时长：data 块字节数除以 fmt 块的 byteRate；不是 RIFF/WAVE 或缺块就当协议不符。
export function wavSeconds(bytes) {
  const bad = () => { throw unreachable('audio/speech 回的不是带 fmt 与 data 块的 RIFF/WAVE 音频。'); };
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') bad();
  let byteRate = 0;
  let dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'fmt ' && size >= 16) {
      if (offset + 20 > bytes.length) bad();
      byteRate = bytes.readUInt32LE(offset + 16);
    }
    if (id === 'data') dataBytes = Math.min(size, bytes.length - offset - 8);
    offset += 8 + size + (size % 2);
  }
  if (!byteRate || !dataBytes) bad();
  return dataBytes / byteRate;
}

// 消息里的 { type: 'input_ref', role } 部件换成 data URL 的 image_url，引用作业 inputs 里同 role 的那份；其余部件原样。
async function resolveMessages(messages, job, readInput) {
  const byRole = new Map((job.inputs ?? []).map((input) => [input.role, input]));
  const state = { images: 0 };
  const resolveContent = async (content) => {
    if (content === undefined || content === null || typeof content === 'string') return content;
    if (!Array.isArray(content)) throw badValue('params.messages[].content 必须是字符串或部件数组。');
    const parts = [];
    for (const part of content) {
      if (!part || typeof part !== 'object') throw badValue('params.messages[].content 的部件必须是对象。');
      if (part.type !== 'input_ref') {
        parts.push(part);
        continue;
      }
      const input = byRole.get(part.role);
      if (!input) throw badValue(`消息引用了作业 inputs 里没有的 role：${String(part.role)}。`);
      const bytes = Buffer.from(await readInput(input.ref));
      const mime = input.ref.mime ?? sniffImage(bytes) ?? 'application/octet-stream';
      parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` } });
      state.images += 1;
    }
    return parts;
  };
  const resolved = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || typeof message.role !== 'string' || message.role === '') throw badValue('params.messages 每项必须是 { role, content }。');
    resolved.push({ ...message, content: await resolveContent(message.content) });
  }
  return { messages: resolved, images: state.images };
}

async function chat(adapter, job, { signal, readInput }) {
  const { messages: raw, ...rest } = job.params;
  if (!Array.isArray(raw) || raw.length === 0) throw badValue(`${job.task} 的 params.messages 必须是非空消息数组。`);
  const { messages, images } = await resolveMessages(raw, job, readInput);
  if (job.task === 'vlm-qa' && images === 0) throw badValue('vlm-qa 的 params.messages 里至少要有一个 { type: "input_ref", role } 部件引用一张图。');
  // 模型、消息与流式由适配器定死：model 取作业的 model.id，不流式（要一次拿到完整正文与用量）
  const body = JSON.stringify({ ...rest, model: job.model.id, messages, stream: false, ...(job.seed !== undefined && { seed: job.seed }) });
  const { bytes } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/chat/completions`, { method: 'POST', headers: adapter.headers, body, signal, maxBytes: adapter.maxResponseBytes, what: 'chat/completions' });
  const reply = parseJson(bytes, 'chat/completions');
  const choice = reply?.choices?.[0];
  const total = reply?.usage?.total_tokens;
  if (typeof choice?.message?.content !== 'string' || typeof total !== 'number' || !Number.isFinite(total) || total < 0) {
    throw unreachable('chat/completions 的响应缺 choices[0].message.content（字符串）或 usage.total_tokens（非负数）。');
  }
  return {
    outputs: [{ role: 'text', bytes: Buffer.from(choice.message.content, 'utf8'), mime: 'text/plain' }],
    usage: { unit: 'token', quantity: total, cacheHit: false },
    detail: { finishReason: choice.finish_reason ?? null, reportedUsage: reply.usage ?? null, model: reply.model ?? null },
  };
}

async function speech(adapter, job, { signal }) {
  const { input, voice, response_format: format = 'wav', ...rest } = job.params;
  if (typeof input !== 'string' || input.trim() === '') throw badValue('audio-tts 的 params.input 必须是非空文本。');
  if (typeof voice !== 'string' || voice === '') throw badValue('audio-tts 的 params.voice 必须是非空字符串。');
  if (format !== 'wav') throw badValue('audio-tts 本版只支持 params.response_format 为 wav（时长按 WAV 头量）。');
  const body = JSON.stringify({ ...rest, model: job.model.id, input, voice, response_format: 'wav' });
  const { bytes, headers } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/audio/speech`, { method: 'POST', headers: adapter.headers, body, signal, maxBytes: adapter.maxResponseBytes, what: 'audio/speech' });
  const seconds = wavSeconds(bytes);
  return {
    outputs: [{ role: 'speech', bytes, mime: 'audio/wav' }],
    usage: { unit: 'audio-sec', quantity: seconds, cacheHit: false },
    detail: { contentType: headers.get('content-type') },
  };
}

/**
 * OpenAI 兼容适配器：baseUrl 形如 https://<主机>[:<端口>]（不带 /v1），apiKey 可省（本地端点常不校验）。
 * 返回 { id, tasks, accelClass, driverFingerprint, run(job, { signal, readInput }) }；run 解析为 { outputs: [{ role, bytes, mime }], usage: { unit, quantity, cacheHit: false }, detail }。
 */
export function createOpenAiAdapter({ baseUrl, apiKey, accelClass = 'remote-openai', driverFingerprint = 'openai-compat', maxResponseBytes = OPENAI_MAX_RESPONSE_BYTES, fetchImpl = globalThis.fetch } = {}) {
  const adapter = { baseUrl: checkBaseUrl(baseUrl), headers: jsonHeaders(apiKey), fetchImpl, maxResponseBytes };
  if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey === '')) throw badValue('apiKey 必须是非空字符串。');
  for (const [name, value] of [['accelClass', accelClass], ['driverFingerprint', driverFingerprint]]) {
    if (typeof value !== 'string' || value === '') throw badValue(`${name} 必须是非空字符串。`);
  }
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1) throw badValue('maxResponseBytes 必须是正安全整数。');
  if (typeof fetchImpl !== 'function') throw badValue('fetchImpl 必须是函数。');
  return Object.freeze({
    id: 'openai',
    tasks: TASKS,
    accelClass,
    driverFingerprint,
    async run(job, { signal, readInput } = {}) {
      if (!TASKS.includes(job.task)) throw badValue(`适配器 openai 不执行 ${job.task}。`);
      return withBudget(job.budget.maxWallMs, signal, (combined) => (job.task === 'audio-tts' ? speech(adapter, job, { signal: combined }) : chat(adapter, job, { signal: combined, readInput })));
    },
  });
}
