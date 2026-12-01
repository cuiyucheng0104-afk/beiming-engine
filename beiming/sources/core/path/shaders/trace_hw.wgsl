// 源自 ThreeRT（github.com/meshy-dev/ThreeRT）固定提交 c946cc96bdb08979224e851a7fc67a066b1b456b 的 renderer/shaders/trace_hw.wgsl，MIT 许可，版权人 Meshy LLC（2026）。这个文件北冥有没有改过、改了什么，见 ../PROVENANCE.md，许可全文见 ../LICENSE-upstream.txt。
// Hardware ray tracing (wgpu ray query). Up to four instances (see Prepared::groups): shadow casters mask 1, the rest
// mask 2; opaque groups never report candidates, alpha-cutout groups are confirmed by `alpha_pass`.
// instance_custom_data holds the instance's first global triangle index, or in scenes where a group starts beyond
// 2^24 triangles (F_HUGE: custom data has 24 bits) its traversal group, whose first triangle is in P.group_first.
@if(hwrt) @group(0) @binding(19) var acc: acceleration_structure;

@if(hwrt) fn trace(o: vec3<f32>, d: vec3<f32>, tmax_in: f32, mode: u32) -> Hit {
    // Ray tracing off (pathtrace.wgsl `state.legacy.rays_off`): past the camera ray, every ray misses.
    if (state.legacy.rays_off) { return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST); }
    let mask = select(0xffu, 1u, mode == TRACE_SHADOW);
    let any = mode != TRACE_CLOSEST;
    // (A scene without cutouts: one query. A feature bit: the kernel has this or what follows, not both.)
    if (!has(F_MASKED)) { return trace_opaque(o, d, tmax_in, mask, any); }
    // Whether a cutout stops this ray as any triangle does: A_CUTOUT_PATHS, A_CUTOUT_EMITTERS (TRACE_ANY_OPAQUE)
    // (pathtrace.wgsl `cutouts_opaque`, `emitter_tr`).
    @if(!cutout_lite) let solid = cutouts_opaque() || mode == TRACE_ANY_OPAQUE;
    @if(cutout_lite) let solid = cutouts_opaque() || any;
    // Alpha-cutout triangles: every query forces opacity, and a cutout hit that fails its alpha test is stepped
    // through. The ray query's own candidate loop (non-opaque traversal) lost hits on Metal: ~0.1 % of rays near
    // cutout foliage missed even the opaque ground behind it or found it unlit (black pixels on the ground; the
    // software BVH had none, and confirming every candidate did not help), differently from run to run (two offline
    // renders of Kabukichō differed in 75 % of their pixels). Fewer whole-scene steps (the opaque instances once, then
    // the cutout instances alone; or one candidate loop on them) came out within ±0.4 ms on Bistro: the leaves' alpha
    // tests and the traversal past them cost it, however the queries are arranged. Culling the cutout geometry by its
    // non-opaque flag (RAY_FLAG_CULL_NO_OPAQUE) is slow on Metal (Bistro's trace +1.7 ms).
    //
    // In order, each query starting past the last cutout hit its alpha let through. Shadow rays take up to 64 of them
    // and count as blocked past that: with 16, as closest hits take, the rest counted as unblocked (light through dense
    // foliage: Bistro's offline render up to 2.3 % bright in a region against the software BVH).
    @if(!cutout_lite2) let steps = select(16u, 64u, any);
    @if(cutout_lite2) let steps = 4u;
    // One ray query in the source for every kind of ray. `trace` is inlined where it is called, and each query written
    // in it costs every ray, taken or not: with a query of its own for opaque cutouts and one for a shadow ray's first
    // hit beside the ordered ones, Zero Day's trace was 9.40 ms for 8.39 and Bistro's 8.56 for 8.05. A shadow ray's
    // first query takes any hit; if that is a cutout its alpha lets through, the ordered ones start from the ray's
    // origin.
    var first = any;
    var t0 = 0.0;
    for (var k = 0u; k < steps + u32(any); k++) {
        let h = trace_opaque(o + d * t0, d, tmax_in - t0, mask, first);
        if (h.tri == 0xffffffffu) {
            // (A shadow ray comes here in order only past a cutout that let it through: `state.legacy.shadow_hole`.)
            if (any && !first) { state.legacy.shadow_hole = true; }
            return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST);
        }
        let t = t0 + h.t;
        if (solid || is_proc(h) || !cutout(h.tri) || alpha_pass(h.tri, h.inst, h.u, h.v, t)) { return Hit(t, h.tri, h.u, h.v, h.inst); }
        if (first) { first = false; } else { t0 = t + 1e-4 * max(1.0, t); }
        // 北冥：步过去的起点越过了射线的终点：剩下的一段是空的，照没打到算（同上面没打到的那一支），不把负的最大距离交给查询
        if (t0 > tmax_in) {
            if (any) { state.legacy.shadow_hole = true; }
            return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST);
        }
    }
    if (any) { return Hit(t0, 0u, 0.0, 0.0, NO_INST); }
    return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST);
}

