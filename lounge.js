'use strict';

function buildLounge(scene) {
  const plan = window.CINEMA_PLAN;
  const { seats, floorHeight, bounds, stageFrontZ, stageHeight, ceilingY } = plan;
  const { minX, maxX, minZ, maxZ } = bounds;
  const width = maxX - minX, depth = maxZ - minZ, centerX = (minX + maxX) / 2;
  const sideX = (side, z) => plan.sideX ? plan.sideX(side, z) :
    plan.halfWidthAt ? centerX + side * plan.halfWidthAt(z) : side < 0 ? minX : maxX;
  const room = new THREE.Group();
  room.name = 'NFT1 auditorium';
  scene.add(room);

  const standard = (color, roughness = 0.8, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, ...extra });
  const physical = (color, roughness = 0.45, extra = {}) =>
    new THREE.MeshPhysicalMaterial({ color, roughness, ...extra });
  const finish = (asset, options) => window.cinemaVisuals?.material(asset, options) ??
    standard(options.color, options.roughness);
  const unlit = (color, extra = {}) =>
    new THREE.MeshBasicMaterial({ color, toneMapped: false, ...extra });

  const black = standard(0x131216, 0.86);
  const masking = standard(0x171319, 0.98);
  const iron = standard(0x23232a, 0.40, { metalness: 0.62 });
  const darkMetal = standard(0x191920, 0.36, { metalness: 0.72 });
  const panel = standard(0x282429, 0.93);
  const grille = standard(0x1f1c22, 0.96);
  const veneer = finish('Wood028', {
    color: 0x5c3c28, tint: 0x86614d, roughness: 0.72, repeat: [1, 2], normal: 0.24
  });
  const slatWood = finish('Wood028', {
    color: 0x67432c, tint: 0x997056, roughness: 0.64, repeat: [1, 4], normal: 0.22
  });
  const brass = standard(0xc3a374, 0.30, { metalness: 0.82 });
  const brushedSteel = standard(0xaeb3be, 0.28, { metalness: 0.85 });
  const plaqueBack = standard(0x201c1c, 0.42, { metalness: 0.48 });
  const backShell = physical(0x1a181e, 0.42, { metalness: 0.16, clearcoat: 0.28, clearcoatRoughness: 0.36 });
  const boothGlass = physical(0x10141c, 0.08, {
    metalness: 0.12, reflectivity: 0.95, clearcoat: 1.0, clearcoatRoughness: 0.06
  });
  const stepEdge = standard(0x6c6258, 0.56, { metalness: 0.45, emissive: 0x3b2915, emissiveIntensity: 0.22 });
  const redLight = unlit(0x6b1d24);
  const warmLight = unlit(0xb58d58);
  const stepLed = unlit(0x9b6630);

  const dummy = new THREE.Object3D();
  const box = new THREE.BoxGeometry();
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 16);

  // Static architectural parts and repeated seat components are grouped by geometry and finish.
  // Optional `detail` flag marks fine trim batches hidden on 'low' material preset.
  const batches = new Map();
  const detailMeshes = [];
  function instance(geometry, material, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0, detail = false) {
    let groups = batches.get(geometry);
    if (!groups) batches.set(geometry, groups = new Map());
    const key = detail ? 'detail' : 'base';
    let byMat = groups.get(key);
    if (!byMat) groups.set(key, byMat = new Map());
    let list = byMat.get(material);
    if (!list) byMat.set(material, list = []);
    dummy.position.set(x, y, z);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    list.push(dummy.matrix.clone());
  }
  function slab(material, x, y, z, w, h, d, detail = false) {
    instance(box, material, x, y, z, w, h, d, 0, 0, 0, detail);
  }
  function standalone(geometry, material, x, y, z, receiveShadow = true) {
    const object = new THREE.Mesh(geometry, material);
    object.position.set(x, y, z);
    object.receiveShadow = receiveShadow;
    room.add(object);
    return object;
  }
  function texture(w, h, paint, anisotropy = 4) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    paint(c.getContext('2d'), w, h);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = anisotropy;
    return map;
  }

  // Sculpted helper geometries (all reused via InstancedMesh -> 0 external download bytes).
  function roundedRectShape(w, h, r) {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2, rad = Math.min(r, w / 2, h / 2);
    s.moveTo(x + rad, y);
    s.lineTo(x + w - rad, y);
    s.quadraticCurveTo(x + w, y, x + w, y + rad);
    s.lineTo(x + w, y + h - rad);
    s.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    s.lineTo(x + rad, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - rad);
    s.lineTo(x, y + rad);
    s.quadraticCurveTo(x, y, x + rad, y);
    return s;
  }

  // Soft radial shadow disc under each seat (smooth penumbra instead of flat dark circle).
  const underSeatTex = texture(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, w * 0.12, w / 2, h / 2, w * 0.49);
    grad.addColorStop(0, 'rgba(6,5,8,0.72)');
    grad.addColorStop(0.55, 'rgba(8,6,10,0.44)');
    grad.addColorStop(1, 'rgba(8,6,10,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  }, 1);
  const underSeatMat = new THREE.MeshBasicMaterial({
    map: underSeatTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1
  });

  // Soft warm glow sprite texture for sconces, ceiling downlights and wall wash (restrained dark cinema).
  const haloTex = texture(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(210,168,110,0.26)');
    grad.addColorStop(0.35, 'rgba(190,140,82,0.09)');
    grad.addColorStop(1, 'rgba(170,120,64,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  }, 1);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide
  });

  const carpet = finish('Fabric028', {
    color: 0x453b42, tint: 0x6a5b66, roughness: 0.98, repeat: [24, 18], normal: 0.42
  });
  const stageFloor = finish('Wood028', {
    color: 0x3f2d24, tint: 0x8a7668, roughness: 0.46, normal: 0.24
  });
  // Real-time blurred mirror reflection of the live giant screen on the polished walnut stage floor.
  const reflFallbackTex = new THREE.DataTexture(new Uint8Array([36, 48, 66, 255]), 1, 1);
  reflFallbackTex.needsUpdate = true;
  const stageReflUniforms = {
    uScreenMap: { value: reflFallbackTex },
    uHasVideo: { value: 0.0 },
    uFallbackColor: { value: new THREE.Color(0x9ab8dc) },
    uStrength: { value: 0.44 },
    uScreenRect: { value: new THREE.Vector4(plan.screen.x, plan.screen.y, plan.screen.z + plan.screen.sag * 0.35, plan.screen.width) },
    uScreenHeight: { value: plan.screen.height }
  };
  stageFloor.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, stageReflUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vReflWorldPos;
        varying vec3 vReflWorldNormal;
      `)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vReflWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vReflWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uScreenMap;
        uniform float uHasVideo;
        uniform vec3 uFallbackColor;
        uniform float uStrength;
        uniform vec4 uScreenRect;
        uniform float uScreenHeight;
        varying vec3 vReflWorldPos;
        varying vec3 vReflWorldNormal;
      `)
      .replace('#include <dithering_fragment>', `
        if (uStrength > 0.001 && vReflWorldNormal.y > 0.72) {
          vec3 V = normalize(cameraPosition - vReflWorldPos);
          vec3 R = reflect(-V, vec3(0.0, 1.0, 0.0));
          if (R.z < -0.02) {
            float t = (uScreenRect.z - vReflWorldPos.z) / R.z;
            if (t > 0.0 && t < 32.0) {
              vec3 hit = vReflWorldPos + R * t;
              float u = (hit.x - uScreenRect.x) / uScreenRect.w + 0.5;
              float v = (hit.y - (uScreenRect.y - uScreenHeight * 0.5)) / uScreenHeight;
              float edgeU = smoothstep(-0.04, 0.04, u) * (1.0 - smoothstep(0.96, 1.04, u));
              float edgeV = smoothstep(-0.04, 0.05, v) * (1.0 - smoothstep(0.95, 1.04, v));
              float mask = edgeU * edgeV;
              if (mask > 0.001) {
                vec2 suv = clamp(vec2(u, v), vec2(0.01), vec2(0.99));
                float blur = 0.014 + 0.007 * clamp(vReflWorldPos.z - uScreenRect.z, 0.0, 6.0);
                vec3 col;
                if (uHasVideo > 0.5) {
                  vec3 s0 = texture2D(uScreenMap, suv).rgb;
                  vec3 s1 = texture2D(uScreenMap, clamp(suv + vec2(blur, blur * 1.4), 0.005, 0.995)).rgb;
                  vec3 s2 = texture2D(uScreenMap, clamp(suv + vec2(-blur, blur * 1.4), 0.005, 0.995)).rgb;
                  vec3 s3 = texture2D(uScreenMap, clamp(suv + vec2(blur * 0.7, -blur * 1.1), 0.005, 0.995)).rgb;
                  vec3 s4 = texture2D(uScreenMap, clamp(suv + vec2(-blur * 0.7, -blur * 1.1), 0.005, 0.995)).rgb;
                  col = (s0 * 0.32 + (s1 + s2 + s3 + s4) * 0.17);
                  col = pow(max(col, vec3(0.0)), vec3(1.48));
                } else {
                  float centerGlow = 0.65 + 0.35 * (1.0 - length((suv - 0.5) * 1.4));
                  col = uFallbackColor * 0.38 * centerGlow;
                }
                float fresnel = 0.20 + 0.80 * pow(1.0 - max(V.y, 0.0), 3.0);
                float distFade = exp(-max(0.0, vReflWorldPos.z - uScreenRect.z) * 0.20);
                float plank = 0.84 + 0.16 * sin(vReflWorldPos.x * 18.0 + sin(vReflWorldPos.z * 2.5));
                float gloss = clamp(1.2 - roughnessFactor, 0.2, 1.0);
                gl_FragColor.rgb += col * mask * fresnel * distFade * plank * gloss * uStrength;
              }
            }
          }
        }
        #include <dithering_fragment>
      `);
  };
  const stageReflection = {
    setVideoTexture(tex) {
      stageReflUniforms.uScreenMap.value = tex || reflFallbackTex;
      stageReflUniforms.uHasVideo.value = tex ? 1.0 : 0.0;
    },
    setColor(color) { stageReflUniforms.uFallbackColor.value.copy(color); },
    setStrength(v) { stageReflUniforms.uStrength.value = v; }
  };
  slab(carpet, centerX, -0.11, (minZ + maxZ) / 2, width, 0.22, depth);

  const rows = Array.from(new Set(seats.map(s => s.row)))
    .map(row => seats.filter(s => s.row === row).sort((a, b) => a.x - b.x));

  function aisleCenters(z) {
    let nearest = rows[0], distance = Infinity;
    for (const row of rows) {
      const dz = Math.abs(row[Math.floor(row.length / 2)].z - z);
      if (dz < distance) { distance = dz; nearest = row; }
    }
    const x = [];
    for (let i = 1; i < nearest.length; i++) {
      const gap = nearest[i].x - nearest[i - 1].x;
      if (gap > 1.0 && gap < 2.6) x.push((nearest[i].x + nearest[i - 1].x) / 2);
    }
    return x;
  }

  // Tiered stadium carpet treads + continuous aisle step nosings + under-lip LEDs.
  const treadPositions = [], treadUVs = [];
  function quad(a, b, c, d) {
    for (const p of [a, b, c, a, c, d]) {
      treadPositions.push(...p);
      treadUVs.push(p[0] / width, (p[2] + p[1]) / depth);
    }
  }
  function treadLimit(side, zAt) {
    let near = centerX, far = side < 0 ? minX : maxX;
    for (let i = 0; i < 16; i++) {
      const x = (near + far) / 2;
      if (side * (x - sideX(side, zAt(x))) <= 0) near = x;
      else far = x;
    }
    return near;
  }

  const rowMarkerEntries = [];
  let previousTop = 0;
  for (let stepIdx = 0; stepIdx < plan.steps.length; stepIdx++) {
    const step = plan.steps[stepIdx];
    const { frontZ, backZ, topY } = step;
    if (topY <= 0 || backZ <= frontZ) continue;
    const front = x => step.frontZAt ? step.frontZAt(x) : frontZ;
    const back = x => step.backZAt ? step.backZAt(x) : backZ;
    const fl = treadLimit(-1, front), fr = treadLimit(1, front);
    const bl = treadLimit(-1, back), br = treadLimit(1, back);
    for (let i = 0; i < 96; i++) {
      const x0 = fl + (fr - fl) * i / 96, x1 = fl + (fr - fl) * (i + 1) / 96;
      const xb0 = bl + (br - bl) * i / 96, xb1 = bl + (br - bl) * (i + 1) / 96;
      const a = [x0, topY, front(x0)], b = [x1, topY, front(x1)];
      quad(a, [xb0, topY, back(xb0)], [xb1, topY, back(xb1)], b);
      quad(a, b, [x1, previousTop, b[2]], [x0, previousTop, a[2]]);
    }
    const aisles = aisleCenters(frontZ);
    for (const x of [fl + 0.36, ...aisles, fr - 0.36]) {
      const angle = -Math.atan2(front(x + 0.02) - front(x - 0.02), 0.04);
      const isAisle = aisles.includes(x);
      const barWidth = isAisle ? 0.92 : 0.46;
      instance(box, stepEdge, x, topY + 0.005, front(x) + 0.028, barWidth, 0.010, 0.048, 0, angle);
      // Pinpoint recessed warm LED dots under each step edge (authentic dark cinema guide lights).
      const dotCount = isAisle ? 5 : 3;
      const dotSpan = barWidth * 0.76;
      const coA = Math.cos(angle), siA = Math.sin(angle);
      for (let d = 0; d < dotCount; d++) {
        const offset = -dotSpan * 0.5 + (dotSpan * d) / (dotCount - 1);
        const dx = x + coA * offset;
        const dz = front(dx) - 0.004;
        instance(cylinder, stepLed, dx, topY - 0.032, dz, 0.011, 0.007, 0.011, Math.PI / 2, angle, 0);
      }
      if (isAisle && stepIdx < plan.rows.length) {
        rowMarkerEntries.push({
          label: plan.rows[stepIdx].label,
          x: x + (x < 0 ? 0.50 : -0.50),
          y: topY + 0.009,
          z: front(x) + 0.075,
          angle
        });
      }
    }
    previousTop = topY;
  }
  if (treadPositions.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(treadPositions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(treadUVs, 2));
    g.computeVertexNormals();
    standalone(g, carpet, 0, 0, 0);
  }

  // Dim low-glare amber floor row markers along both aisles.
  if (rowMarkerEntries.length) {
    const rowLabels = Array.from(new Set(rowMarkerEntries.map(r => r.label)));
    const markerTex = texture(64 * rowLabels.length, 64, (g) => {
      g.fillStyle = '#0f0d0f';
      g.fillRect(0, 0, 64 * rowLabels.length, 64);
      g.strokeStyle = '#523b20';
      g.lineWidth = 3;
      g.font = '700 34px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      rowLabels.forEach((lbl, idx) => {
        g.strokeRect(idx * 64 + 7, 7, 50, 50);
        g.fillStyle = '#805e33';
        g.fillText(lbl, idx * 64 + 32, 34);
      });
    }, 4);
    const mp = [], muv = [], mix = [];
    rowMarkerEntries.forEach((m, i) => {
      const idx = rowLabels.indexOf(m.label);
      const co = Math.cos(m.angle), si = Math.sin(m.angle);
      const half = 0.042;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const lx = (u - 0.5) * 2 * half, lz = (0.5 - v) * 2 * half;
        mp.push(m.x + co * lx + si * lz, m.y, m.z - si * lx + co * lz);
        muv.push((idx + u) / rowLabels.length, v);
      }
      const q = i * 4;
      mix.push(q, q + 1, q + 2, q, q + 2, q + 3);
    });
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(mp, 3));
    mg.setAttribute('uv', new THREE.Float32BufferAttribute(muv, 2));
    mg.setIndex(mix);
    mg.computeVertexNormals();
    standalone(mg, new THREE.MeshStandardMaterial({
      map: markerTex, roughness: 0.85, emissiveMap: markerTex, emissive: 0x6b471e, emissiveIntensity: 0.45
    }), 0, 0, 0, false);
  }

  const rearFloor = floorHeight(centerX, maxZ - 0.03);
  const ceilingAt = z => plan.ceilingAt ? plan.ceilingAt(z) : ceilingY;
  const wallHeight = Math.max(ceilingAt(minZ), ceilingAt(maxZ)) + 0.32;
  slab(panel, minX - 0.09, wallHeight / 2, (minZ + maxZ) / 2, 0.18, wallHeight, depth);
  slab(panel, maxX + 0.09, wallHeight / 2, (minZ + maxZ) / 2, 0.18, wallHeight, depth);
  slab(black, centerX, wallHeight / 2, minZ - 0.09, width, wallHeight, 0.18);
  slab(grille, centerX, wallHeight / 2, maxZ + 0.09, width, wallHeight, 0.18);

  // Dim cinema EXIT lightbox texture (0 external files).
  const exitTex = texture(256, 96, (g, w, h) => {
    g.fillStyle = '#0a1f15';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#3d9968';
    g.lineWidth = 5;
    g.strokeRect(5, 5, w - 10, h - 10);
    // Stylized running-man pictogram on the left.
    g.fillStyle = '#59ba86';
    g.beginPath(); g.arc(46, 28, 7, 0, Math.PI * 2); g.fill();
    g.lineWidth = 5; g.strokeStyle = '#59ba86'; g.lineCap = 'round';
    g.beginPath();
    g.moveTo(46, 36); g.lineTo(42, 56);
    g.moveTo(45, 42); g.lineTo(60, 48);
    g.moveTo(45, 42); g.lineTo(31, 47);
    g.moveTo(42, 56); g.lineTo(56, 74);
    g.moveTo(42, 56); g.lineTo(29, 73);
    g.stroke();
    g.font = '800 38px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#6ec997';
    g.fillText('EXIT', 162, 50);
  }, 4);
  const exitFaceMat = new THREE.MeshBasicMaterial({ map: exitTex, toneMapped: false });

  // Sculpted trapezoidal surround speaker cabinet geometry.
  const speakerShape = new THREE.Shape();
  speakerShape.moveTo(-0.20, -0.32);
  speakerShape.lineTo(0.20, -0.32);
  speakerShape.lineTo(0.23, 0.32);
  speakerShape.lineTo(-0.23, 0.32);
  speakerShape.closePath();
  const speakerBodyGeo = new THREE.ExtrudeGeometry(speakerShape, {
    depth: 0.22, curveSegments: 3, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 1
  });
  speakerBodyGeo.center();

  const speakerBack = standard(0x28262b, 0.62, { metalness: 0.18 });
  const speakerFront = standard(0x141317, 0.88);
  const surroundCone = new THREE.CircleGeometry(1, 20);
  const haloPlane = new THREE.PlaneGeometry(0.68, 0.68);
  const exitFacePlane = new THREE.PlaneGeometry(0.42, 0.155);

  // Side walls: acoustic panels, vertical walnut wood slats, architectural wall sconces, surround speakers & exit alcoves.
  for (const side of [-1, 1]) {
    const bays = Math.max(6, Math.round(depth / 2.25));
    const segments = Math.ceil(depth / 0.14);
    for (let i = 0; i < segments; i++) {
      const z0 = minZ + depth * i / segments, z1 = minZ + depth * (i + 1) / segments;
      const x0 = sideX(side, z0), x1 = sideX(side, z1);
      instance(box, panel, (x0 + x1) * 0.5 + side * 0.045, wallHeight * 0.5, (z0 + z1) * 0.5,
        0.10, wallHeight, Math.hypot(x1 - x0, z1 - z0) + 0.018, 0, Math.atan2(x1 - x0, z1 - z0));
    }
    function wallPiece(g, m, z, y, inset, sx, sy, sz, rx = 0, ry = 0, rz = 0, detail = false) {
      const slope = (sideX(side, z + 0.02) - sideX(side, z - 0.02)) / 0.04;
      instance(g, m, sideX(side, z) - side * inset, y, z, sx, sy, sz, rx, ry + Math.atan(slope), rz, detail);
    }
    for (let i = 0; i < bays; i++) {
      const z = minZ + (i + 0.5) * depth / bays;
      const wall = sideX(side, z);
      const base = floorHeight(wall, z);
      const ceil = ceilingAt(z);
      const h = Math.max(1.2, ceil - base - 0.42);
      const sideLength = Math.hypot(depth / bays, sideX(side, z + depth / bays / 2) - sideX(side, z - depth / bays / 2));

      if (z < maxZ - 2.6) {
        // Wainscot dark baseboard & acoustic dado rail.
        wallPiece(box, black, z, base + 0.11, 0.04, 0.06, 0.22, sideLength - 0.03);
        wallPiece(box, brass, z, base + 1.18, 0.055, 0.024, 0.024, sideLength - 0.04, 0, 0, 0, true);

        const isWoodBay = i % 2 === 0;
        wallPiece(box, isWoodBay ? veneer : grille, z, base + h * 0.5 + 0.22, 0.032, 0.055, h, sideLength - 0.06);

        // Vertical walnut acoustic slats on wood bays (detailed architectural rhythm).
        if (isWoodBay && i > 0) {
          const slatCount = 7;
          const usable = sideLength - 0.22;
          for (let s = 0; s < slatCount; s++) {
            const sz = z - usable * 0.5 + (usable * s) / (slatCount - 1);
            const sb = floorHeight(sideX(side, sz), sz);
            const sh = Math.max(1, ceilingAt(sz) - sb - 0.48);
            wallPiece(box, slatWood, sz, sb + sh * 0.5 + 0.24, 0.072, 0.042, sh, 0.052, 0, 0, 0, true);
          }
        }
      }

      // Vertical shadow-gap pilaster between bays (side-wall cylindrical sconces removed per review).
      const pilasterZ = z - depth / bays * 0.5;
      if (pilasterZ > minZ + 1.4 && pilasterZ < maxZ - 2.2) {
        const pb = floorHeight(sideX(side, pilasterZ), pilasterZ);
        const ph = Math.max(1.2, ceilingAt(pilasterZ) - pb - 0.35);
        wallPiece(box, black, pilasterZ, pb + ph * 0.5 + 0.18, 0.065, 0.08, ph, 0.11);
      }

      // Sculpted cinema surround speaker mounted high on acoustic bays.
      if (i > 0 && i % 2 === 1 && z < maxZ - 2.4) {
        const y = base + (ceil - base) * 0.62;
        wallPiece(box, iron, z, y + 0.04, 0.095, 0.12, 0.06, 0.08, 0, 0, 0, true);
        wallPiece(speakerBodyGeo, speakerBack, z, y, 0.18, 1, 1, 1, 0, -side * Math.PI / 2, -side * 0.16);
        wallPiece(box, speakerFront, z, y - 0.015, 0.30, 0.018, 0.56, 0.37, 0, 0, -side * 0.16);
        wallPiece(surroundCone, darkMetal, z, y - 0.09, 0.315, 0.125, 0.125, 1, 0, -side * Math.PI / 2, 0, true);
        wallPiece(surroundCone, darkMetal, z, y + 0.12, 0.315, 0.072, 0.055, 1, 0, -side * Math.PI / 2, 0, true);
      }
    }

    // Recessed emergency exit doors with panic push-bar and glowing EXIT lightbox.
    for (const z of [Math.min(stageFrontZ + 1.15, maxZ - 3.2), maxZ - 1.25]) {
      const base = floorHeight(sideX(side, z), z);
      wallPiece(box, black, z, base + 1.10, 0.075, 0.12, 2.20, 1.24);
      wallPiece(box, darkMetal, z, base + 1.07, 0.115, 0.045, 2.12, 1.12);
      wallPiece(box, panel, z, base + 1.05, 0.132, 0.025, 2.04, 1.02);
      // Panic push-bar & mounting brackets.
      wallPiece(box, darkMetal, z - 0.36, base + 0.96, 0.165, 0.055, 0.065, 0.045, 0, 0, 0, true);
      wallPiece(box, darkMetal, z + 0.36, base + 0.96, 0.165, 0.055, 0.065, 0.045, 0, 0, 0, true);
      wallPiece(cylinder, brushedSteel, z, base + 0.96, 0.192, 0.015, 0.74, 0.015, Math.PI / 2, 0, 0);
      // EXIT illuminated lightbox.
      wallPiece(box, darkMetal, z, base + 2.34, 0.135, 0.055, 0.19, 0.46);
      wallPiece(exitFacePlane, exitFaceMat, z, base + 2.34, 0.165, 1, 1, 1, 0, -side * Math.PI / 2);
    }
  }

  // Rear projection booth soffit & angled anti-glare observation windows.
  const boothDepth = Math.min(2.0, depth * 0.12), boothWidth = width * 0.58;
  const soffitBottom = rearFloor + 2.65;
  if (ceilingAt(maxZ) > soffitBottom + 0.2) {
    const soffitHeight = ceilingAt(maxZ) - soffitBottom + 0.08;
    slab(grille, centerX, soffitBottom + soffitHeight * 0.5, maxZ - boothDepth * 0.5, boothWidth, soffitHeight, boothDepth);
    slab(black, centerX, soffitBottom + 0.04, maxZ - boothDepth, boothWidth, 0.09, 0.065);
    slab(brass, centerX, soffitBottom + 0.01, maxZ - boothDepth - 0.02, boothWidth - 0.1, 0.018, 0.022, true);
  }
  const boothWinY = Math.min(ceilingY - 0.55, rearFloor + 2.42);
  slab(black, centerX, boothWinY, maxZ - 0.04, 3.8, 0.62, 0.11);
  slab(brass, centerX, boothWinY - 0.31, maxZ - 0.085, 3.82, 0.022, 0.04, true);
  slab(brass, centerX, boothWinY + 0.31, maxZ - 0.085, 3.82, 0.022, 0.04, true);
  for (const x of [-1, 0, 1]) {
    slab(darkMetal, centerX + x * 1.02, boothWinY, maxZ - 0.07, 0.82, 0.42, 0.05);
    instance(box, boothGlass, centerX + x * 1.02, boothWinY, maxZ - 0.095, 0.74, 0.35, 0.014, 0.09, 0, 0);
  }
  // Projection booth interior silhouette: digital cinema projector chassis, lens barrel & tiny status LEDs.
  const boothGreenLed = unlit(0x2d8a55);
  const boothAmberLed = unlit(0x9a6424);
  slab(iron, centerX, boothWinY - 0.03, maxZ + 0.04, 0.56, 0.28, 0.22, true);
  instance(cylinder, darkMetal, centerX, boothWinY, maxZ - 0.045, 0.090, 0.06, 0.090, Math.PI / 2, 0, 0, true);
  instance(cylinder, brass, centerX, boothWinY, maxZ - 0.068, 0.068, 0.014, 0.068, Math.PI / 2, 0, 0, true);
  instance(cylinder, warmLight, centerX, boothWinY, maxZ - 0.074, 0.044, 0.008, 0.044, Math.PI / 2, 0, 0, true);
  instance(box, boothGreenLed, centerX + 0.20, boothWinY + 0.05, maxZ - 0.055, 0.014, 0.014, 0.008, 0, 0, 0, true);
  instance(box, boothAmberLed, centerX + 0.23, boothWinY + 0.05, maxZ - 0.055, 0.014, 0.014, 0.008, 0, 0, 0, true);
  // Sleek dark-metal + brass architectural handrails along side-wall walkway edges.
  for (const side of [-1, 1]) {
    const railZStart = 5.4, railZEnd = 14.4, railPosts = 5;
    for (let p = 0; p < railPosts; p++) {
      const rz = railZStart + (railZEnd - railZStart) * p / (railPosts - 1);
      const rx = sideX(side, rz) - side * 0.24;
      const ry = floorHeight(rx, rz);
      instance(cylinder, darkMetal, rx, ry + 0.44, rz, 0.018, 0.88, 0.018, 0, 0, 0, true);
      instance(cylinder, brass, rx, ry + 0.88, rz, 0.024, 0.020, 0.024, 0, 0, 0, true);
      if (p < railPosts - 1) {
        const nz = railZStart + (railZEnd - railZStart) * (p + 1) / (railPosts - 1);
        const nx = sideX(side, nz) - side * 0.24;
        const ny = floorHeight(nx, nz);
        const seg = new THREE.Vector3(nx - rx, ny - ry, nz - rz);
        const len = seg.length();
        const midX = (rx + nx) * 0.5, midY = (ry + ny) * 0.5 + 0.88, midZ = (rz + nz) * 0.5;
        instance(cylinder, brass, midX, midY, midZ, 0.016, len, 0.016,
          Math.PI / 2 - Math.atan2(seg.y, Math.hypot(seg.x, seg.z)), Math.atan2(seg.x, seg.z), 0, true);
      }
    }
  }

  // Curved giant screen, walkable stage apron & steps.
  const specification = plan.screen;
  const { x: screenX, y: screenY, z: screenZ, width: sw, height: sh } = specification;
  const screenGeometry = new THREE.PlaneGeometry(sw, sh, 40, 1);
  const screenVertices = screenGeometry.attributes.position;
  for (let i = 0; i < screenVertices.count; i++) screenVertices.setZ(i, plan.screenDepth(screenVertices.getX(i)));
  screenGeometry.computeVertexNormals();
  const screen = standalone(screenGeometry, unlit(0x131318), screenX, screenY, screenZ);
  screen.name = 'Silver screen';

  // Subtle volumetric cinema projector light beam from the rear booth toward the giant screen.
  const beamStart = new THREE.Vector3(centerX, boothWinY, maxZ - 0.12);
  const beamEnd = new THREE.Vector3(screenX, screenY, screenZ + 0.25);
  const beamDelta = beamEnd.clone().sub(beamStart);
  const beamLen = beamDelta.length();
  const beamGeo = new THREE.CylinderGeometry(0.10, sw * 0.40, beamLen, 32, 1, true);
  beamGeo.translate(0, -beamLen / 2, 0);
  beamGeo.rotateX(-Math.PI / 2);
  const projectorBeamMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xc8dcf5) },
      uOpacity: { value: 0.065 },
      uTime: { value: 0 }
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float along = clamp(1.0 - vUv.y, 0.0, 1.0);
        float startFade = smoothstep(0.0, 0.10, along);
        float endFade = 1.0 - smoothstep(0.58, 1.0, along);
        float edge = pow(clamp(abs(dot(normalize(vNormalView), normalize(vViewDir))), 0.0, 1.0), 1.75);
        float shimmer = 0.88 + 0.12 * sin(vUv.x * 24.0 + uTime * 0.55) * cos(along * 18.0 - uTime * 0.35);
        float alpha = uOpacity * startFade * endFade * edge * shimmer;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false
  });
  const projectorBeam = new THREE.Mesh(beamGeo, projectorBeamMaterial);
  projectorBeam.position.copy(beamStart);
  projectorBeam.lookAt(beamEnd);
  projectorBeam.renderOrder = 5;
  projectorBeam.frustumCulled = false;
  room.add(projectorBeam);

  // GPU-driven airborne cinema dust motes (concentrated along the projector beam & mid-hall air).
  const dustCount = 460;
  const dustPos = new Float32Array(dustCount * 3);
  const dustSeed = new Float32Array(dustCount * 3); // [phase, size, beamWeight]
  let rng = 20261207;
  const rand = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  for (let i = 0; i < dustCount; i++) {
    const inBeam = i < 270;
    let x, y, z, beamWeight;
    if (inBeam) {
      const t = 0.08 + 0.88 * Math.pow(rand(), 0.82);
      const spreadX = 0.25 + t * sw * 0.42;
      const spreadY = 0.22 + t * sh * 0.36;
      const bx = beamStart.x + (beamEnd.x - beamStart.x) * t;
      const by = beamStart.y + (beamEnd.y - beamStart.y) * t;
      const bz = beamStart.z + (beamEnd.z - beamStart.z) * t;
      x = bx + (rand() * 2 - 1) * spreadX;
      y = Math.max(floorHeight(x, bz) + 0.65, by + (rand() * 2 - 1) * spreadY);
      z = bz + (rand() * 2 - 1) * 0.9;
      beamWeight = 0.72 + 0.28 * rand();
    } else {
      z = minZ + 1.2 + rand() * (depth - 2.2);
      const hw = Math.max(3, plan.halfWidthAt(z) - 1.0);
      x = (rand() * 2 - 1) * hw;
      const fy = floorHeight(x, z);
      const cy = ceilingAt(z);
      y = fy + 0.55 + rand() * Math.max(1.5, cy - fy - 1.2);
      beamWeight = 0.24 + 0.26 * rand();
    }
    dustPos[i * 3] = x;
    dustPos[i * 3 + 1] = y;
    dustPos[i * 3 + 2] = z;
    dustSeed[i * 3] = rand() * Math.PI * 2;
    dustSeed[i * 3 + 1] = inBeam ? (1.1 + rand() * 1.9) : (0.9 + rand() * 1.4);
    dustSeed[i * 3 + 2] = beamWeight;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 3));
  const dustMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0xd2e1f5) },
      uOpacity: { value: 0.34 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) }
    },
    vertexShader: `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        float phase = aSeed.x;
        float size = aSeed.y;
        float weight = aSeed.z;
        vec3 p = position;
        p.x += sin(uTime * 0.23 + phase * 1.7) * 0.26 + cos(uTime * 0.11 + p.z * 0.4) * 0.12;
        p.y += sin(uTime * 0.17 + phase * 2.3) * 0.18 + cos(uTime * 0.09 + p.x * 0.3) * 0.08;
        p.z += cos(uTime * 0.19 + phase * 1.3) * 0.22;
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        float dist = max(0.8, -mvPos.z);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp(size * uPixelRatio * (11.5 / dist), 1.2, 6.5);
        float nearFade = smoothstep(0.55, 2.2, dist);
        float farFade = 1.0 - smoothstep(13.0, 24.0, dist);
        float twinkle = 0.55 + 0.45 * sin(uTime * (0.65 + weight * 0.55) + phase * 3.1);
        vAlpha = weight * nearFade * farFade * twinkle;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        vec2 d = gl_PointCoord - 0.5;
        float r2 = dot(d, d);
        if (r2 > 0.25) discard;
        float soft = exp(-r2 * 14.0);
        gl_FragColor = vec4(uColor, soft * vAlpha * uOpacity);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false
  });
  const dustMotes = new THREE.Points(dustGeo, dustMat);
  dustMotes.name = 'Cinema dust motes';
  dustMotes.renderOrder = 6;
  dustMotes.frustumCulled = false;
  room.add(dustMotes);

  // Stage apron & side stairs.
  const stageBack = minZ + 0.02;
  const apronHalf = plan.stageHalfWidth, stairStart = plan.stageStairStart;
  const apronZ = plan.apronZ;
  const innerZ = x => apronZ(x) - plan.stageRampDepth;
  const apronMaterial = standard(0x4a3941, 0.86);
  const stageParts = new Map();
  function strip(material, left, right, near, far, count = 56) {
    if (!stageParts.has(material)) stageParts.set(material, { positions: [], indices: [] });
    const { positions, indices } = stageParts.get(material), offset = positions.length / 3;
    for (let i = 0; i <= count; i++) {
      const x = left + (right - left) * i / count;
      positions.push(x, ...near(x), x, ...far(x));
      if (i < count) { const q = offset + i * 2; indices.push(q, q + 1, q + 2, q + 2, q + 1, q + 3); }
    }
  }
  strip(stageFloor, -apronHalf, apronHalf, x => [stageHeight, stageBack], x => [stageHeight, innerZ(x)]);
  strip(brass, -stairStart, stairStart, x => [stageHeight + 0.005, innerZ(x) - 0.04], x => [stageHeight + 0.005, innerZ(x)]);
  strip(apronMaterial, -stairStart, stairStart, x => [stageHeight, innerZ(x)], x => [0, apronZ(x)]);
  const treadDepth = plan.stageRampDepth / 4;
  for (const [left, right] of [[-apronHalf, -stairStart], [stairStart, apronHalf]]) for (let i = 0; i < 4; i++) {
    const y = (4 - i) * stageHeight / 4;
    const treadStart = x => innerZ(x) + i * treadDepth;
    const treadEnd = x => innerZ(x) + (i + 1) * treadDepth;
    strip(stageFloor, left, right, x => [y, treadStart(x)], x => [y, treadEnd(x)], 12);
    strip(black, left, right, x => [y, treadEnd(x)], x => [y - stageHeight / 4, treadEnd(x)], 12);
    strip(stepEdge, left, right, x => [y + 0.004, treadEnd(x) - 0.036], x => [y + 0.004, treadEnd(x) - 0.010], 12);
  }
  for (const [material, { positions, indices }] of stageParts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setIndex(indices);
    const uvs = [];
    for (let i = 0; i < positions.length; i += 3) uvs.push(positions[i] / 1.85, positions[i + 2] / 1.85);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.computeVertexNormals();
    standalone(g, material, 0, 0, 0);
  }

  // Subtle stage apron footlight dots.
  for (let i = -5; i <= 5; i++) {
    const fx = i * 1.45;
    instance(cylinder, brass, fx, stageHeight + 0.008, innerZ(fx) - 0.06, 0.022, 0.012, 0.022, 0, 0, 0, true);
    instance(cylinder, stepLed, fx, stageHeight + 0.015, innerZ(fx) - 0.06, 0.012, 0.004, 0.012, 0, 0, 0, true);
  }

  // Wide proscenium with nested rounded shoulders, pulled velvet curtains and ruby cove reveal.
  const frameGeo = (w, h, band, r) => {
    function rim(a, b, rad) {
      const points = [];
      for (let i = 0; i <= 40; i++) points.push([-a + 2 * a * i / 40, -b]);
      for (let i = 0; i <= 8; i++) {
        const t = i * Math.PI / 16;
        points.push([a - rad + rad * Math.cos(t), b - rad + rad * Math.sin(t)]);
      }
      for (let i = 1; i <= 40; i++) points.push([(a - rad) * (1 - 2 * i / 40), b]);
      for (let i = 1; i <= 8; i++) {
        const t = i * Math.PI / 16;
        points.push([-a + rad - rad * Math.sin(t), b - rad + rad * Math.cos(t)]);
      }
      return points;
    }
    const outer = rim(w / 2, h / 2, r), inner = rim(w / 2 - band, h / 2 - band, Math.max(0.03, r - band));
    const positions = [], indices = [];
    for (let i = 0; i < outer.length; i++) {
      for (const [x, y] of [outer[i], inner[i]]) positions.push(x, y, plan.screenDepth(x));
      const j = 2 * i, k = 2 * ((i + 1) % outer.length);
      indices.push(j, k, k + 1, j, k + 1, j + 1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  };
  standalone(frameGeo(sw + 0.31, sh + 0.28, 0.15, 0.14), masking, screenX, screenY, screenZ - 0.015);
  const burgundy = standard(0x4f1924, 0.94, { emissive: 0x260a0f, emissiveIntensity: 0.07 });
  for (let k = 0; k < 3; k++) {
    const w = sw + 0.85 + k * 0.53, h = sh + 0.77 + k * 0.39, z = screenZ - 0.12 - k * 0.12;
    standalone(frameGeo(w, h, 0.16, 0.32 + k * 0.07), k === 1 ? burgundy : masking, screenX, screenY, z);
    if (k === 2) standalone(frameGeo(w + 0.04, h + 0.03, 0.025, 0.46), redLight, screenX, screenY, z + 0.008);
  }
  const curtainWidth = Math.max(0.28, (width - sw - 1.1) / 2 - 0.16);
  const curtainHeight = sh + 1.15;
  const curtain = finish('Fabric026', {
    color: 0x521c27, tint: 0x99797e, roughness: 0.95, repeat: [4, 12], normal: 0.32,
    sheen: 0.72, sheenRoughness: 0.66, sheenColor: 0xc25d6c,
    emissive: 0x240b10, emissiveIntensity: 0.04
  });
  const folds = Math.ceil(curtainWidth * 12);
  const hanging = new THREE.PlaneGeometry(curtainWidth, curtainHeight, folds * 4, 8);
  const cp = hanging.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const u = cp.getX(i) / curtainWidth + 0.5;
    const v = cp.getY(i) / curtainHeight + 0.5;
    const primary = 0.062 * Math.cos(u * folds * Math.PI * 2);
    const secondary = 0.014 * Math.sin(u * folds * Math.PI * 4 + v * 1.4);
    cp.setZ(i, primary + secondary);
  }
  hanging.computeVertexNormals();
  for (const side of [-1, 1]) {
    standalone(hanging, curtain, screenX + side * (sw * 0.5 + 0.61 + curtainWidth * 0.5), screenY, screenZ + specification.sag - 0.36);
  }

  // Signature warm copper-bronze triangular coffered ceiling + baffled recessed downlights.
  const copper = standard(0x63483f, 0.86, { metalness: 0.14 });
  const ceilingJoint = standard(0x221b1e, 0.90);
  const cellsX = Math.max(6, Math.round(width / 2.6)), cellsZ = Math.max(5, Math.round(depth / 2.6));
  const canopy = [], canopyColors = [];
  function ceilingPoint(i, j) {
    const z = minZ + depth * j / cellsZ;
    const left = sideX(-1, z), right = sideX(1, z);
    return new THREE.Vector3(left + (right - left) * i / cellsX, ceilingAt(z), z);
  }
  function rib(a, b, material = ceilingJoint, thickness = 0.036, drop = 0.018) {
    const delta = b.clone().sub(a);
    const midpoint = a.clone().lerp(b, 0.5);
    instance(box, material, midpoint.x, midpoint.y - drop, midpoint.z, thickness, 0.030, delta.length(),
      -Math.atan2(delta.y, Math.hypot(delta.x, delta.z)), Math.atan2(delta.x, delta.z));
  }
  function panelTriangle(a, b, c, shade) {
    for (const v of [a, b, c]) { canopy.push(v.x, v.y, v.z); canopyColors.push(shade, shade, shade); }
  }
  const downlightBezel = new THREE.LatheGeometry([
    new THREE.Vector2(0.062, -0.055),
    new THREE.Vector2(0.072, -0.055),
    new THREE.Vector2(0.098, -0.044),
    new THREE.Vector2(0.118, -0.042),
    new THREE.Vector2(0.118, -0.012),
    new THREE.Vector2(0.066, -0.012),
  ], 14);

  for (let j = 0; j < cellsZ; j++) for (let i = 0; i < cellsX; i++) {
    const a = ceilingPoint(i, j), b = ceilingPoint(i + 1, j);
    const c = ceilingPoint(i + 1, j + 1), d = ceilingPoint(i, j + 1);
    const shade = 0.90 + ((i * 7 + j * 13) % 4) * 0.028;
    if ((i + j) % 2) {
      panelTriangle(a, b, c, shade); panelTriangle(a, c, d, shade + 0.025); rib(a, c);
    } else {
      panelTriangle(a, b, d, shade); panelTriangle(b, c, d, shade + 0.025); rib(b, d);
    }
    rib(a, b); rib(a, d);
    if (i === cellsX - 1) rib(b, c);
    if (j === cellsZ - 1) rib(d, c);
    if (i === 0) rib(a, d, redLight, 0.030, 0.061);
    if (i === cellsX - 1) rib(b, c, redLight, 0.030, 0.061);

    const p = ceilingPoint(i + 0.38, j + 0.58);
    instance(downlightBezel, iron, p.x, p.y, p.z);
    instance(cylinder, brass, p.x, p.y - 0.048, p.z, 0.086, 0.010, 0.086, 0, 0, 0, true);
    const perimeterLamp = (i === 0 || i === cellsX - 1) && j % 2 === 0;
    const centerAccent = (i === 2 || i === cellsX - 3) && j === cellsZ - 1;
    const isLit = perimeterLamp || centerAccent;
    instance(cylinder, isLit ? warmLight : darkMetal, p.x, p.y - 0.054, p.z, 0.058, 0.008, 0.058);
    if (isLit) {
      instance(haloPlane, haloMat, p.x, p.y - 0.075, p.z, 1, 1, 1, Math.PI / 2, 0, 0, true);
    }
  }
  const canopyGeo = new THREE.BufferGeometry();
  canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(canopy, 3));
  canopyGeo.setAttribute('color', new THREE.Float32BufferAttribute(canopyColors, 3));
  canopyGeo.computeVertexNormals();
  copper.vertexColors = true;
  standalone(canopyGeo, copper, 0, 0, 0);

  // Luxury Sculpted Cinema Chair Geometry (156 instances; exact cushionTop = 0.454, backrest top = 0.887).
  function loft(sections, sides, power, projectUV = false) {
    const vertices = [], indices = [], uv = [];
    const rounded = v => Math.sign(v) * Math.pow(Math.abs(v), power);
    for (const [y, w, d, z] of sections) for (let i = 0; i < sides; i++) {
      const a = i * 2 * Math.PI / sides;
      vertices.push(w * rounded(Math.sin(a)), y, z + d * rounded(Math.cos(a)));
      if (projectUV) uv.push(vertices.at(-3) * 2.1, vertices.at(-1) * 2.1);
      else uv.push(i / sides, y * 1.4);
    }
    for (let j = 1; j < sections.length; j++) for (let i = 0; i < sides; i++) {
      const a = (j - 1) * sides + i, b = (j - 1) * sides + (i + 1) % sides;
      indices.push(a, b, a + sides, b, b + sides, a + sides);
    }
    for (let i = 1; i < sides - 1; i++) {
      const last = (sections.length - 1) * sides;
      indices.push(0, i + 1, i, last, last + i, last + i + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  }

  // Ergonomic sculpted backrest with lumbar swell and plush headrest bolster.
  const back = loft([
    [0.320, 0.172, 0.048, 0.162],
    [0.395, 0.222, 0.068, 0.165],
    [0.520, 0.236, 0.078, 0.174],
    [0.650, 0.240, 0.074, 0.190],
    [0.775, 0.242, 0.080, 0.206],
    [0.850, 0.230, 0.068, 0.220],
    [0.880, 0.188, 0.042, 0.218],
    [0.887, 0.150, 0.024, 0.217],
  ], 22, 0.56);

  // Plush sculpted seat cushion with rolled waterfall front edge (top at plan.cushionTop).
  const seatPad = loft([
    [0.348, 0.168, 0.156, -0.034],
    [0.365, 0.208, 0.188, -0.038],
    [0.398, 0.226, 0.204, -0.045],
    [0.430, 0.224, 0.198, -0.044],
    [0.449, 0.204, 0.178, -0.039],
    [plan.cushionTop, 0.168, 0.144, -0.031],
  ], 20, 0.52, true);

  // Upholstered plush armrest pad.
  const arm = loft([
    [0.534, 0.028, 0.130, 0.002],
    [0.548, 0.035, 0.150, 0.003],
    [0.571, 0.039, 0.156, 0.004],
    [0.585, 0.031, 0.144, 0.002],
    [0.588, 0.022, 0.124, 0.002],
  ], 12, 0.56, true);

  // Beveled sculpted armrest side stanchion (replaces sharp box leg).
  const stanchionShape = roundedRectShape(0.030, 0.43, 0.012);
  const stanchionGeo = new THREE.ExtrudeGeometry(stanchionShape, {
    depth: 0.145, curveSegments: 3, bevelEnabled: true, bevelThickness: 0.009, bevelSize: 0.007, bevelSegments: 1
  });
  stanchionGeo.center();

  // Beveled floor pedestal base.
  const pedestalShape = roundedRectShape(0.095, 0.16, 0.024);
  const pedestalGeo = new THREE.ExtrudeGeometry(pedestalShape, {
    depth: 0.165, curveSegments: 3, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.010, bevelSegments: 1
  });
  pedestalGeo.center();

  // Real recessed cupholder: brushed-brass chamfered bezel + matte dark cup well (LatheGeometry).
  const cupRimGeo = new THREE.LatheGeometry([
    new THREE.Vector2(0.028, 0.001),
    new THREE.Vector2(0.036, 0.005),
    new THREE.Vector2(0.040, 0.003),
    new THREE.Vector2(0.041, -0.005),
    new THREE.Vector2(0.032, -0.006),
  ], 14);
  const cupWellGeo = new THREE.LatheGeometry([
    new THREE.Vector2(0.001, -0.056),
    new THREE.Vector2(0.026, -0.056),
    new THREE.Vector2(0.030, 0.002),
    new THREE.Vector2(0.027, 0.002),
    new THREE.Vector2(0.023, -0.052),
    new THREE.Vector2(0.001, -0.052),
  ], 12);

  // Beveled seat-number metal plaque backing.
  const plaqueGeo = new THREE.ExtrudeGeometry(roundedRectShape(0.092, 0.044, 0.007), {
    depth: 0.006, curveSegments: 2, bevelEnabled: true, bevelThickness: 0.0025, bevelSize: 0.0025, bevelSegments: 1
  });
  plaqueGeo.center();

  // Plush crimson velvet with physical fabric sheen (4 subtle dye variations).
  const red = [0xc23344, 0xb62c3e, 0xca3c4a, 0xbc3040].map((color, i) =>
    finish('Fabric026', {
      color, tint: [0xfbdbde, 0xecd0d1, 0xffffff, 0xf3d7d7][i],
      roughness: 0.88, repeat: [3, 5], normal: 0.26,
      sheen: 0.90, sheenRoughness: 0.56, sheenColor: 0xff8494
    }));
  const redEdge = finish('Fabric026', {
    color: 0x7e2534, tint: 0xb79099, roughness: 0.88, repeat: [3, 5], normal: 0.24,
    sheen: 0.72, sheenRoughness: 0.62, sheenColor: 0xe66a7d
  });
  const base = standard(0x232127, 0.52, { metalness: 0.35 });

  const chairWidth = plan.seatWidth || 0.66, chairDepth = plan.seatDepth || 0.58;
  const scaleX = chairWidth / 0.55, scaleZ = chairDepth / 0.55;

  for (const [i, s] of seats.entries()) {
    const rot = s.yaw - Math.PI, co = Math.cos(rot), si = Math.sin(rot);
    function at(g, m, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0, detail = false) {
      x *= scaleX; z *= scaleZ;
      instance(g, m, s.x + co * x + si * z, s.baseY + y, s.z - si * x + co * z,
        sx * scaleX, sy, sz * scaleZ, rx, rot + ry, rz, detail);
    }
    const fabric = red[(i * 13 + Math.floor(i / 7)) % red.length];
    at(back, fabric, 0, 0, 0);
    at(seatPad, fabric, 0, 0, 0);
    for (const side of [-1, 1]) {
      at(arm, redEdge, side * 0.239, 0, 0);
      at(stanchionGeo, base, side * 0.228, 0.332, 0.058, 1, 1, 1);
      // Brushed brass seat-hinge pivot cap on the outer cheek.
      at(cylinder, brass, side * 0.248, 0.382, 0.068, 0.022 / scaleX, 0.012, 0.022 / scaleZ, 0, 0, Math.PI / 2, true);
    }
    // Recessed cupholder in right armrest.
    at(cupRimGeo, brass, 0.239, 0.589, -0.088, 1 / scaleX, 1, 1 / scaleZ, 0, 0, 0, true);
    at(cupWellGeo, darkMetal, 0.239, 0.588, -0.088, 1 / scaleX, 1, 1 / scaleZ);
    // Under-seat beam & beveled pedestal.
    at(box, iron, 0, 0.132, 0.036, 0.42, 0.062, 0.070);
    at(pedestalGeo, base, 0, 0.084, 0.04, 1, 1, 1);
    // Beveled metallic seat-number plaque tilted parallel to the reclined velvet backrest (+0.16 rad).
    at(plaqueGeo, plaqueBack, 0, 0.758, 0.289, 1 / scaleX, 1, 1 / scaleZ, 0.16, 0, 0, true);
    at(box, brass, 0, 0.781, 0.293, 0.094 / scaleX, 0.004, 0.008 / scaleZ, 0.16, 0, 0, true);
    at(box, brass, 0, 0.735, 0.285, 0.094 / scaleX, 0.004, 0.008 / scaleZ, 0.16, 0, 0, true);
  }

  // Soft radial contact shadow under every seat.
  const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  for (const s of seats) {
    instance(shadowGeo, underSeatMat, s.x, s.baseY + 0.006, s.z, 0.68 * scaleX, 1, 0.64 * scaleZ, 0, s.yaw - Math.PI);
  }

  // Non-luminous engraved metallic seat-number atlas responding naturally to auditorium lighting.
  const cols = 16, cellW = 96, cellH = 48, nRows = Math.ceil(seats.length / cols);
  const labels = texture(cellW * cols, nRows * cellH, (g) => {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '700 28px sans-serif';
    g.fillStyle = '#a89272';
    seats.forEach((s, i) => g.fillText(s.label, (i % cols + 0.5) * cellW, (Math.floor(i / cols) + 0.52) * cellH));
  });
  const pp = [], uv = [], ix = [];
  for (const [i, s] of seats.entries()) {
    const rot = s.yaw - Math.PI, co = Math.cos(rot), si = Math.sin(rot);
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const x = (u - 0.5) * 0.082;
      const dy = (v - 0.5) * 0.036;
      const z = (0.295 + dy * 0.16) * scaleZ;
      pp.push(s.x + co * x + si * z, s.baseY + 0.758 + dy, s.z - si * x + co * z);
      uv.push((i % cols + u) / cols, 1 - (Math.floor(i / cols) + 1 - v) / nRows);
    }
    const q = i * 4;
    ix.push(q, q + 1, q + 2, q, q + 2, q + 3);
  }
  const tags = new THREE.BufferGeometry();
  tags.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
  tags.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  tags.setIndex(ix);
  tags.computeVertexNormals();
  standalone(tags, new THREE.MeshStandardMaterial({
    map: labels, roughness: 0.58, metalness: 0.32, alphaTest: 0.35
  }), 0, 0, 0, true);

  // Frustum tail culling for row-ordered upholstery batches.
  function cullUpholsteryTail(mesh) {
    const count = mesh.count, chunkSize = 12;
    const chunks = [], b = new THREE.Box3(), matrix = new THREE.Matrix4();
    mesh.geometry.computeBoundingBox();
    for (let i = 0; i < count; i++) {
      if (i % chunkSize === 0) chunks.push(new THREE.Box3());
      mesh.getMatrixAt(i, matrix);
      b.copy(mesh.geometry.boundingBox).applyMatrix4(matrix).expandByScalar(0.0001);
      chunks[chunks.length - 1].union(b);
    }
    const clip = new THREE.Matrix4(), lastClip = new THREE.Matrix4(), frustum = new THREE.Frustum();
    let visibleCount = count;
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
      if (!clip.equals(lastClip)) {
        lastClip.copy(clip);
        frustum.setFromProjectionMatrix(clip);
        let end = chunks.length;
        while (end > 0 && !frustum.intersectsBox(chunks[end - 1])) end--;
        visibleCount = Math.min(count, end * chunkSize);
      }
      mesh.count = visibleCount;
    };
    mesh.onAfterRender = () => { mesh.count = count; };
  }

  const culledGeos = new Set([back, seatPad, arm]);
  const noShadowMats = new Set([underSeatMat, haloMat, exitFaceMat, warmLight, stepLed, redLight, boothGreenLed, boothAmberLed]);
  for (const [geometry, byKey] of batches) {
    for (const [key, byMat] of byKey) {
      for (const [material, transforms] of byMat) {
        const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
        transforms.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
        mesh.computeBoundingSphere();
        mesh.receiveShadow = !noShadowMats.has(material);
        if (culledGeos.has(geometry)) cullUpholsteryTail(mesh);
        if (key === 'detail') detailMeshes.push(mesh);
        room.add(mesh);
      }
    }
  }

  // Pool of 12 cinema cold-drink cups automatically placed in the right cupholder of occupied seats.
  const seatByLabel = new Map(seats.map(s => [s.label, s]));
  const cupBodyGeo = new THREE.CylinderGeometry(0.030, 0.022, 0.125, 14);
  const cupBandGeo = new THREE.CylinderGeometry(0.0285, 0.0255, 0.036, 14);
  const cupLidGeo = new THREE.SphereGeometry(0.0305, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const cupStrawGeo = new THREE.CylinderGeometry(0.0026, 0.0026, 0.085, 8);
  const cupBodyMat = standard(0x6e1a27, 0.62);
  const cupBandMat = standard(0xb89660, 0.45, { metalness: 0.35 });
  const cupLidMat = physical(0xd8e2ec, 0.14, { transparent: true, opacity: 0.48, clearcoat: 0.8 });
  const cupStrawMat = standard(0xd8c8a8, 0.55);
  const drinkPool = [];
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group();
    const cup = new THREE.Mesh(cupBodyGeo, cupBodyMat);
    cup.position.y = 0.028;
    const band = new THREE.Mesh(cupBandGeo, cupBandMat);
    band.position.y = 0.038;
    const lid = new THREE.Mesh(cupLidGeo, cupLidMat);
    lid.position.y = 0.090;
    const straw = new THREE.Mesh(cupStrawGeo, cupStrawMat);
    straw.position.set(0.006, 0.125, -0.004);
    straw.rotation.z = -0.18;
    straw.rotation.x = 0.10;
    g.add(cup, band, lid, straw);
    g.visible = false;
    room.add(g);
    drinkPool.push(g);
  }
  let lastDrinkKey = '';
  function updateSeatDrinks(occupiedLabels) {
    const list = Array.from(occupiedLabels).sort();
    const key = list.join(',');
    if (key === lastDrinkKey) return;
    lastDrinkKey = key;
    for (let i = 0; i < drinkPool.length; i++) {
      const cup = drinkPool[i];
      const s = list[i] ? seatByLabel.get(list[i]) : null;
      if (!s) { cup.visible = false; continue; }
      const rot = s.yaw - Math.PI, co = Math.cos(rot), si = Math.sin(rot);
      const lx = 0.239 * scaleX, lz = -0.088 * scaleZ;
      cup.position.set(s.x + co * lx + si * lz, s.baseY + 0.578, s.z - si * lx + co * lz);
      cup.rotation.y = rot;
      cup.visible = true;
    }
  }

  window.cinemaVisuals?.onQuality?.(q => {
    const showDetail = q !== 'low';
    for (const m of detailMeshes) m.visible = showDetail;
  });

  return { seats, screen, floorHeight, projectorBeam, dustMotes, stageReflection, updateSeatDrinks, room };
}
