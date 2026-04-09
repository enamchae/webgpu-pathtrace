import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import { Material, Matrix4, MeshPhysicalMaterial, Object3D, Scene, Vector3 } from "three";


const traverseChildren = (scene: Object3D, fn: (child: Object3D) => void) => {
    fn(scene);

    for (const child of scene.children) {
        traverseChildren(child, fn);
    }
};

const vec = (array: Float32Array, mat: Matrix4) => {
    const vec3 = new Vector3(array[0], array[1], array[2]).applyMatrix4(mat);
    return [vec3.x, -vec3.y, vec3.z];
};

export const loadGltfScene = async (url: string) => {
    const gltf: any = await new Promise((resolve, reject) => new GLTFLoader().load(url, resolve as any));

    let nMaterialBytes = 0;
    const materialMap = new Map<MeshPhysicalMaterial, number>();

    const rawTriangles: {
        v0: number[], v1: number[], v2: number[], materialIndex: number, 
        centroid: number[], min: number[], max: number[]
    }[] = [];

    traverseChildren(gltf.scene, child => {
        if (!Object.hasOwn(child, "geometry")) return;
        
        const mesh = child as any;
        if (!materialMap.has(mesh.material)) {
            materialMap.set(mesh.material, materialMap.size);
            nMaterialBytes += 48;
        }

        const pos = mesh.geometry.attributes.position.array;
        const index = mesh.geometry.index.array;
        const matIdx = materialMap.get(mesh.material)!;

        for (let i = 0; i < index.length; i += 3) {
            const v0 = vec(pos.slice(3 * index[i], 3 * index[i] + 3), child.matrix);
            const v1 = vec(pos.slice(3 * index[i + 1], 3 * index[i + 1] + 3), child.matrix);
            const v2 = vec(pos.slice(3 * index[i + 2], 3 * index[i + 2] + 3), child.matrix);
            
            const min = [
                Math.min(v0[0], v1[0], v2[0]),
                Math.min(v0[1], v1[1], v2[1]),
                Math.min(v0[2], v1[2], v2[2]),
            ];
            const max = [
                Math.max(v0[0], v1[0], v2[0]),
                Math.max(v0[1], v1[1], v2[1]),
                Math.max(v0[2], v1[2], v2[2]),
            ];
            const centroid = [
                (v0[0] + v1[0] + v2[0]) / 3,
                (v0[1] + v1[1] + v2[1]) / 3,
                (v0[2] + v1[2] + v2[2]) / 3,
            ];

            rawTriangles.push({ v0, v1, v2, materialIndex: matIdx, centroid, min, max });
        }
    });

    const bvhNodes: {min: number[], max: number[], leftFirst: number, triangleCount: number}[] = [];
    
    if (rawTriangles.length > 0) {
        bvhNodes.push({ min: [0,0,0], max: [0,0,0], leftFirst: 0, triangleCount: 0 }); // root
        
        const buildBvh = (nodeIdx: number, start: number, end: number) => {
            const node = bvhNodes[nodeIdx];
            
            let min = [Infinity, Infinity, Infinity];
            let max = [-Infinity, -Infinity, -Infinity];
            for (let i = start; i < end; i++) {
                const t = rawTriangles[i];
                min[0] = Math.min(min[0], t.min[0]);
                min[1] = Math.min(min[1], t.min[1]);
                min[2] = Math.min(min[2], t.min[2]);
                max[0] = Math.max(max[0], t.max[0]);
                max[1] = Math.max(max[1], t.max[1]);
                max[2] = Math.max(max[2], t.max[2]);
            }
            node.min = min;
            node.max = max;

            const count = end - start;
            if (count <= 2) { 
                node.leftFirst = start;
                node.triangleCount = count;
                return;
            }

            let axis = 0;
            if (max[1] - min[1] > max[0] - min[0]) axis = 1;
            if (max[2] - min[2] > max[axis] - min[axis]) axis = 2;

            rawTriangles.slice(start, end)
                .sort((a, b) => a.centroid[axis] - b.centroid[axis])
                .forEach((t, i) => rawTriangles[start + i] = t);
            
            const mid = start + Math.floor(count / 2);

            const leftChildIdx = bvhNodes.length;
            bvhNodes.push({ min: [0,0,0], max: [0,0,0], leftFirst: 0, triangleCount: 0 }); // left
            const rightChildIdx = bvhNodes.length;
            bvhNodes.push({ min: [0,0,0], max: [0,0,0], leftFirst: 0, triangleCount: 0 }); // right

            node.leftFirst = leftChildIdx;
            node.triangleCount = 0; // internal

            buildBvh(leftChildIdx, start, mid);
            buildBvh(rightChildIdx, mid, end);
        };

        buildBvh(0, 0, rawTriangles.length);
    } else {
        bvhNodes.push({ min: [0,0,0], max: [0,0,0], leftFirst: 0, triangleCount: 0 }); // dummy root
    }

    const triangles = new ArrayBuffer(rawTriangles.length * 48);
    for (let i = 0; i < rawTriangles.length; i++) {
        const t = rawTriangles[i];
        const offset = i * 48;
        new Float32Array(triangles, offset).set(t.v0);
        new Float32Array(triangles, offset + 16).set(t.v1);
        new Float32Array(triangles, offset + 32).set(t.v2);
        new Uint32Array(triangles, offset + 12).set([t.materialIndex]);
    }

    const bvhNodesBuffer = new ArrayBuffer(bvhNodes.length * 32);
    for (let i = 0; i < bvhNodes.length; i++) {
        const n = bvhNodes[i];
        const offset = i * 32;
        new Float32Array(bvhNodesBuffer, offset).set([
            n.min[0], n.min[1], n.min[2], 
        ]);
        new Uint32Array(bvhNodesBuffer, offset + 12).set([n.leftFirst]);
        new Float32Array(bvhNodesBuffer, offset + 16).set([
            n.max[0], n.max[1], n.max[2], 
        ]);
        new Uint32Array(bvhNodesBuffer, offset + 28).set([n.triangleCount]);
    }

    const materials = new ArrayBuffer(nMaterialBytes);
    for (const [material, i] of materialMap) {
        new Float32Array(materials, i * 48).set([
            material.color.r,
            material.color.g,
            material.color.b,
            Object.hasOwn(material, "_transmission") ? 1 - (material as any)._transmission : 1,

            material.emissive.r * material.emissiveIntensity,
            material.emissive.g * material.emissiveIntensity,
            material.emissive.b * material.emissiveIntensity,
            [material.emissiveIntensity, material.emissive.r, material.emissive.g, material.emissive.b].every(c => c > 0) ? 1 : 0,

            material.roughness,
            0,
            0,
            0,
        ]);
    }

    return {
        bvhNodes: bvhNodesBuffer,
        triangles,
        materials,
    };
};