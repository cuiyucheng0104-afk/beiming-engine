// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: MIT
//! 北冥：材质节点图编译器。把一个材质的节点图编成一段 WGSL（一个函数体），内核按材质号调它，改出材质输入值
//! （shader.wgsl 的 `ShaderInputs`）。节点怎么编全在能力表 `../../node-caps.json` 里：每种节点的选项、输入、输出与
//! 调哪个 WGSL 函数（`../../shaders/svm.wgsl`，照 Cycles 移植）。这里只做读入、校验、定次序、换类型、填模板。
//!
//! 节点图的表示（场景包契约 3.5「节点图」，材质上的可选字段 `graph`）：
//! ```json
//! { "nodes": [ { "id": "n", "type": "math", "operation": "multiply_add", "clamp": false,
//!                "inputs": { "a": { "node": "m", "output": "result" }, "b": 0.14, "c": 0.26 } } ],
//!   "outputs": { "roughness": { "node": "n", "output": "value" } } }
//! ```
//! 节点的选项与输入必须写全（不靠缺省值）；输入是常数（浮点写数，颜色与向量写三个数）或连线。`outputs` 的键是材质参数名。
//!
//! 确定性：同一张图编出来的文本逐字节相同，并且与节点在数组里的次序、节点的 `id` 起什么名字无关。次序只由输出
//! （按名字排）与每个节点的输入（按名字排）决定：从输出出发深度优先，先输入后自己。变量按这个次序编号。
//! 没连到任何输出的节点不进代码，但照样校验：图里出现不支持的节点就报错，不看它有没有连上。
//!
//! 报错：表里没有的节点类型 `contract.unknown-node`；表里登记为不支持的节点、选项取值、输出 `contract.unsupported-input`；
//! 结构不对 `contract.bad-value` 或 `contract.unknown-key`。说明里写材质名与节点的 `id`。
//!
//! 凹凸（照 Cycles 建图时的做法）：凹凸节点的高度要在着色点与偏一点的两处（`NODE_BUMP_OFFSET_DX`、`_DY`）各算一遍。能力表里
//! 标了 `position` 的节点（坐标节点）的值随偏移变，它的 emit 里 `{bump_offset}`、`{bump_filter_width}` 换成这一遍的偏移与
//! 凹凸节点的滤波宽度；连到这种节点上的节点跟着各算一遍，别的节点三遍共用一个变量。凹凸节点的 `bump` 写着哪个输入是高度
//! （emit 里 `{高度}`、`{高度_dx}`、`{高度_dy}` 是三遍的值）、哪个输入是滤波宽度（只收常数）。高度里又接凹凸的不支持。

use crate::pack::{PackError, BAD_VALUE, UNKNOWN_KEY, UNKNOWN_NODE, UNSUPPORTED};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// 能力表原文（`beiming/sources/core/node-caps.json`）。
pub const CAPS: &str = include_str!("../../node-caps.json");

type R<T> = Result<T, PackError>;

fn fail(code: &'static str, at: &str, message: impl Into<String>) -> PackError {
    PackError { code, at: at.to_string(), message: message.into() }
}

/// 一个输入：常数或连线。
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Float(f64),
    Vec3([f64; 3]),
    Link { node: String, output: String },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub id: String,
    pub kind: String,
    /// 节点对象里除 `id`、`type`、`inputs` 之外的键。
    pub options: BTreeMap<String, Value>,
    pub inputs: BTreeMap<String, Input>,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub outputs: BTreeMap<String, Input>,
}

fn object<'a>(v: &'a Value, at: &str) -> R<&'a Map<String, Value>> {
    v.as_object().ok_or_else(|| fail(BAD_VALUE, at, "必须是对象"))
}

fn text(v: Option<&Value>, at: &str) -> R<String> {
    match v.and_then(Value::as_str) {
        Some(s) if !s.is_empty() => Ok(s.to_string()),
        _ => Err(fail(BAD_VALUE, at, "必须是不空的字符串")),
    }
}

fn input(v: &Value, at: &str) -> R<Input> {
    let num = |x: &Value, at: &str| x.as_f64().filter(|f| (*f as f32).is_finite()).ok_or_else(|| fail(BAD_VALUE, at, "必须是有限的数"));
    match v {
        Value::Number(_) => Ok(Input::Float(num(v, at)?)),
        Value::Array(a) if a.len() == 3 => Ok(Input::Vec3([num(&a[0], at)?, num(&a[1], at)?, num(&a[2], at)?])),
        Value::Object(o) => {
            if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "node" | "output")) {
                return Err(fail(UNKNOWN_KEY, &format!("{at}.{k}"), "连线只有 node 与 output 两个键"));
            }
            Ok(Input::Link { node: text(o.get("node"), &format!("{at}.node"))?, output: text(o.get("output"), &format!("{at}.output"))? })
        }
        _ => Err(fail(BAD_VALUE, at, "输入必须是一个数、三个数的数组，或 { node, output } 连线")),
    }
}

