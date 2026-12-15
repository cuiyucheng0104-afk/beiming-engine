// 零外部依赖的公开卡校验核心：泄露门禁 + card.schema.json 结构校验 + CF1–CF12 契约不变量。
// 独立风格卡自测与内容包取用直接引用本模块，无需安装 ajv / yaml。
import { checks } from '../kernel/contracts/card-file/check.mjs';
import schema from '../kernel/contracts/card-file/schema/card.schema.json' with { type: 'json' };
import predicates from '../kernel/contracts/predicates/predicates.json' with { type: 'json' };
import source from '../kernel/contracts/source/source.json' with { type: 'json' };
import { scanCardLeaks } from './scan-card-leaks.mjs';

export { scanCardLeaks };

const defaultRegistries = { predicates, source };
const KNOWN_KEYWORDS = new Set([
  '$schema', '$id', 'title', 'description',
  'type', 'const', 'enum', 'pattern', 'minLength', 'minimum',
  'required', 'properties', 'propertyNames', 'additionalProperties',
  'items', 'minItems', 'maxItems', 'uniqueItems',
  'allOf', 'if', 'then',
]);
const regexCache = new Map();
const getRegex = (pat) => {
  let re = regexCache.get(pat);
  if (!re) { re = new RegExp(pat, 'u'); regexCache.set(pat, re); }
  return re;
};
const escapePtr = (key) => String(key).replaceAll('~', '~0').replaceAll('/', '~1');
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const stableKey = (v) => {
  if (Array.isArray(v)) return `[${v.map(stableKey).join(',')}]`;
  if (isPlainObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableKey(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};

// 加载时检查 schema 关键字都在支持集合内，避免后续新增未实现的关键字被静默放行。
function assertSupportedSchema(node) {
  if (!isPlainObject(node)) return;
  for (const [k, v] of Object.entries(node)) {
    if (!KNOWN_KEYWORDS.has(k)) throw new Error(`validate-card-core 不支持的 schema 关键字：${k}`);
    if (k === 'properties' && isPlainObject(v)) Object.values(v).forEach(assertSupportedSchema);
    else if (k === 'allOf' && Array.isArray(v)) v.forEach(assertSupportedSchema);
    else if ((k === 'additionalProperties' || k === 'items' || k === 'propertyNames' || k === 'if' || k === 'then') && isPlainObject(v)) {
      assertSupportedSchema(v);
    }
  }
}
assertSupportedSchema(schema);

function matchesType(val, type) {
  switch (type) {
    case 'object': return isPlainObject(val);
    case 'array': return Array.isArray(val);
    case 'string': return typeof val === 'string';
    case 'number': return typeof val === 'number' && Number.isFinite(val);
    case 'integer': return typeof val === 'number' && Number.isInteger(val);
    case 'boolean': return typeof val === 'boolean';
    default: return false;
  }
}

function validateNode(val, sub, ptr, errors) {
  if (!isPlainObject(sub)) return;
  const at = ptr || '/';
  if (sub.type !== undefined && !matchesType(val, sub.type)) {
    errors.push(`${at} must be ${sub.type}`);
    return;
  }
  if (Object.hasOwn(sub, 'const') && stableKey(val) !== stableKey(sub.const)) {
    errors.push(`${at} must be equal to constant ${JSON.stringify(sub.const)}`);
  }
  if (Array.isArray(sub.enum) && !sub.enum.some((c) => stableKey(val) === stableKey(c))) {
    errors.push(`${at} must be equal to one of the allowed values`);
  }
  if (typeof val === 'string') {
    if (sub.minLength !== undefined && [...val].length < sub.minLength) {
      errors.push(`${at} must NOT have fewer than ${sub.minLength} characters`);
    }
    if (sub.pattern !== undefined && !getRegex(sub.pattern).test(val)) {
      errors.push(`${at} must match pattern "${sub.pattern}"`);
    }
  }
  if (typeof val === 'number') {
    if (sub.minimum !== undefined && val < sub.minimum) {
      errors.push(`${at} must be >= ${sub.minimum}`);
    }
  }
  if (Array.isArray(val)) {
    if (sub.minItems !== undefined && val.length < sub.minItems) {
      errors.push(`${at} must NOT have fewer than ${sub.minItems} items`);
    }
    if (sub.maxItems !== undefined && val.length > sub.maxItems) {
      errors.push(`${at} must NOT have more than ${sub.maxItems} items`);
    }
    if (sub.uniqueItems) {
      const seen = new Set();
      for (const item of val) {
        const k = stableKey(item);
        if (seen.has(k)) { errors.push(`${at} must NOT have duplicate items`); break; }
        seen.add(k);
      }
    }
    if (isPlainObject(sub.items)) {
      for (let i = 0; i < val.length; i++) validateNode(val[i], sub.items, `${ptr}/${i}`, errors);
    }
  }
  if (isPlainObject(val)) {
    if (Array.isArray(sub.required)) {
      for (const req of sub.required) {
        if (!Object.hasOwn(val, req)) errors.push(`${at} must have required property '${req}'`);
      }
    }
    const props = isPlainObject(sub.properties) ? sub.properties : null;
    for (const key of Object.keys(val)) {
      const childPtr = `${ptr}/${escapePtr(key)}`;
      if (isPlainObject(sub.propertyNames)) validateNode(key, sub.propertyNames, childPtr, errors);
      if (props && Object.hasOwn(props, key)) {
        validateNode(val[key], props[key], childPtr, errors);
      } else if (sub.additionalProperties === false) {
        errors.push(`${at} must NOT have additional properties (${key})`);
      } else if (isPlainObject(sub.additionalProperties)) {
        validateNode(val[key], sub.additionalProperties, childPtr, errors);
      }
    }
  }
  if (Array.isArray(sub.allOf)) {
    for (const branch of sub.allOf) validateNode(val, branch, ptr, errors);
  }
  if (isPlainObject(sub.if) && isPlainObject(sub.then)) {
    const probe = [];
    validateNode(val, sub.if, ptr, probe);
    if (probe.length === 0) validateNode(val, sub.then, ptr, errors);
  }
}

export function validateCardSchema(cardObj) {
  const errors = [];
  validateNode(cardObj, schema, '', errors);
  return errors;
}

/** 公开卡先过泄露门禁，再查结构和 CF 不变量。 */
export function validateCard(cardObj, { registries = defaultRegistries } = {}) {
  const leaks = scanCardLeaks(cardObj);
  const result = { ok: false, schemaErrors: [], violations: {}, leaks };
  if (leaks.length) return result;
  const schemaErrors = validateCardSchema(cardObj);
  if (schemaErrors.length) {
    result.schemaErrors = schemaErrors;
    return result;
  }
  for (const [id, check] of Object.entries(checks)) {
    const problems = check(cardObj, { registries, schema: null });
    if (problems.length) result.violations[id] = problems;
  }
  result.ok = Object.keys(result.violations).length === 0;
  return result;
}
