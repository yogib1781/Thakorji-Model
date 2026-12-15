// Joining shapes together and cutting holes (like a cookie cutter).
import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION } from 'three-bvh-csg';

// Copy a shape's surface and move it to where it sits in the design.
// If the shape was mirrored, flip each triangle so its outside still faces out.
export function bakeGeometry(geometry, matrix) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  }
  g.applyMatrix4(matrix);
  if (matrix.determinant() < 0) {
    for (const name of ['position', 'normal']) {
      const a = g.attributes[name];
      if (!a) continue;
      const arr = a.array;
      for (let i = 0; i < arr.length; i += 9) {
        for (let k = 0; k < 3; k++) {
          const t = arr[i + 3 + k]; arr[i + 3 + k] = arr[i + 6 + k]; arr[i + 6 + k] = t;
        }
      }
      a.needsUpdate = true;
    }
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;

// parts: [{ geometry, matrix, hole }]
// Returns { geometry, hole } with geometry in the same space the matrices point to.
export function combine(parts) {
  const solids = parts.filter(p => !p.hole);
  const holes = parts.filter(p => p.hole);
  const brushOf = p => {
    const b = new Brush(bakeGeometry(p.geometry, p.matrix));
    b.updateMatrixWorld();
    return b;
  };

  const union = list => {
    let acc = brushOf(list[0]);
    for (let i = 1; i < list.length; i++) {
      acc = evaluator.evaluate(acc, brushOf(list[i]), ADDITION);
    }
    return acc;
  };

  if (solids.length === 0) {
    return { geometry: union(holes).geometry, hole: true };
  }
  let result = union(solids);
  for (const h of holes) {
    result = evaluator.evaluate(result, brushOf(h), SUBTRACTION);
  }
  const geometry = result.geometry;
  if (!geometry.attributes.position || geometry.attributes.position.count === 0) {
    throw new Error('empty-result');
  }
  return { geometry, hole: false };
}