impl Graph {
    /// 读一张节点图：只查结构，不查节点类型（那是 `compile` 的事）。`at` 是这张图在包里的路径。
    pub fn parse(v: &Value, at: &str) -> R<Graph> {
        let o = object(v, at)?;
        if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "nodes" | "outputs")) {
            return Err(fail(UNKNOWN_KEY, &format!("{at}.{k}"), "节点图只有 nodes 与 outputs 两个键"));
        }
        let mut g = Graph::default();
        let nodes = o.get("nodes").and_then(Value::as_array).ok_or_else(|| fail(BAD_VALUE, &format!("{at}.nodes"), "必须是数组"))?;
        for (i, n) in nodes.iter().enumerate() {
            let nat = format!("{at}.nodes[{i}]");
            let n = object(n, &nat)?;
            let mut node = Node { id: text(n.get("id"), &format!("{nat}.id"))?, kind: text(n.get("type"), &format!("{nat}.type"))?, options: BTreeMap::new(), inputs: BTreeMap::new() };
            if !n.contains_key("inputs") {
                return Err(fail(BAD_VALUE, &format!("{nat}.inputs"), "必须有 inputs（没有输入的节点写空对象）"));
            }
            for (k, v) in n {
                match k.as_str() {
                    "id" | "type" => {}
                    "inputs" => {
                        for (name, v) in object(v, &format!("{nat}.inputs"))? {
                            node.inputs.insert(name.clone(), input(v, &format!("{nat}.inputs.{name}"))?);
                        }
                    }
                    _ => {
                        node.options.insert(k.clone(), v.clone());
                    }
                }
            }
            if g.nodes.iter().any(|m| m.id == node.id) {
                return Err(fail(BAD_VALUE, &format!("{nat}.id"), format!("节点 id {:?} 重复", node.id)));
            }
            g.nodes.push(node);
        }
        let outs = o.get("outputs").ok_or_else(|| fail(BAD_VALUE, &format!("{at}.outputs"), "必须有 outputs"))?;
        for (name, v) in object(outs, &format!("{at}.outputs"))? {
            let oat = format!("{at}.outputs.{name}");
            match input(v, &oat)? {
                l @ Input::Link { .. } => g.outputs.insert(name.clone(), l),
                _ => return Err(fail(BAD_VALUE, &oat, "输出必须是连线；常数写在材质参数里")),
            };
        }
        if g.outputs.is_empty() {
            return Err(fail(BAD_VALUE, &format!("{at}.outputs"), "至少接一个输出"));
        }
        Ok(g)
    }
}

/// 一遍求值的凹凸偏移：0 是着色点本身（`NODE_BUMP_OFFSET_CENTER`），1、2 是偏 dx、dy，带凹凸节点滤波宽度的字面量。
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Pass {
    offset: u32,
    filter_width: String,
}

impl Pass {
    fn center() -> Pass {
        Pass { offset: 0, filter_width: lit(0.0) }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Ty {
    Float,
    Vector,
    Color,
}

fn ty(v: &Value) -> Ty {
    match v.as_str() {
        Some("float") => Ty::Float,
        Some("vector") => Ty::Vector,
        Some("color") => Ty::Color,
        other => panic!("能力表里的类型 {other:?} 不认识"),
    }
}

/// f32 的字面量：最短的、读回来是同一个数的十进制写法。
fn lit(x: f64) -> String {
    let s = format!("{:?}", x as f32);
    if s.starts_with('-') { format!("({s})") } else { s }
}

/// 色带的色标（选项写法 `elements`，个数是 n）：每项 `{ position, color }`，位置在 0 到 1 之间、从小到大，颜色三个数。
/// 填进模板的是「位置, 颜色, 位置, 颜色……」。
fn elements(v: &Value, n: usize, at: &str) -> R<String> {
    let a = v.as_array().ok_or_else(|| fail(BAD_VALUE, at, "必须是数组"))?;
    if a.len() != n {
        return Err(fail(UNSUPPORTED, at, format!("{} 个色标核心还不支持，只支持正好 {n} 个", a.len())));
    }
    let mut parts = vec![];
    let mut last = 0.0;
    for (k, e) in a.iter().enumerate() {
        let eat = format!("{at}[{k}]");
        let o = object(e, &eat)?;
        if let Some(key) = o.keys().find(|k| !matches!(k.as_str(), "position" | "color")) {
            return Err(fail(UNKNOWN_KEY, &format!("{eat}.{key}"), "色标只有 position 与 color 两个键"));
        }
        let p = o.get("position").and_then(Value::as_f64).filter(|p| (last..=1.0).contains(p)).ok_or_else(|| fail(BAD_VALUE, &format!("{eat}.position"), "必须是 0 到 1 之间、不小于前一个色标的数"))?;
        let Ok(Input::Vec3(c)) = o.get("color").ok_or_else(|| fail(BAD_VALUE, &format!("{eat}.color"), "必须有 color")).and_then(|c| input(c, &format!("{eat}.color"))) else {
            return Err(fail(BAD_VALUE, &format!("{eat}.color"), "必须是三个数"));
        };
        last = p;
        parts.push(format!("{}, vec3f({}, {}, {})", lit(p), lit(c[0]), lit(c[1]), lit(c[2])));
    }
    Ok(parts.join(", "))
}

/// 把 `from` 类型的表达式换成 `to` 类型，照 Cycles 连线时自动插的转换节点（kernel/svm/convert.h）：浮点到向量或颜色
/// 是三个分量都取它；颜色到浮点取亮度；向量到浮点取三个分量的平均；颜色与向量互换不动。
fn convert(expr: String, from: Ty, to: Ty) -> String {
    match (from, to) {
        (Ty::Float, Ty::Vector | Ty::Color) => format!("vec3f({expr})"),
        (Ty::Color, Ty::Float) => format!("svm_convert_color_to_float({expr})"),
        (Ty::Vector, Ty::Float) => format!("average({expr})"),
        _ => expr,
    }
}

/// 材质输入值的哪个字段、怎么夹：照 Cycles 的原理化 BSDF 读输入时的做法（kernel/svm/closure.h 的 svm_node_closure_bsdf：
/// 金属度与粗糙度 saturatef，法线 safe_normalize_fallback 到着色法线；底色不小于 0 是 `ShaderInputs` 的约定）。
fn assign(output: &str, expr: &str) -> String {
    match output {
        "baseColor" => format!("o.base_color = max({expr}, vec3f(0.0));"),
        "metallic" => format!("o.metallic = min(max({expr}, 0.0), 1.0);"),
        "roughness" => format!("o.roughness = min(max({expr}, 0.0), 1.0);"),
        "normal" => format!("o.N = safe_normalize_fallback({expr}, (*sd).N);"),
        other => panic!("能力表里登记为支持的输出 {other} 没有写法"),
    }
}

struct Compiler<'a> {
    caps: &'a Map<String, Value>,
    graph: &'a Graph,
    material: &'a str,
    at: &'a str,
    /// 每个节点校验过的选项，换成了模板里要填的文本。
    options: Vec<BTreeMap<String, String>>,
    /// （节点下标，输出名，哪一遍）→ 变量名；正在求值的是 None（用来查环）。
    done: BTreeMap<(usize, String, Pass), Option<String>>,
    /// 每个节点的值随不随凹凸偏移变（标了 `position` 的节点与连到它上面的节点）；None 是还没算。
    moves: Vec<Option<bool>>,
    lines: Vec<String>,
}

impl<'a> Compiler<'a> {
    fn spec(&self, i: usize) -> &'a Map<String, Value> {
        self.caps[&self.graph.nodes[i].kind].as_object().expect("能力表的节点是对象")
    }