// The closest (or with `any`, the first found) hit, every triangle opaque, skipping the shading point's own triangle
// (`trace_self`, set by shadow rays: Cycles' intersection_skip_self). The query forces opacity, so the traversal reports
// no triangle candidates to skip; a committed hit on the own triangle is stepped past instead, in the same query
// statement (one ray query in the source, see `trace`). Closest: again from just past its distance. Any: the own
// triangle may be found before a nearer blocker, so the stretch before it, then the one after it. The own triangle meets
// the ray at one distance only; another surface at exactly that distance is skipped with it (Cycles keeps it). The
// distances just past and before are the next float32 up and down (bit steps; distances are not negative).
@if(hwrt) fn trace_opaque(o: vec3<f32>, d: vec3<f32>, tmax_in: f32, mask: u32, any: bool) -> Hit {
    return trace_opaque_from(o, d, 0.0, tmax_in, mask, any);
}
// 北冥：同 trace_opaque，从起始距离 `tmin_in` 查起（`intersect.wgsl` 硬件求交的 `trace_local` 从固定起点按距离步进时传上一个
// 命中之后的下一个 f32）。查询语句仍只有 trace_query 里那一处。
// 命中自己的图元之后先照常规从下一个 f32 查起；若某些硬件光线查询把起点沿方向平移 `o + d * lo` 实现 `tmin`，在 `lo` 小于起点
// 的单精度舍入步长时会落回原地再次打到自己，此时按命中点坐标量级的几何步长推过舍入下限，避免假未命中或阴影漏光。
@if(hwrt) fn trace_opaque_from(o: vec3<f32>, d: vec3<f32>, tmin_in: f32, tmax_in: f32, mask: u32, any: bool) -> Hit {
    if (trace_self.x == TRACE_SELF_NONE.x) { return trace_query(o, d, tmin_in, tmax_in, mask, any); }
    var lo = tmin_in;
    var hi = tmax_in;
    var ts = 0.0;
    var before = false;
    var step = 0.0;
    for (var k = 0u; k < 16u; k++) {
        let h = trace_query(o, d, lo, hi, mask, any);
        let own = h.tri != 0xffffffffu && hit_self(h.tri, h.inst);
        if (h.tri != 0xffffffffu && !own) { return h; }
        if (k == 0u) {
            if (!own) { break; }
            ts = h.t;
            // any: the stretch before the own triangle
            if (any && ts > tmin_in) {
                before = true;
                hi = bitcast<f32>(bitcast<u32>(ts) - 1u);
                continue;
            }
            // 北冥：起点至少是最小的规格化数（位 0x00800000）：自己的图元在距离 0 上时，往上一位是非规格化数，硬件会把它冲回 0，
            // 又打到自己。自己的图元正好在终点上时起点越过了终点，没有后一段（区间反着交给查询是未定义的）
            lo = bitcast<f32>(max(bitcast<u32>(ts) + 1u, 0x00800000u));
            hi = tmax_in;
        } else if (before) {
            // the stretch after the own triangle
            before = false;
            lo = bitcast<f32>(max(bitcast<u32>(ts) + 1u, 0x00800000u));
            hi = tmax_in;
        } else if (!own) {
            break;
        } else {
            let cur = max(lo, h.t);
            if (step == 0.0) {
                let p = o + d * cur;
                let m = max(max(abs(p.x), max(abs(p.y), abs(p.z))), 1.0 / 32.0);
                step = m * 2.3841858e-7;
            } else {
                step *= 4.0;
            }
            let nxt = bitcast<f32>(max(bitcast<u32>(cur) + 1u, 0x00800000u));
            lo = max(nxt, cur + step);
            hi = tmax_in;
        }
        if (lo > hi) { break; }
    }
    return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST);
}

