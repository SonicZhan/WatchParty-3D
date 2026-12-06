'use strict';
(() => {
  const slots = Object.freeze({ head: '帽子', face: '眼镜', body: '衣服', legs: '裤子' });
  const items = Object.freeze({
    'top-hat': Object.freeze({ name: '黑色礼帽', slot: 'head', mark: '帽', mesh: 'top-hat', colors: [0x594659, 0x26202d] }),
    'red-hat': Object.freeze({ name: '酒红礼帽', slot: 'head', mark: '帽', mesh: 'top-hat', colors: [0xc18a63, 0x762436] }),
    sunglasses: Object.freeze({ name: '金框眼镜', slot: 'face', mark: '镜', mesh: 'sunglasses', colors: [0xc19a49, 0x594931] })
  });
  const cache = new Map();
  function load(mesh) {
    if (!cache.has(mesh)) {
      cache.set(mesh, fetch('assets/gear/' + mesh + '.json').then(response => {
        if (!response.ok) throw Error('Equipment geometry HTTP ' + response.status);
        return response.json();
      }).then(parts => parts.map(({ positions, normals, indices }) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setIndex(indices);
        if (normals) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
        else geometry.computeVertexNormals();
        return geometry;
      })).catch(error => { cache.delete(mesh); throw error; }));
    }
    return cache.get(mesh);
  }
  function create(id) {
    if (!Object.hasOwn(items, id)) return null;
    const item = items[id];
    const root = new THREE.Group();
    root.name = 'gear:' + id;
    const materials = item.colors.map((color, index) => new THREE.MeshStandardMaterial({
      color, roughness: .62, metalness: item.slot === 'face' ? .27 : .04,
      ...(item.slot === 'face' && index === 1
        ? { transparent: true, opacity: .25, depthWrite: false, side: THREE.DoubleSide }
        : {})
    }));
    let disposed = false;
    const ready = load(item.mesh).then(parts => {
      if (disposed) return;
      parts.forEach((geometry, index) => {
        const mesh = new THREE.Mesh(geometry, materials[index]);
        mesh.castShadow = !materials[index].transparent;
        root.add(mesh);
      });
    }).catch(console.error);
    return { root, ready, dispose() {
      disposed = true;
      root.removeFromParent();
      materials.forEach(material => material.dispose());
    }};
  }
  window.cinemaGear = { slots, items, create };
})();