    fn who(&self, i: usize) -> String {
        let n = &self.graph.nodes[i];
        format!("材质 {} 的节点 {}（{}）", self.material, n.id, n.kind)
    }

    /// 校验第 i 个节点的类型、选项、输入的名字与常数的类型；选项换成模板文本。
    fn check(&mut self, i: usize) -> R<()> {
        let (graph, caps) = (self.graph, self.caps);
        let n = &graph.nodes[i];
        let nat = format!("{}.nodes[{i}]", self.at);
        let Some(spec) = caps.get(&n.kind).and_then(Value::as_object) else {
            return Err(fail(UNKNOWN_NODE, &format!("{nat}.type"), format!("{} 不在节点能力表里", self.who(i))));
        };
        if spec["status"] != "supported" {
            return Err(fail(UNSUPPORTED, &format!("{nat}.type"), format!("{} 核心还不支持：{}", self.who(i), spec["reason"].as_str().unwrap_or(""))));
        }
        let empty = Map::new();
        let opts = spec.get("options").and_then(Value::as_object).unwrap_or(&empty);
        if let Some(k) = n.options.keys().find(|k| !opts.contains_key(*k)) {
            return Err(fail(UNKNOWN_KEY, &format!("{nat}.{k}"), format!("{} 没有这个选项", self.who(i))));
        }
        let mut filled = BTreeMap::new();
        for (name, o) in opts {
            let oat = format!("{nat}.{name}");
            let v = n.options.get(name).ok_or_else(|| fail(BAD_VALUE, &oat, format!("{} 少了选项 {name}", self.who(i))))?;
            let unsupported = |what: String| fail(UNSUPPORTED, &oat, format!("{}的 {name} = {what} 核心还不支持", self.who(i)));
            let text = if let Some(e) = o.get("enum").and_then(Value::as_object) {
                let s = v.as_str().ok_or_else(|| fail(BAD_VALUE, &oat, "必须是字符串"))?;
                match e.get(s) {
                    Some(code) => code.to_string(),
                    None if o.get("unsupported").and_then(Value::as_array).is_some_and(|u| u.iter().any(|x| x == s)) => return Err(unsupported(s.to_string())),
                    None => return Err(fail(BAD_VALUE, &oat, format!("{}的 {name} 没有 {s:?} 这个取值", self.who(i)))),
                }
            } else if let Some(n) = o.get("elements").and_then(Value::as_u64) {
                elements(v, n as usize, &oat)?
            } else if let Some(allowed) = o.get("bool").and_then(Value::as_array) {
                let b = v.as_bool().ok_or_else(|| fail(BAD_VALUE, &oat, "必须是布尔"))?;
                if !allowed.iter().any(|x| x == b) {
                    return Err(unsupported(b.to_string()));
                }
                b.to_string()
            } else {
                let r = o["int"].as_array().expect("能力表的选项是 enum、bool、int 或 elements");
                let k = v.as_u64().filter(|k| r[0].as_u64().unwrap() <= *k && *k <= r[1].as_u64().unwrap());
                k.ok_or_else(|| fail(BAD_VALUE, &oat, format!("必须是 {} 到 {} 的整数", r[0], r[1])))?.to_string()
            };
            filled.insert(name.clone(), text);
        }
        let ins = spec["inputs"].as_object().expect("能力表的 inputs 是对象");
        if let Some(k) = n.inputs.keys().find(|k| !ins.contains_key(*k)) {
            return Err(fail(UNKNOWN_KEY, &format!("{nat}.inputs.{k}"), format!("{} 没有这个输入", self.who(i))));
        }
        let constant = spec.get("bump").and_then(|b| b["filterWidth"].as_str());
        for (name, t) in ins {
            let iat = format!("{nat}.inputs.{name}");
            match (n.inputs.get(name), ty(t)) {
                (None, _) => return Err(fail(BAD_VALUE, &iat, format!("{} 少了输入 {name}", self.who(i)))),
                (Some(Input::Link { .. }), _) if constant == Some(name.as_str()) => return Err(fail(UNSUPPORTED, &iat, format!("{}的 {name} 接线核心还不支持：只收常数", self.who(i)))),
                (Some(Input::Float(_)), Ty::Vector | Ty::Color) => return Err(fail(BAD_VALUE, &iat, "这个输入的常数要写三个数")),
                (Some(Input::Vec3(_)), Ty::Float) => return Err(fail(BAD_VALUE, &iat, "这个输入的常数要写一个数")),
                _ => {}
            }
        }
        self.options.push(filled);
        Ok(())
    }

    /// 一条连线指向的（节点下标，输出的类型）。
    fn target(&self, node: &str, output: &str, at: &str) -> R<(usize, Ty)> {
        let i = self.graph.nodes.iter().position(|n| n.id == node).ok_or_else(|| fail(BAD_VALUE, at, format!("材质 {} 里没有节点 {node:?}", self.material)))?;
        let out = self.spec(i)["outputs"].get(output).ok_or_else(|| fail(BAD_VALUE, at, format!("{} 没有输出 {output:?}", self.who(i))))?;
        Ok((i, ty(&out["type"])))
    }

