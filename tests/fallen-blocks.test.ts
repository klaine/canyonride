import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFallenShape, FALLEN_SHAPE_KINDS } from '../src/world/FallenBlockShapes';

// Fallen cliff blocks: broken-rock polyhedra, not boxes, that fill the unit box the seating code assumes.
for (const kind of FALLEN_SHAPE_KINDS) {
  for (const detail of [2, 1] as const) {
    test(`fallen shape ${kind} (detail ${detail}): fits the unit box, closed, outward, modest`, () => {
      const m = buildFallenShape(kind, 1111, detail);
      const P = m.positions;
      const nV = P.length / 3;
      assert.ok(nV <= (detail === 2 ? 420 : 120), `${kind}: ${nV} vertices`);
      for (let a = 0; a < 3; a++) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = a; i < P.length; i += 3) {
          lo = Math.min(lo, P[i]);
          hi = Math.max(hi, P[i]);
        }
        assert.ok(Math.abs(lo + 0.5) < 1e-5 && Math.abs(hi - 0.5) < 1e-5, `${kind}: axis ${a} spans ${lo}..${hi}`);
      }
      // Watertight: every edge (by position) is used by exactly two triangles, once in each direction
      const key = (v: number) => `${Math.round(P[v * 3] * 1e4)},${Math.round(P[v * 3 + 1] * 1e4)},${Math.round(P[v * 3 + 2] * 1e4)}`;
      const edges = new Map<string, number>();
      let vol = 0;
      for (let t = 0; t < m.index.length; t += 3) {
        const tri = [m.index[t], m.index[t + 1], m.index[t + 2]];
        for (let e = 0; e < 3; e++) {
          const k = `${key(tri[e])}>${key(tri[(e + 1) % 3])}`;
          edges.set(k, (edges.get(k) ?? 0) + 1);
        }
        const [a, b, c] = tri.map((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }
      for (const [k, n] of edges) {
        const [p, q] = k.split('>');
        assert.equal(n, 1, `${kind}: edge ${k} used ${n} times one way`);
        assert.equal(edges.get(`${q}>${p}`), 1, `${kind}: open edge ${k}`);
      }
      assert.ok(vol > 0.25 && vol < 1, `${kind}: volume ${vol} (outward winding, not a sliver)`);
      for (let i = 0; i < m.ao.length; i++) assert.ok(m.ao[i] >= 0.7 && m.ao[i] <= 1);
    });
  }
  test(`fallen shape ${kind}: not a box (no parallel sides, at least 8 faces)`, () => {
    const m = buildFallenShape(kind, 1111, 2);
    assert.ok(m.faceNormals.length >= 8, `${kind}: ${m.faceNormals.length} faces`);
    let parallel = 0;
    for (let i = 0; i < m.faceNormals.length; i++) {
      for (let j = i + 1; j < m.faceNormals.length; j++) {
        const [a, b] = [m.faceNormals[i], m.faceNormals[j]];
        if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < -0.9995) parallel++;
      }
    }
    // (a slab's two bedding faces may be parallel; nothing else is)
    assert.ok(parallel <= (kind === 'slab' ? 1 : 0), `${kind}: ${parallel} parallel face pairs`);
    assert.deepEqual(buildFallenShape(kind, 1111, 2).positions, m.positions, 'deterministic');
  });
}
