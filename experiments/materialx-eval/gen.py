"""用 MaterialX 1.39.5 自带的生成器把 coat_rough.mtlx 生成 WGSL 与 Slang，写进 out/（out/ 不入库）。

复现（issue #291，结论见 beiming/sources/core/path/README.md）：
  uv venv -p 3.12 <仓库外的临时目录>/venv && uv pip install -p <那个目录>/venv/bin/python materialx==1.39.5
  <那个目录>/venv/bin/python gen.py
  cargo install --locked naga-cli@30.0.1 --root <临时目录>        # 与内核同版本的 naga，不进仓库
  naga --input-kind wgsl out/coat_rough.frag.wgsl                   # 按 WGSL 校验
  naga --input-kind glsl --shader-stage frag out/coat_rough.frag.wgsl <临时目录>/o.wgsl   # 按 GLSL 解析再转 WGSL；顶点阶段换 vert
"""
import os, sys
import MaterialX as mx
from MaterialX import PyMaterialXGenShader as gs, PyMaterialXGenGlsl as glsl, PyMaterialXGenSlang as slang

here = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(here, "out"); os.makedirs(out, exist_ok=True)
lib = mx.createDocument()
search = mx.FileSearchPath(os.path.dirname(mx.__file__))
mx.loadLibraries(mx.getDefaultDataLibraryFolders(), search, lib)
doc = mx.createDocument(); mx.readFromXmlFile(doc, os.path.join(here, "coat_rough.mtlx")); doc.importLibrary(lib)
ok, msg = doc.validate(); print("validate", ok, msg)
node = doc.getNode("SR_coat_rough")
for name, gen, exts in [("wgsl", glsl.WgslShaderGenerator.create(), ("vert", "frag")),
                        ("slang", slang.SlangShaderGenerator.create(), ("vert", "frag"))]:
    ctx = gs.GenContext(gen); ctx.registerSourceCodeSearchPath(search)
    try:
        sh = gen.generate(f"coat_rough_{name}", node, ctx)
    except Exception as e:
        print(name, "生成失败:", e); continue
    for stage, ext in [(gs.VERTEX_STAGE, exts[0]), (gs.PIXEL_STAGE, exts[1])]:
        p = os.path.join(out, f"coat_rough.{ext}.{name}")
        open(p, "w").write(sh.getSourceCode(stage)); print(name, stage, "->", os.path.relpath(p, here), len(sh.getSourceCode(stage).splitlines()), "行")