    /// 第 i 个节点的值随不随凹凸偏移变。正在算的节点先记成不变：环由 `eval` 报。
    fn moves(&mut self, i: usize) -> bool {
        if let Some(m) = self.moves[i] {
            return m;
        }
        self.moves[i] = Some(false);
        let mut m = self.spec(i).get("position").is_some_and(|p| p == true);
        let links: Vec<(String, String)> = self.graph.nodes[i].inputs.values().filter_map(|v| match v {
            Input::Link { node, output } => Some((node.clone(), output.clone())),
            _ => None,
        }).collect();
        for (node, output) in links {
            if let Ok((j, _)) = self.target(&node, &output, "") {
                m |= self.moves(j);
            }
        }
        self.moves[i] = Some(m);
        m
    }

    /// 一个输入在这一遍里的表达式（常数，或连过去的那个输出换成这个输入的类型）。
    fn input_expr(&mut self, i: usize, name: &str, t: Ty, pass: &Pass) -> R<String> {
        let iat = format!("{}.nodes[{i}].inputs.{name}", self.at);
        Ok(match &self.graph.nodes[i].inputs[name] {
            Input::Float(x) => lit(*x),
            Input::Vec3(v) => format!("vec3f({}, {}, {})", lit(v[0]), lit(v[1]), lit(v[2])),
            Input::Link { node, output } => {
                let (node, output) = (node.clone(), output.clone());
                let (j, from) = self.target(&node, &output, &iat)?;
                convert(self.eval(j, &output, &iat, pass)?, from, t)
            }
        })
    }

    /// 求一个输出在这一遍里的值，返回放它的变量名：先求这个节点的各个输入（按名字排），再写自己的一行。
    /// 值不随凹凸偏移变的节点只在着色点那一遍求。
    fn eval(&mut self, i: usize, output: &str, at: &str, pass: &Pass) -> R<String> {
        let pass = if self.moves(i) { pass.clone() } else { Pass::center() };
        let key = (i, output.to_string(), pass.clone());
        match self.done.get(&key) {
            Some(Some(var)) => return Ok(var.clone()),
            Some(None) => return Err(fail(BAD_VALUE, at, format!("{} 在一个环上", self.who(i)))),
            None => {}
        }
        self.done.insert(key.clone(), None);
        let spec = self.spec(i);
        let bump = spec.get("bump");
        if bump.is_some() && pass.offset != 0 {
            return Err(fail(UNSUPPORTED, at, format!("{} 接在另一个凹凸节点的高度上，核心还不支持", self.who(i))));
        }
        let mut emit = spec["outputs"][output]["emit"].as_str().expect("能力表的输出有 emit").to_string();
        for (name, text) in &self.options[i] {
            emit = emit.replace(&format!("{{{name}}}"), text);
        }
        emit = emit.replace("{bump_offset}", &pass.offset.to_string()).replace("{bump_filter_width}", &pass.filter_width);
        for (name, t) in spec["inputs"].as_object().unwrap() {
            let placeholder = format!("{{{name}}}");
            if !emit.contains(&placeholder) {
                continue;
            }
            let t = ty(t);
            let expr = self.input_expr(i, name, t, &pass)?;
            emit = emit.replace(&placeholder, &expr);
            // 凹凸节点的高度：再求偏 dx、dy 的两遍，偏的量是滤波宽度（能力表保证它是常数）
            if bump.is_some_and(|b| b["height"] == name.as_str()) {
                let Input::Float(fw) = self.graph.nodes[i].inputs[bump.unwrap()["filterWidth"].as_str().unwrap()] else { unreachable!("check 只收常数的滤波宽度") };
                for (offset, suffix) in [(1, "dx"), (2, "dy")] {
                    let expr = self.input_expr(i, name, t, &Pass { offset, filter_width: lit(fw) })?;
                    emit = emit.replace(&format!("{{{name}_{suffix}}}"), &expr);
                }
            }
        }
        let var = format!("v{}", self.lines.len());
        self.lines.push(format!("let {var} = {emit};"));
        self.done.insert(key, Some(var.clone()));
        Ok(var)
    }
}

/// 把一张节点图编成函数体（若干行 WGSL，每行以换行结尾）：读 `sd`（着色点的指针），改 `o`（材质输入值）。
/// `material` 是材质名，只进报错的说明；`at` 是这张图在包里的路径。
pub fn compile(graph: &Graph, material: &str, at: &str) -> R<String> {
    let caps: Value = serde_json::from_str(CAPS).expect("node-caps.json 是合法的 JSON");
    let mut c = Compiler { caps: caps["nodes"].as_object().expect("能力表有 nodes"), graph, material, at, options: vec![], done: BTreeMap::new(), moves: vec![None; graph.nodes.len()], lines: vec![] };
    for i in 0..graph.nodes.len() {
        c.check(i)?;
    }
    // 每条连线都要指到存在的节点与输出，没连到输出的节点上的也查
    for (i, n) in graph.nodes.iter().enumerate() {
        for (name, v) in &n.inputs {
            if let Input::Link { node, output } = v {
                c.target(node, output, &format!("{at}.nodes[{i}].inputs.{name}"))?;
            }
        }
    }
    let mut assigns = vec![];
    for (name, v) in &graph.outputs {
        let oat = format!("{at}.outputs.{name}");
        let spec = caps["outputs"].get(name).ok_or_else(|| fail(UNKNOWN_KEY, &oat, format!("材质 {material} 的节点图接了没登记的输出 {name}")))?;
        if spec["status"] != "supported" {
            return Err(fail(UNSUPPORTED, &oat, format!("材质 {material} 的节点图接到 {name}，核心还不支持：{}", spec["reason"].as_str().unwrap_or(""))));
        }
        let Input::Link { node, output } = v else { unreachable!("parse 只收连线") };
        let (i, from) = c.target(node, output, &oat)?;
        let var = c.eval(i, output, &oat, &Pass::center())?;
        assigns.push(assign(name, &convert(var, from, ty(&spec["type"]))));
    }
    Ok(c.lines.iter().chain(&assigns).map(|l| format!("{l}\n")).collect())
}

