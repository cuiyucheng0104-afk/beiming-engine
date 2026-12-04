// 帧源组件对外的统一出口：执行器注册表（内建帧源与进程外外部帧源插件的驱动）和执行器摘要的算法。
// 别的组件要帧源时从这里拿驱动（createBuiltinRegistry().get(name)），不直接 import sources/three、blender、core 下的模块。
export {
  createBuiltinRegistry, createExecutorRegistry, createIpcSourceDriver, executorDigestOf, isValidExecutorDigest, isValidSourceName, planExtRender,
} from './registry.mjs';
export { computeCoreExecutorDigest } from './core/caps.mjs';
export { DEFAULT_STOP_TIMEOUT_MS } from '../host/page/host.mjs';