// One ray query from `tmin` to `tmax_in` (trace_opaque).
@if(hwrt) fn trace_query(o: vec3<f32>, d: vec3<f32>, tmin: f32, tmax_in: f32, mask: u32, any: bool) -> Hit {
    @if(strict) if (ray_bad(o, d, tmax_in)) { return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST); }
    var rq: ray_query;
    let flags = select(RAY_FLAG_FORCE_OPAQUE, RAY_FLAG_FORCE_OPAQUE | RAY_FLAG_TERMINATE_ON_FIRST_HIT, any);
    rayQueryInitialize(&rq, acc, RayDesc(flags, mask, tmin, tmax_in, o, d));
    var pg = GOut(-1.0, vec3<f32>(0.0, 1.0, 0.0), 0u, vec2<f32>(0.0));
    var pprim = 0u;
    if (!has(F_PROC)) {
        rayQueryProceed(&rq);
    } else {
        // Procedural boxes come up as candidates although the query forces opacity (that applies to triangles; checked
        // on Metal: one AABB candidate loop is deterministic run to run, unlike cutout-triangle candidates). Each one's
        // geometry function answers up to the closest hit so far; the last hit generated is the committed one unless a
        // triangle committed after it.
        while (rayQueryProceed(&rq)) {
            let c = rayQueryGetCandidateIntersection(&rq);
            if (c.kind != RAY_QUERY_INTERSECTION_AABB) { continue; }
            let cur = rayQueryGetCommittedIntersection(&rq);
            let tmax = select(tmax_in, cur.t, cur.kind != RAY_QUERY_INTERSECTION_NONE);
            // 北冥：下界是这次查询的起始距离 tmin，不是 0：起始距离之前的候选 proc_box 就拒掉（返回 -1），不拿去生成命中
            // （那是区间外的距离），也不覆写前面已经记下的 pg、pprim
            let g = proc_box(c.instance_custom_data, c.primitive_index, c.world_to_object * vec4<f32>(o, 1.0), c.world_to_object * vec4<f32>(d, 0.0), tmin, tmax);
            // (naga: the hit distance as its own value, not `g.t`, which it scopes wrongly for the ray-query statement.)
            let gt = g.t;
            if (gt >= 0.0) {
                pg = g;
                pprim = c.primitive_index;
                rayQueryGenerateIntersection(&rq, gt);
            }
        }
    }
    let it = rayQueryGetCommittedIntersection(&rq);
    if (it.kind == RAY_QUERY_INTERSECTION_NONE) {
        return Hit(tmax_in, 0xffffffffu, 0.0, 0.0, NO_INST);
    }
    if (has(F_PROC) && it.kind == RAY_QUERY_INTERSECTION_GENERATED) { return proc_hit(it.t, pg, pprim, it.instance_custom_data); }
    let ti = hit_tri(it.instance_custom_data, it.geometry_index, it.primitive_index);
    // Model instance (F_INST, custom data bit 23 | record): ti is its model-space pool triangle.
    return Hit(it.t, ti, it.barycentrics.x, it.barycentrics.y, hit_inst(it.instance_custom_data));
}

// An alpha-cutout triangle: its material has an alpha test (as the build flags TRI_MASKED; model instances' pool
// triangles carry no flags).
// 北冥：直接读材质记录（Material）的已知例外，上游留下的；清单在 closure.wgsl「读 legacy 的例外清单」。
@if(hwrt) fn cutout(ti: u32) -> bool {
    return material_at(bitcast<u32>(attrs[ti].uv.w)).uv2.w > 0.0;
}

// The model-instance record a hit's custom data names (F_INST), or NO_INST for a traversal group.
@if(hwrt) fn hit_inst(custom: u32) -> u32 {
    return select(NO_INST, custom & (INSTANCE_BIT - 1u), has(F_INST) && (custom & INSTANCE_BIT) != 0u);
}

@if(hwrt) const INSTANCE_BIT: u32 = 0x800000u;

// Global triangle of a hit: a model instance's pool triangle (its cutout geometry 1 after the opaque one), or a
// traversal group's.
@if(hwrt) fn hit_tri(custom: u32, geometry: u32, prim: u32) -> u32 {
    if (has(F_INST) && (custom & INSTANCE_BIT) != 0u) {
        let r = instance_at(custom & (INSTANCE_BIT - 1u)).info;
        return r.x + select(0u, r.w, geometry == 1u) + prim;
    }
    return group_tri(custom, prim);
}

@if(hwrt) fn group_tri(custom: u32, prim: u32) -> u32 {
    if (has(F_HUGE)) { return P.group_first[custom >> 2u][custom & 3u] + prim; }
    return custom + prim;
}

// gpu.rs `KernelSwitches::strict`: a ray a ray query must not be given (not finite, or a length that is negative or NaN).
@if(hwrt && strict) fn ray_bad(o: vec3<f32>, d: vec3<f32>, tmax: f32) -> bool {
    let tb = bitcast<u32>(tmax);
    return non_finite(o) || non_finite(d) || (tb & 0x80000000u) != 0u || (tb & 0x7fffffffu) > 0x7f800000u;
}