/// 节点图的函数要的内核一侧的小函数：要读着色点、实例记录，不能放进只收标量与向量的 svm.wgsl（那里的函数进函数级比对）。
/// 跟节点图的函数一起拼进内核（没有节点图的内核里没有它）。
pub const KERNEL_HELPERS: &str = "\
// 北冥：texture_coordinate 节点的 Object 输出（kernel/svm/tex_coord.h svm_node_tex_coord_derivative 的 NODE_TEXCO_OBJECT）。
// 着色点的位置与它对屏幕的偏导：偏导由光线锥在命中处的宽度当 Cycles 的紧凑微分 sd->dP、沿几何法线展开（Cycles 的 dPdx 由
// 同一个紧凑微分经三角形的 dPdu、dPdv 换算回来，落在三角形平面里时是同一个向量）；经放置这个三角形的实例的逆变换到物体
// 空间（位置当点、偏导当方向，intersect.wgsl 的 proc_point、proc_dir），再按凹凸的这一遍挪。没经实例的三角形（建场景时
// 摊平在世界空间里的）拿不到物体的矩阵，按世界坐标算：场景包读入器不让带物体坐标的节点图落到这种材质上（pack.rs build）。
fn node_graph_texco_object(sd: ptr<function, ShadingPoint>, width: f32, bump_offset: u32, bump_filter_width: f32) -> vec3f {
    let d = differential_from_compact((*sd).Ng, width);
    var p = (*sd).P;
    var dx = d.dx;
    var dy = d.dy;
    if ((*sd).inst != NO_INST) {
        let r = instance_at((*sd).inst);
        p = proc_point(r, p);
        dx = proc_dir(r, dx);
        dy = proc_dir(r, dy);
    }
    return svm_texco_bump_offset(p, dx, dy, bump_offset, bump_filter_width);
}
";

