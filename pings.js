'use strict';

function createSurfacePings({scene, surfaces, camera, canvas, broadcast, avatars = () => []}) {
  const ray = new THREE.Raycaster();
  const aim = new THREE.Vector2();
  const marks = new Map();
  const geometry = new THREE.PlaneGeometry(2, 2);
  const viewport = new THREE.Vector2();
  const surfaceMatrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const surfaceNormal = new THREE.Vector3();
  const fallbackRay = new THREE.Raycaster();
  const lifetime = 5000;

  function hitNormal(hit, direction) {
    if (hit.instanceId != null) {
      hit.object.getMatrixAt(hit.instanceId, surfaceMatrix);
      surfaceMatrix.premultiply(hit.object.matrixWorld);
    } else {
      surfaceMatrix.copy(hit.object.matrixWorld);
    }
    surfaceNormal.copy(hit.face.normal).applyNormalMatrix(normalMatrix.getNormalMatrix(surfaceMatrix));
    if (surfaceNormal.dot(direction) > 0) surfaceNormal.negate();
    return surfaceNormal;
  }

  function visible(object) {
    if (object.material?.visible === false) return false;
    for (; object; object=object.parent) if (!object.visible) return false;
    return true;
  }

  function hit(clientX, clientY) {
    aim.set(0, 0);
    if (clientX != null) {
      const rect = canvas.getBoundingClientRect();
      aim.set(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height);
      if (Math.abs(aim.x) > 1 || Math.abs(aim.y) > 1) return null;
    }
    camera.updateWorldMatrix(true, false);
    surfaces.updateWorldMatrix(true, true);
    ray.setFromCamera(aim, camera);
    ray.near = camera.near;
    ray.far = camera.far;
    let first = ray.intersectObject(surfaces, true).find(h => visible(h.object));
    let target;
    for (const [id, avatar] of avatars()) {
      if (!avatar.root.visible) continue;
      avatar.root.updateWorldMatrix(true,true);
      const nearest = ray.intersectObjects([...avatar.pingParts.values()].filter(visible),false)[0];
      if (nearest && (!first || nearest.distance < first.distance)) {
        first = nearest;
        const local = nearest.object.worldToLocal(nearest.point.clone());
        const n = nearest.face.normal;
        target = {id, part:nearest.object.userData.pingPart, local:{x:local.x,y:local.y,z:local.z}, normal:{x:n.x,y:n.y,z:n.z}};
      }
    }
    if (!first) return null;
    const {x, y, z} = first.point;
    if (!first.face) return {x, y, z};
    const n = hitNormal(first, ray.ray.direction);
    return {x, y, z, normal: {x:n.x, y:n.y, z:n.z}, ...(target && {target}), ...(first.object.userData.pingScreen && {screen:true})};
  }

  // Clients that joined before the update still send just a world coordinate.
  // Recover its surface once, without casting rays every frame for those marks.
  function legacyNormal(point, origin) {
    if (!origin) return null;
    const {ray} = fallbackRay;
    ray.direction.subVectors(point, origin).normalize();
    ray.origin.copy(point).addScaledVector(ray.direction, -.02);
    fallbackRay.far = .04;
    surfaces.updateWorldMatrix(true, true);
    const hit = fallbackRay.intersectObject(surfaces, true).find(
      entry => entry.face && Math.abs(entry.distance - .02) < .0005
    );
    return hit && hitNormal(hit, ray.direction);
  }

  function remove(id) {
    const mark = marks.get(id);
    if (!mark) return;
    mark.indicator?.remove();
    scene.remove(mark.mesh);
    mark.mesh.material.dispose();
    marks.delete(id);
  }

  function add({id, playerId, point, origin, remainingMs, replacesId}, now = performance.now()) {
    if (marks.has(id) || !(remainingMs > 0)) return;
    remove(replacesId);
    const mine = [...marks.values()].filter(mark => mark.playerId === playerId);
    if (mine.length >= 3) remove(mine[0].id);
    const normal = point.normal || legacyNormal(point, origin);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        viewport: {value: viewport},
        surfaceNormal: {value: normal ? new THREE.Vector3(normal.x, normal.y, normal.z) : new THREE.Vector3()},
        alpha: {value: Math.min(1, remainingMs / lifetime)}
      },
      transparent: true, depthTest: true, depthWrite: false,
      // Bias by the projected slope of this face, just enough to avoid depth ties.
      polygonOffset: true, polygonOffsetFactor: -.5, polygonOffsetUnits: -1,
      vertexShader: `
        uniform vec2 viewport;
        uniform vec3 surfaceNormal;
        varying vec2 corner;
        void main() {
          corner = position.xy;
          vec4 eye = modelViewMatrix * vec4(0., 0., 0., 1.);
          vec4 clip = projectionMatrix * eye;
          vec2 offset = corner * 17. / viewport;
          vec3 n = mat3(viewMatrix) * surfaceNormal;
          float plane = dot(n, eye.xyz);
          if (dot(n,n) > 0.5) {
            if (plane >= -0.00001) {
              gl_Position = vec4(2., 2., 2., 1.);
              return;
            }
            // On a plane, reciprocal eye depth varies linearly in screen space.
            // Match that depth at each corner while keeping the icon upright.
            vec2 focal = vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
            clip.z += clip.w * projectionMatrix[3][2] * dot(n.xy, offset / focal) / plane;
          }
          clip.xy += offset * clip.w;
          gl_Position = clip;
        }`,
      fragmentShader: `
        uniform float alpha;
        varying vec2 corner;
        void main() {
          float edge = abs(corner.x) + abs(corner.y);
          float coverage = 1. - smoothstep(.82, 1., edge);
          float rim = smoothstep(.67, .82, edge);
          gl_FragColor = vec4(vec3(mix(1., .08, rim)), coverage * alpha);
        }`
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'Surface ping';
    mesh.position.copy(point);
    mesh.frustumCulled = false;
    scene.add(mesh);
    marks.set(id, {id, playerId, mesh, point, expires: now + Math.min(lifetime, remainingMs)});
  }

  function update(now) {
    if (!marks.size) return;
    viewport.set(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight));
    let participants;
    for (const mark of marks.values()) {
      const left = mark.expires - now;
      if (left <= 0) remove(mark.id);
      else {
        const {mesh,point} = mark;
        mesh.material.uniforms.alpha.value = left / lifetime;
        const normal = mesh.material.uniforms.surfaceNormal.value;
        if (point.target) {
          const target = point.target;
          participants ??= new Map(avatars());
          const avatar = participants.get(target.id);
          if (!avatar) { remove(mark.id); continue; }
          const part = avatar.pingParts.get(target.part);
          mesh.visible = !!part && visible(part);
          if (mesh.visible) {
            part.updateWorldMatrix(true,false);
            mesh.position.copy(target.local).applyMatrix4(part.matrixWorld);
            normal.copy(target.normal).applyNormalMatrix(normalMatrix.getNormalMatrix(part.matrixWorld));
          }
        } else if (point.screen && broadcast && mark.revision !== broadcast.screenRevision) {
          const host = broadcast.screenPoint(point.x,point.y);
          if (host) {
            mesh.position.copy(host.point);
            normal.copy(hitNormal(host,{x:0,y:0,z:-1}));
          }
          mark.revision = broadcast.screenRevision;
        }
      }
    }
  }

  function updateFocused(now,layer) {
    let picture, box;
    for (const mark of marks.values()) {
      const left=mark.expires-now;
      if (left<=0) { remove(mark.id); continue; }
      if (!mark.point.screen || mark.point.target) continue;
      if (picture===undefined) picture=broadcast.focusedPicture();
      const pos=picture && broadcast.projectFocused(mark.point,picture);
      if (!pos) { if (mark.indicator) mark.indicator.hidden=true; continue; }
      if (!mark.indicator) {
        mark.indicator=document.createElement('i');
        mark.indicator.className='screen-ping';
        mark.indicator.setAttribute('aria-hidden','true');
        layer.append(mark.indicator);
      }
      box ??= layer.getBoundingClientRect();
      mark.indicator.hidden=false;
      const x=pos.x-box.left, y=pos.y-box.top;
      if (mark.left!==x) { mark.left=x; mark.indicator.style.left=x+'px'; }
      if (mark.top!==y) { mark.top=y; mark.indicator.style.top=y+'px'; }
      mark.indicator.style.opacity=left/lifetime;
    }
  }
  return {hit, add, update, updateFocused, clear() { for (const id of marks.keys()) remove(id); }};
}
