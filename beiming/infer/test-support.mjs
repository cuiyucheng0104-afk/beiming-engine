// 推理层测试共用的本地模拟端点与样本：node:http 监听 127.0.0.1 的临时端口，按请求记流水，不连外网，也不用 FFmpeg。
import { createServer } from 'node:http';

export const digest = (char) => `sha256:${char.repeat(64)}`;

/** 一个结构合法的推理作业（llm-plan），按需覆盖字段。 */
export const makeJob = (overrides = {}) => ({
  format: 'infer-job/0.1',
  task: 'llm-plan',
  model: { id: 'unit-test-model', digest: digest('a') },
  determinism: 'tolerance',
  params: { messages: [{ role: 'user', content: '你好' }], max_tokens: 64 },
  budget: { maxWallMs: 5000 },
  ...overrides,
});

/** 起一个模拟端点：handler(record, res) 按请求回包；record 是 { method, url, headers, body }。返回 { baseUrl, port, requests, close }。 */
export async function listen(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const record = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    requests.push(record);
    try {
      await handler(record, res);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error?.stack ?? error));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

export const sendJson = (res, status, value) => {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(body.length) });
  res.end(body);
};
export const sendRaw = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-length': String(body.length), ...headers });
  res.end(body);
};

/** 一个已经关掉的端口：连上去必然 ECONNREFUSED。 */
export async function closedPort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** 合成一个最小 WAV：PCM 16 位，data 块按样本数填零，时长 = seconds 秒。 */
export function makeWav({ sampleRate = 24000, channels = 1, seconds = 0.5 } = {}) {
  const dataBytes = Math.round(sampleRate * seconds) * channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}