/// 这个场景的节点图在内核里的两段代码：（函数，分发）。`graphs` 是（材质记录的下标，`compile` 出的函数体）。
/// 函数：`KERNEL_HELPERS`，加每种不同的函数体一个 `node_graph_<k>`，k 按用它的最小材质下标从小到大排；函数体相同的材质共用一个。
/// 函数收着色点、上游求出的材质输入值与光线锥在命中处的宽度（`width`，凹凸与坐标的偏导用）。
/// 分发：拼进 shader.wgsl `shader_eval_inputs` 的一段语句，按命中三角形的材质号调对应的函数；写法与它下面读图案节点的
/// 那一段一致（`r` 是上游求出的材质输入值，实例化的三角形经 `inst_attr` 换材质）。
pub fn kernel_code(graphs: &[(u32, String)]) -> (String, String) {
    let mut by_body: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
    for (slot, body) in graphs {
        by_body.entry(body).or_default().push(*slot);
    }
    let mut groups: Vec<(Vec<u32>, &str)> = by_body.into_iter().map(|(body, mut slots)| {
        slots.sort_unstable();
        slots.dedup();
        (slots, body)
    }).collect();
    groups.sort();
    let (mut functions, mut cases) = (KERNEL_HELPERS.to_string(), String::new());
    for (k, (slots, body)) in groups.iter().enumerate() {
        let indented: String = body.lines().map(|l| format!("    {l}\n")).collect();
        functions.push_str(&format!("fn node_graph_{k}(sd: ptr<function, ShadingPoint>, base: ShaderInputs, width: f32) -> ShaderInputs {{\n    var o = base;\n{indented}    return o;\n}}\n"));
        let list = slots.iter().map(|s| format!("{s}u")).collect::<Vec<_>>().join(", ");
        cases.push_str(&format!("            case {list}: {{ return node_graph_{k}(sd, r.inputs, width); }}\n"));
    }
    let dispatch = format!(
        "    if (!is_proc(h)) {{\n        var graph_attr = attrs[h.tri];\n        if (has(F_INST) && h.inst != NO_INST) {{ graph_attr = inst_attr(instance_at(h.inst), graph_attr); }}\n        switch (bitcast<u32>(graph_attr.uv.w)) {{\n{cases}            default: {{}}\n        }}\n    }}\n"
    );
    (functions, dispatch)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    /// 实际工程里出现最多的一种材质：倒角接法线，遮蔽经平滑阶梯后混底色、压金属度、抬粗糙度。
    fn inked() -> Value {
        let t = json!({ "node": "edge", "output": "result" });
        json!({
            "nodes": [
                { "id": "round", "type": "bevel", "samples": 4, "inputs": { "radius": 0.0035 } },
                { "id": "occ", "type": "ambient_occlusion", "samples": 8, "inside": false, "onlyLocal": false, "inputs": { "distance": 0.03 } },
                { "id": "edge", "type": "map_range", "dataType": "float", "interpolation": "smoothstep", "clamp": true,
                  "inputs": { "value": { "node": "occ", "output": "ao" }, "fromMin": 0.52, "fromMax": 0.9, "toMin": 0.0, "toMax": 1.0 } },
                { "id": "ink", "type": "mix", "blend": "mix", "clamp": false, "inputs": { "fac": t, "color1": [0.004, 0.004, 0.005], "color2": [0.7, 0.1, 0.1] } },
                { "id": "metal", "type": "map_range", "dataType": "float", "interpolation": "linear", "clamp": true,
                  "inputs": { "value": t, "fromMin": 0.0, "fromMax": 1.0, "toMin": 0.0, "toMax": 1.0 } },
                { "id": "rough", "type": "map_range", "dataType": "float", "interpolation": "linear", "clamp": true,
                  "inputs": { "value": t, "fromMin": 0.0, "fromMax": 1.0, "toMin": 0.65, "toMax": 0.4 } }
            ],
            "outputs": {
                "normal": { "node": "round", "output": "normal" },
                "baseColor": { "node": "ink", "output": "color" },
                "metallic": { "node": "metal", "output": "result" },
                "roughness": { "node": "rough", "output": "result" }
            }
        })
    }

    fn build(v: &Value) -> R<String> {
        compile(&Graph::parse(v, "g")?, "paint", "g")
    }

    #[test]
    fn a_real_material_compiles_to_this_text() {
        let want = "\
let v0 = svm_ao(sd, (*sd).N, 0.03, 8u, false);
let v1 = svm_node_map_range(2u, true, v0, 0.52, 0.9, 0.0, 1.0);
let v2 = svm_node_mix_blend(false, v1, vec3f(0.004, 0.004, 0.005), vec3f(0.7, 0.1, 0.1));
let v3 = svm_node_map_range(0u, true, v1, 0.0, 1.0, 0.0, 1.0);
let v4 = svm_bevel(sd, 0.0035, 4u);
let v5 = svm_node_map_range(0u, true, v1, 0.0, 1.0, 0.65, 0.4);
o.base_color = max(v2, vec3f(0.0));
o.metallic = min(max(v3, 0.0), 1.0);
o.N = safe_normalize_fallback(v4, (*sd).N);
o.roughness = min(max(v5, 0.0), 1.0);
";
        assert_eq!(build(&inked()).unwrap(), want);
    }

    /// 同一张图：编两遍、节点倒着排、id 全换名字，出来的文本都逐字节相同。
    #[test]
    fn the_text_does_not_depend_on_node_order_or_ids() {
        let a = build(&inked()).unwrap();
        assert_eq!(build(&inked()).unwrap(), a);
        let mut g = inked();
        g["nodes"].as_array_mut().unwrap().reverse();
        assert_eq!(build(&g).unwrap(), a);
        let renamed = inked().to_string().replace("\"occ\"", "\"z9\"").replace("\"edge\"", "\"a0\"").replace("\"round\"", "\"m\"");
        assert_eq!(build(&serde_json::from_str(&renamed).unwrap()).unwrap(), a);
    }

    #[test]
    fn links_convert_types_as_cycles_does() {
        let g = json!({
            "nodes": [
                { "id": "c", "type": "mix", "blend": "mix", "clamp": true, "inputs": { "fac": 0.25, "color1": [0.0, 0.0, 0.0], "color2": [1.0, 1.0, 1.0] } },
                { "id": "m", "type": "math", "operation": "multiply_add", "clamp": false, "inputs": { "a": { "node": "c", "output": "color" }, "b": -2.0, "c": 1e-5 } }
            ],
            "outputs": { "baseColor": { "node": "m", "output": "value" }, "roughness": { "node": "c", "output": "color" } }
        });
        let want = "\
let v0 = svm_node_mix_blend(true, 0.25, vec3f(0.0, 0.0, 0.0), vec3f(1.0, 1.0, 1.0));
let v1 = svm_node_math(36u, false, svm_convert_color_to_float(v0), (-2.0), 1e-5);
o.base_color = max(vec3f(v1), vec3f(0.0));
o.roughness = min(max(svm_convert_color_to_float(v0), 0.0), 1.0);
";
        assert_eq!(build(&g).unwrap(), want);
    }

    fn code_of(v: Value) -> (&'static str, String) {
        let e = build(&v).unwrap_err();
        (e.code, format!("{} | {}", e.at, e.message))
    }

    /// 不支持的东西编译时报登记过的码，说明里有材质名与节点 id；不连到输出的节点也查。
    #[test]
    fn what_is_not_supported_is_an_error_that_names_the_material_and_the_node() {
        let with = |node: Value| {
            let mut g = inked();
            g["nodes"].as_array_mut().unwrap().push(node);
            g
        };
        let (code, msg) = code_of(with(json!({ "id": "grain", "type": "wave_texture", "inputs": {} })));
        assert_eq!(code, UNSUPPORTED);
        assert!(msg.contains("g.nodes[6].type") && msg.contains("材质 paint 的节点 grain（wave_texture）"), "{msg}");
        let (code, msg) = code_of(with(json!({ "id": "x", "type": "hologram", "inputs": {} })));
        assert_eq!(code, UNKNOWN_NODE);
        assert!(msg.contains("材质 paint 的节点 x（hologram）"), "{msg}");
        let (code, msg) = code_of(with(json!({ "id": "s", "type": "math", "operation": "sine", "clamp": false, "inputs": { "a": 1.0, "b": 0.0, "c": 0.0 } })));
        assert_eq!(code, UNSUPPORTED);
        assert!(msg.contains("节点 s（math）的 operation = sine"), "{msg}");
        let (code, _) = code_of(with(json!({ "id": "o", "type": "ambient_occlusion", "samples": 8, "inside": true, "onlyLocal": false, "inputs": { "distance": 1.0 } })));
        assert_eq!(code, UNSUPPORTED);
        let mut g = inked();
        g["outputs"]["emissionStrength"] = json!({ "node": "edge", "output": "result" });
        assert_eq!(code_of(g).0, UNSUPPORTED);
    }

    #[test]
    fn malformed_graphs_are_refused() {
        let edit = |f: &dyn Fn(&mut Value)| {
            let mut g = inked();
            f(&mut g);
            code_of(g).0
        };
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["value"] = json!({ "node": "nobody", "output": "ao" })), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["value"] = json!({ "node": "occ", "output": "color" })), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["value"] = json!({ "node": "metal", "output": "result" })), BAD_VALUE, "环");
        assert_eq!(edit(&|g| g["nodes"][3]["inputs"]["color1"] = json!(0.5)), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["fromMin"] = json!([0.0, 0.0, 0.0])), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["fromMin"] = json!(1e39)), BAD_VALUE);
        assert_eq!(edit(&|g| { g["nodes"][2]["inputs"].as_object_mut().unwrap().remove("toMax"); }), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["inputs"]["extra"] = json!(1.0)), UNKNOWN_KEY);
        assert_eq!(edit(&|g| g["nodes"][2]["bogus"] = json!(1)), UNKNOWN_KEY);
        assert_eq!(edit(&|g| { g["nodes"][2].as_object_mut().unwrap().remove("clamp"); }), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][2]["interpolation"] = json!("cubic")), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][0]["samples"] = json!(0)), BAD_VALUE);
        assert_eq!(edit(&|g| g["nodes"][1]["id"] = json!("round")), BAD_VALUE);
        assert_eq!(edit(&|g| g["outputs"]["sheen"] = json!({ "node": "edge", "output": "result" })), UNKNOWN_KEY);
        assert_eq!(edit(&|g| g["outputs"]["roughness"] = json!(0.5)), BAD_VALUE);
        assert_eq!(edit(&|g| g["extra"] = json!(1)), UNKNOWN_KEY);
    }

    /// 能力表自己：支持的节点每个输出都有 emit，emit 里的 {名字} 都是它的选项或输入，选项的写法是三种之一；
    /// 不支持的节点都写了原因；emit 调的函数在 svm.wgsl 或内核里有。
    #[test]
    fn the_capability_table_is_well_formed() {
        let caps: Value = serde_json::from_str(CAPS).unwrap();
        let library = format!("{}{}{KERNEL_HELPERS}", include_str!("../../shaders/svm.wgsl"), include_str!("../shaders/shader.wgsl"));
        for (name, n) in caps["nodes"].as_object().unwrap() {
            assert!(n["blender"].as_str().is_some_and(|b| b.starts_with("ShaderNode")), "{name}");
            if n["status"] != "supported" {
                assert_eq!(n["status"], "unsupported", "{name}");
                assert!(n["reason"].as_str().is_some_and(|r| !r.is_empty()), "{name}");
                continue;
            }
            assert!(n["source"].as_str().is_some_and(|s| s.contains("kernel/svm/")), "{name} 要写出处");
            let empty = Map::new();
            let options = n.get("options").and_then(Value::as_object).unwrap_or(&empty);
            for (o, spec) in options {
                assert!(["enum", "bool", "int", "elements"].iter().any(|k| spec.get(*k).is_some()), "{name}.{o}");
            }
            let inputs = n["inputs"].as_object().unwrap();
            inputs.values().for_each(|t| { ty(t); });
            // 凹凸节点的高度另有偏 dx、dy 两遍；坐标节点的 emit 里有这一遍的偏移与滤波宽度
            let mut extra: Vec<String> = vec![];
            if let Some(b) = n.get("bump") {
                let (h, fw) = (b["height"].as_str().unwrap(), b["filterWidth"].as_str().unwrap());
                assert!(inputs[h] == "float" && inputs[fw] == "float", "{name}");
                extra.extend([format!("{h}_dx"), format!("{h}_dy")]);
            }
            if n.get("position").is_some_and(|p| p == true) {
                extra.extend(["bump_offset".to_string(), "bump_filter_width".to_string()]);
            }
            for (o, out) in n["outputs"].as_object().unwrap() {
                ty(&out["type"]);
                let emit = out["emit"].as_str().unwrap();
                let function = emit.split('(').next().unwrap();
                assert!(library.contains(&format!("fn {function}(")), "{name}.{o}: 没有函数 {function}");
                for part in emit.split('{').skip(1) {
                    let key = part.split('}').next().unwrap();
                    assert!(options.contains_key(key) || inputs.contains_key(key) || extra.iter().any(|e| e == key), "{name}.{o}: emit 里的 {{{key}}} 不是选项也不是输入");
                }
            }
        }
        for (name, o) in caps["outputs"].as_object().unwrap() {
            ty(&o["type"]);
            if o["status"] == "supported" {
                assign(name, "x");
            }
        }
    }

    /// 实际工程里的颗粒凹凸：物体坐标 → Mapping → 噪声当高度，相机距离经范围映射淡出强度。
    pub(crate) fn grainy() -> Value {
        let co = json!({ "node": "co", "output": "object" });
        json!({
            "nodes": [
                { "id": "co", "type": "texture_coordinate", "inputs": {} },
                { "id": "map", "type": "mapping", "vectorType": "point", "inputs": { "vector": co, "location": [0.0, 0.0, 0.0], "rotation": [0.0, 0.0, 0.0], "scale": [1.0, 1.0, 2.0] } },
                { "id": "grain", "type": "noise_texture", "dimensions": "3d", "noiseType": "fbm", "normalize": true,
                  "inputs": { "vector": { "node": "map", "output": "vector" }, "scale": 40.0, "detail": 2.0, "roughness": 0.5, "lacunarity": 2.0, "distortion": 0.0 } },
                { "id": "cam", "type": "camera", "inputs": {} },
                { "id": "fade", "type": "map_range", "dataType": "float", "interpolation": "linear", "clamp": true,
                  "inputs": { "value": { "node": "cam", "output": "viewDistance" }, "fromMin": 2.0, "fromMax": 8.0, "toMin": 0.3, "toMax": 0.0 } },
                { "id": "b", "type": "bump", "invert": false,
                  "inputs": { "strength": { "node": "fade", "output": "result" }, "distance": 0.01, "filterWidth": 0.1, "height": { "node": "grain", "output": "fac" } } },
                { "id": "r", "type": "math", "operation": "multiply_add", "clamp": false, "inputs": { "a": { "node": "grain", "output": "fac" }, "b": 0.2, "c": 0.3 } }
            ],
            "outputs": { "normal": { "node": "b", "output": "normal" }, "roughness": { "node": "r", "output": "value" } }
        })
    }

    /// 凹凸的高度在着色点与偏 dx、dy 处各求一遍：坐标、Mapping、噪声各三份，相机距离与强度只求一次；粗糙度与凹凸共用着色点那一份噪声。
    #[test]
    fn a_bump_evaluates_its_height_three_times() {
        let want = "\
let v0 = node_graph_texco_object(sd, width, 0u, 0.0);
let v1 = svm_mapping_point(v0, vec3f(0.0, 0.0, 0.0), vec3f(0.0, 0.0, 0.0), vec3f(1.0, 1.0, 2.0));
let v2 = svm_node_tex_noise_fbm_3d(v1, 40.0, 2.0, 0.5, 2.0, 0.0, true);
let v3 = node_graph_texco_object(sd, width, 1u, 0.1);
let v4 = svm_mapping_point(v3, vec3f(0.0, 0.0, 0.0), vec3f(0.0, 0.0, 0.0), vec3f(1.0, 1.0, 2.0));
let v5 = svm_node_tex_noise_fbm_3d(v4, 40.0, 2.0, 0.5, 2.0, 0.0, true);
let v6 = node_graph_texco_object(sd, width, 2u, 0.1);
let v7 = svm_mapping_point(v6, vec3f(0.0, 0.0, 0.0), vec3f(0.0, 0.0, 0.0), vec3f(1.0, 1.0, 2.0));
let v8 = svm_node_tex_noise_fbm_3d(v7, 40.0, 2.0, 0.5, 2.0, 0.0, true);
let v9 = svm_camera_view_distance((*sd).P, P.cam_pos.xyz);
let v10 = svm_node_map_range(0u, true, v9, 2.0, 8.0, 0.3, 0.0);
let v11 = svm_node_set_bump((*sd).N, (*sd).Ng, width, v2, v5, v8, v10, 0.01, false, 0.1);
let v12 = svm_node_math(36u, false, v2, 0.2, 0.3);
o.N = safe_normalize_fallback(v11, (*sd).N);
o.roughness = min(max(v12, 0.0), 1.0);
";
        assert_eq!(build(&grainy()).unwrap(), want);
    }

    #[test]
    fn bump_inputs_that_the_core_cannot_take_are_refused() {
        let edit = |f: &dyn Fn(&mut Value)| {
            let mut g = grainy();
            f(&mut g);
            code_of(g)
        };
        let (code, msg) = edit(&|g| g["nodes"][5]["inputs"]["filterWidth"] = json!({ "node": "grain", "output": "fac" }));
        assert_eq!(code, UNSUPPORTED);
        assert!(msg.contains("filterWidth") && msg.contains("只收常数"), "{msg}");
        // 凹凸的高度里又接凹凸
        let (code, msg) = edit(&|g| {
            g["nodes"].as_array_mut().unwrap().push(json!({ "id": "b2", "type": "bump", "invert": false, "inputs": { "strength": 1.0, "distance": 0.1, "filterWidth": 0.1, "height": { "node": "len", "output": "value" } } }));
            g["nodes"].as_array_mut().unwrap().push(json!({ "id": "len", "type": "vector_math", "operation": "length", "inputs": { "a": { "node": "b", "output": "normal" }, "b": [0.0, 0.0, 0.0] } }));
            g["outputs"]["normal"] = json!({ "node": "b2", "output": "normal" });
        });
        assert_eq!(code, UNSUPPORTED);
        assert!(msg.contains("接在另一个凹凸节点的高度上"), "{msg}");
        // 色带：色标个数、次序、写法
        let ramp = |elements: Value| {
            code_of(json!({ "nodes": [{ "id": "c", "type": "rgb_ramp", "interpolation": "linear", "colorMode": "rgb", "elements": elements, "inputs": { "fac": 0.5 } }],
                            "outputs": { "baseColor": { "node": "c", "output": "color" } } })).0
        };
        let stop = |p: f64| json!({ "position": p, "color": [1.0, 0.0, 0.0] });
        assert_eq!(ramp(json!([stop(0.2), stop(0.5), stop(0.9)])), UNSUPPORTED);
        assert_eq!(ramp(json!([stop(0.6), stop(0.5)])), BAD_VALUE);
        assert_eq!(ramp(json!([stop(0.2), { "position": 0.5, "color": [1.0, 0.0] }])), BAD_VALUE);
        assert_eq!(ramp(json!([stop(0.2), { "position": 0.5, "color": [1.0, 0.0, 0.0], "alpha": 1.0 }])), UNKNOWN_KEY);
        assert_eq!(ramp(json!({})), BAD_VALUE);
    }

    #[test]
    fn materials_with_the_same_graph_share_a_function() {
        let (a, b) = (build(&inked()).unwrap(), "o.roughness = 0.5;\n".to_string());
        let (functions, dispatch) = kernel_code(&[(7, a.clone()), (2, b.clone()), (4, a.clone())]);
        assert_eq!(functions.strip_prefix(KERNEL_HELPERS).unwrap().matches("fn node_graph_").count(), 2);
        assert!(functions.strip_prefix(KERNEL_HELPERS).unwrap().starts_with("fn node_graph_0(sd: ptr<function, ShadingPoint>, base: ShaderInputs, width: f32) -> ShaderInputs {\n    var o = base;\n    o.roughness = 0.5;\n    return o;\n}\n"), "{functions}");
        assert!(dispatch.contains("case 2u: { return node_graph_0(sd, r.inputs, width); }\n") && dispatch.contains("case 4u, 7u: { return node_graph_1(sd, r.inputs, width); }\n"), "{dispatch}");
        assert_eq!(kernel_code(&[(4, a.clone()), (7, a), (2, b)]), (functions, dispatch), "与给的次序无关");
    }
}
