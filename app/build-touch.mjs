import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const profile = 'node_modules/@webxr-input-profiles/assets/dist/profiles/oculus-touch';

function rotate([x, y, z, w], [vx, vy, vz]) {
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
}

export async function buildTouchMeshes(destination) {
  for (const hand of ['left', 'right']) {
    const source = await readFile(join(profile, hand + '.glb'));
    const jsonBytes = source.readUInt32LE(12);
    const gltf = JSON.parse(source.subarray(20, 20 + jsonBytes));
    const binary = source.subarray(28 + jsonBytes);
    const mesh = [];
    function read(index, i, count) {
      const accessor = gltf.accessors[index];
      const view = gltf.bufferViews[accessor.bufferView];
      const format = { 5123: ['readUInt16LE', 2], 5125: ['readUInt32LE', 4], 5126: ['readFloatLE', 4] }[accessor.componentType];
      if (!format || accessor.sparse) throw new Error('Unsupported Touch mesh accessor.');
      const [method, size] = format;
      const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + i * (view.byteStride ?? count * size);
      return Array.from({ length: count }, (_, component) => binary[method](start + component * size));
    }
    function visit(id, parent = []) {
      const node = gltf.nodes[id];
      if (node.matrix) throw new Error('Expected Touch mesh nodes with translation, rotation, and scale.');
      const transforms = [node, ...parent];
      if (node.mesh !== undefined) {
        for (const primitive of gltf.meshes[node.mesh].primitives) {
          const attributes = primitive.attributes;
          const count = gltf.accessors[primitive.indices].count;
          for (let i = 0; i < count; i++) {
            const [vertex] = read(primitive.indices, i, 1);
            let position = read(attributes.POSITION, vertex, 3);
            let normal = read(attributes.NORMAL, vertex, 3);
            for (const { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] } of transforms) {
              position = rotate(rotation, position.map((value, axis) => value * scale[axis]))
                .map((value, axis) => value + translation[axis]);
              normal = rotate(rotation, normal.map((value, axis) => value / scale[axis]));
            }
            mesh.push(...position, ...normal, ...read(attributes.TEXCOORD_0, vertex, 2));
          }
        }
      }
      for (const child of node.children ?? []) visit(child, transforms);
    }
    gltf.scenes[gltf.scene ?? 0].nodes.forEach(id => visit(id));
    const vertices = Buffer.alloc(mesh.length * 4);
    mesh.forEach((value, i) => vertices.writeFloatLE(value, i * 4));
    const textureIndex = gltf.materials[0].pbrMetallicRoughness.baseColorTexture.index;
    const image = gltf.images[gltf.textures[textureIndex].source];
    if (image.mimeType !== 'image/png') throw new Error('Expected the Touch controller base color as a PNG.');
    const { byteOffset = 0, byteLength } = gltf.bufferViews[image.bufferView];
    await writeFile(join(destination, 'touch-' + hand + '.mesh'), vertices);
    await writeFile(join(destination, 'touch-' + hand + '.png'), binary.subarray(byteOffset, byteOffset + byteLength));
  }
}
