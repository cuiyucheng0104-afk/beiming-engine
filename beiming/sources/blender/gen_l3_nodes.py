"""Run in Blender 5.2.3 with -- --out DIR. Plain Python supports --list-packs and --check-coverage."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
CHASSIS = HERE.parent / "core" / "chassis" / "level3.mjs"
SIZE = 384


def chassis(function, *args):
    script = "const m=await import(process.argv[1]); const a=JSON.parse(await new Response(process.stdin).text()); console.log(JSON.stringify(m[process.argv[2]](...a)))"
    cmd = ["node", "--input-type=module", "-e", script, CHASSIS.as_uri(), function]
    return json.loads(subprocess.check_output(cmd, input=json.dumps(args), text=True))


def socket(sockets, key):
    return sockets[int(key)] if str(key).isdecimal() else next((s for s in sockets if s.identifier == key), None) or sockets[key]


def build(root, spec):
    import bpy
    import core_parity as studio
    from mathutils import Matrix, Vector
    scene = studio.fresh(spec["cycles"]["samples"])
    scene.camera.location = (0, -9, 0)
    cam = scene.camera.data
    cam.sensor_fit, cam.sensor_height, cam.lens, cam.clip_start, cam.clip_end = "VERTICAL", 24, 36, .01, 100
    bpy.data.objects.remove(scene.objects["lamp"], do_unlink=True)
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = spec["world"]
    for name, loc, size, power, color in spec["lights"]:
        ob = studio.rect_light(scene, name, loc, (size, size), power)
        ob.data.color = color
        studio.group(scene, ob, name)
        ob.rotation_euler = (-Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    scene.render.resolution_x = scene.render.resolution_y = SIZE
    for key, value in spec["cycles"].items():
        setattr(scene.cycles, key, value)
    entities = []
    for ball in sorted(spec["balls"] + spec["props"], key=lambda b: b["entity"]):
        name = ball["entity"]
        mat, tree, _ = studio.BASE.material(name)
        mat.cycles.emission_sampling = "NONE"
        tree.nodes.clear()
        nodes = []
        for desc in ball["nodes"]:
            options = desc["options"]
            if "stops" in options:
                n = studio.BASE._multi_ramp(tree, [(pos, rgba[:3]) for pos, rgba in options["stops"]])
            else:
                n = tree.nodes.new("ShaderNode" + desc["type"])
                for key, value in options.items():
                    setattr(n, key, value)
            for key, v in desc["inputs"].items():
                dest = socket(n.inputs, key)
                if isinstance(v, dict):
                    tree.links.new(socket(nodes[v["node"]].outputs, v["output"]), dest)
                else:
                    dest.default_value = v
            nodes.append(n)
        if "mesh" in ball:
            obj = studio.mesh(scene, name, ball["mesh"]["vertices"], ball["mesh"]["faces"], mat, len(entities)+1)
        else:
            cube = ball["shape"] == "cube"
            primitive = studio.BASE.cube if cube else studio.BASE.sphere
            obj = primitive(scene, mat, name=name)
            obj.data.transform(Matrix.Scale(.54 if cube else .60, 4))
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=obj.modifiers.new("triangles", "TRIANGULATE").name)
        obj.name, obj.location, obj.rotation_euler, obj.scale = name, ball["location"], ball["rotation"], ball["scale"]
        entities.append({"id": len(entities)+1, "name": name, "class": "part", "_roots": [name]})
    scene.frame_set(0)
    blend = root / "blends" / (spec["id"] + ".blend")
    blend.parent.mkdir(parents=True, exist_ok=True)
    if blend.exists() or (root/"scene-packs"/blend.stem).exists():
        raise FileExistsError(blend)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend))
    job = dict(outDir=str(root/"scene-packs"/blend.stem), frames=[0], packId=f"pack:{blend.stem}@1", label=blend.stem,
               sourceSha256=hashlib.sha256(blend.read_bytes()).hexdigest())
    studio.EXPORT.export_scene_pack(scene, entities, job, studio.BASE.pose)


def render(root, spec):
    import bpy
    import numpy as np
    import OpenImageIO as oiio
    from mathutils import Vector, geometry
    blend = root / "blends" / (spec["id"] + ".blend")
    pack = json.loads((root/"scene-packs"/blend.stem/"pack.json").read_text(encoding="utf-8"))
    if hashlib.sha256(blend.read_bytes()).hexdigest() != pack["source"]["sha256"]:
        raise ValueError(f"Scene changed since export: {blend.stem}")
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    scene, layer = bpy.context.scene, bpy.context.view_layer
    layer.name = "Sweep"
    layer.cycles.denoising_store_passes = True
    for flag in spec["paths"]:
        setattr(layer, "use_pass_" + flag, True)
    image = scene.render.image_settings
    image.media_type, image.file_format, image.color_depth = "MULTI_LAYER_IMAGE", "OPEN_EXR_MULTILAYER", "32"
    cam = scene.camera
    rot, origin = cam.matrix_world.to_3x3(), cam.matrix_world.translation
    opaque = scene.view_layers.new("Coverage")
    opaque.material_override = bpy.data.materials.new("opaque")
    opaque.material_override.cycles.emission_sampling = "NONE"
    opaque.use_pass_cryptomatte_object, opaque.pass_cryptomatte_depth = True, 16
    deps = bpy.context.evaluated_depsgraph_get()
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        work = Path(tmp)
        aux = np.zeros((SIZE, SIZE, 5), dtype="<f4")
        aux[:,:,1] = 1e10
        for y, x in np.ndindex(SIZE, SIZE):
            d = rot @ Vector((((2*x+1)/SIZE-1)/3, (1-(2*y+1)/SIZE)/3, -1))
            hit, point, _, face, obj, world = scene.ray_cast(deps, origin + d*cam.data.clip_start, d.normalized())
            if hit:
                mesh = obj.data
                poly = mesh.polygons[face]
                local = geometry.barycentric_transform(world.inverted() @ point, *[mesh.vertices[j].co for j in poly.vertices],
                                                       *[mesh.corner_normals[j].vector for j in poly.loop_indices])
                normal = (world.to_3x3().inverted().transposed() @ local).normalized()
                normal = -normal if normal.dot(d) > 0 else normal
                aux[y,x] = (pack["instances"]["names"].index(obj.name)+1, -(rot.transposed() @ (point-origin)).z, *(rot.transposed() @ normal))
        aux.tofile(work/"aux.f32")
        scene.render.filepath = str(work/"frame.exr")
        for name, seed, spp in spec["renders"]:
            scene.cycles.seed, scene.cycles.samples = seed, spp
            bpy.ops.render.render(write_still=True)
            reader = oiio.ImageInput.open(scene.render.filepath)
            sub = 0
            while reader.seek_subimage(sub, 0):
                info = reader.spec()
                pixels = reader.read_image(sub, 0, 0, len(info.channelnames), "float")
                for i, channel in enumerate(info.channelnames):
                    if channel.count(".") < 2 and (part := info.getattribute("name")):
                        channel = part + "." + channel
                    if channel.startswith(("Sweep.", "Coverage.CryptoObject")):
                        pixels[:,:,i].astype("<f4").tofile(work/(name+"."+channel+".f32"))
                for attr in info.extra_attribs:
                    if attr.name.endswith("/manifest") and "crypto" in attr.name.lower():
                        (work/"objects.json").write_text(attr.value, encoding="utf-8")
                sub += 1
            reader.close()
        ocio = Path(bpy.utils.resource_path("LOCAL"))/"datafiles/colormanagement/config.ocio"
        chassis("publishNodeSweep", str(root), blend.stem, tmp, dict(build=bpy.app.build_hash.decode(), ocioConfigSha256=hashlib.sha256(ocio.read_bytes()).hexdigest()), bpy.app.binary_path)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list-packs", action="store_true")
    parser.add_argument("--check-coverage", action="store_true")
    parser.add_argument("--node-caps", type=Path, default=HERE.parent/"core"/"node-caps.json")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--mode", choices=("all", "build", "render"), default="all")
    args = parser.parse_args(argv)
    specs = chassis("nodeSweepSpecs")
    coverage = chassis("checkNodeCatalog", json.loads(args.node_caps.read_text(encoding="utf-8")))
    if args.list_packs or args.check_coverage:
        print("\n".join(s["id"] for s in specs) if args.list_packs else json.dumps(coverage))
        return
    import bpy
    if not args.out or bpy.app.version[:3] != (5, 2, 3):
        parser.error("--out and Blender 5.2.3 are required")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(HERE))
    root = args.out.resolve()
    for stage in (build, render):
        if args.mode in ("all", stage.__name__):
            for spec in specs:
                stage(root, spec)
    if args.mode != "build":
        chassis("indexNodeSweeps", str(root))


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else sys.argv[1:])
