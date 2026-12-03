// 推理层的错误：带仓库登记过的错误码（beiming/kernel/contracts/errors/errors.json），hint 给调用方下一步。
// 调用方主动取消不登记错误码，走标准 AbortError（name 为 AbortError、code 为 infer.canceled），原始原因挂在 cause 上。
export class InferError extends Error {
  constructor(code, message, { hint = '', cause } = {}) {
    super(message, { cause });
    this.name = 'InferError';
    this.code = code;
    this.hint = hint;
  }
}

export const badValue = (message, hint = '') => new InferError('contract.bad-value', message, { hint });
export const unreachable = (message, hint = '') => new InferError('env.infer-backend-unreachable', message, { hint });
export const digestMismatch = (message, hint = '') => new InferError('contract.infer-digest-mismatch', message, { hint });

// 把合成的中止信号翻成错误：预算先到是 timeout.budget，否则是调用方中止（AbortError，控制流约定，不是登记过的错误码）。
export function abortError(signal, budgetSignal) {
  if (budgetSignal.aborted) {
    return new InferError('timeout.budget', '推理用完了 budget.maxWallMs 声明的墙钟预算。', { hint: '加大 budget.maxWallMs，或换更快的模型。' });
  }
  const error = new Error('推理被调用方中止。', { cause: signal.reason });
  error.name = 'AbortError';
  error.code = 'infer.canceled';
  return error;
}
