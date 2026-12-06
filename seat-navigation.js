(function () {
  'use strict';

  window.createSeatWalkspace = function createSeatWalkspace(plan) {
    const { seats, bounds, screen, halfWidthAt } = plan;
    const bodyRadius = 0.15 * plan.spectatorScale;
    const cellSize = 1;
    const cell = (value) => Math.floor(value / cellSize);
    const key = (x, z) => x + ',' + z;
    const collisionCells = new Map();
    const targets = [];
    const seatsByName = new Map();
    const longitudinalScale = plan.seatDepth / 0.55;
    const leftEdge = -plan.seatWidth / 2 - bodyRadius;
    const rightEdge = -leftEdge;
    // The lounge's seat pan reaches .243 m in front of its anchor and the
    // reclined backrest reaches .291 m behind it.
    const backEdge = -0.291 * longitudinalScale - bodyRadius;
    const frontEdge = 0.243 * longitudinalScale + bodyRadius;
    const scaleX = plan.seatWidth / .55;
    // Bounds of the cushion, back and two arms, in the chair's facing frame.
    const parts = [
      [0, .22, -.155, .243, plan.cushionTop],
      [0, .238, -.291, -.101, .887],
      [-.239, .035, -.153, .149, .588],
      [.239, .035, -.153, .149, .588]
    ].map(([center, half, rear, front, top]) => ({
      center:center * scaleX, half:half * scaleX, rear:rear * longitudinalScale,
      front:front * longitudinalScale, top
    }));

    const add = (grid, index, item) => {
      const group = grid.get(index);
      if (group) group.push(item);
      else grid.set(index, [item]);
    };

    for (const seat of seats) {
      const sin = Math.sin(seat.yaw);
      const cos = Math.cos(seat.yaw);
      const item = { seat, sin, cos };
      targets.push(item);
      seatsByName.set(seat.label, seat);

      const boundX = Math.abs(cos) * rightEdge + Math.abs(sin) * Math.max(-backEdge, frontEdge);
      const boundZ = Math.abs(sin) * rightEdge + Math.abs(cos) * Math.max(-backEdge, frontEdge);
      for (let ix = cell(seat.x - boundX); ix <= cell(seat.x + boundX); ix++) {
        for (let iz = cell(seat.z - boundZ); iz <= cell(seat.z + boundZ); iz++) {
          add(collisionCells, key(ix, iz), item);
        }
      }
    }

    function withinRoom(x, z) {
      const inFrontOfScreen = Math.abs(x - screen.x) <= screen.width / 2 + bodyRadius;
      const front = inFrontOfScreen ? screen.z + plan.screenDepth(x - screen.x) : bounds.minZ;
      return z >= front + bodyRadius && z <= bounds.maxZ - bodyRadius
        && Math.abs(x) <= halfWidthAt(z) - bodyRadius;
    }

    function chairTop(x, z) {
      const obstacles = collisionCells.get(key(cell(x), cell(z)));
      let top = -Infinity;
      if (!obstacles) return top;
      for (const { seat, sin, cos } of obstacles) {
        const dx = x - seat.x, dz = z - seat.z;
        const side = cos * dx - sin * dz, forward = sin * dx + cos * dz;
        for (const part of parts) {
          const ox = Math.max(0, Math.abs(side - part.center) - part.half);
          const oz = Math.max(0, part.rear - forward, forward - part.front);
          if (ox * ox + oz * oz < bodyRadius * bodyRadius)
            top = Math.max(top, seat.baseY + part.top);
        }
      }
      return top;
    }

    function surfaceHeight(x, z) {
      return Math.max(plan.floorHeight(x,z), chairTop(x,z));
    }

    function isOpen(x,z) {
      return withinRoom(x,z) && chairTop(x,z) === -Infinity;
    }

    function move(pos, dx, dz, clearance, airborne) {
      if (dx === 0 && dz === 0) return {wallX:false, wallZ:false, rise:0};
      const base = surfaceHeight(pos.x,pos.y);
      let support = base;
      function canEnter(x,z) {
        if (!withinRoom(x,z)) return false;
        const chair = chairTop(x,z), floor = plan.floorHeight(x,z);
        if (floor > base + clearance + 1e-6 ||
            chair > base + (airborne ? clearance : 0) + 1e-6) return false;
        support = Math.max(floor,chair);
        return true;
      }
      const wallX = dx !== 0 && !canEnter(pos.x+dx,pos.y);
      if (!wallX) pos.x += dx;
      const wallZ = dz !== 0 && !canEnter(pos.x,pos.y+dz);
      if (!wallZ) pos.y += dz;
      return {wallX,wallZ,rise:support-base};
    }
    // Choose the straight approach in clear areas, then try the row walkway.
    function ticketApproach(seat) {
      const sin = Math.sin(seat.yaw), cos = Math.cos(seat.yaw);
      for (const [forward, side] of [[0.96,0],[0.56,0.65],[0.56,-0.65],[0.53,0.65],[0.53,-0.65]]) {
        const x = seat.x + sin * forward + cos * side;
        const z = seat.z + cos * forward - sin * side;
        if (isOpen(x,z)) return {x,z,yaw:Math.atan2(seat.x-x,seat.z-z)};
      }
      throw Error('No ticket approach for '+seat.label);
    }

    return {move, surfaceHeight, isOpen, ticketApproach, targets, seatsByName};
  };

  window.createSeatNavigation = function createSeatNavigation(plan) {
    const {seats} = plan;
    const {move, surfaceHeight, isOpen, targets, seatsByName} = window.createSeatWalkspace(plan);
    const approach = 0.49;
    const reach = 1.25;
    const point = (x, z) => new THREE.Vector2(x, z);
    const ray = new THREE.Ray();
    const hit = new THREE.Vector3();
    const scaleX = plan.seatWidth / .55;
    const scaleZ = plan.seatDepth / .55;
    const cushion = new THREE.Box3(new THREE.Vector3(-0.22 * scaleX, 0.35, -0.16 * scaleZ), new THREE.Vector3(0.22 * scaleX, 0.46, 0.24 * scaleZ));
    const backrest = new THREE.Box3(new THREE.Vector3(-0.24 * scaleX, 0.39, -0.285 * scaleZ), new THREE.Vector3(0.24 * scaleX, 0.88, -0.10 * scaleZ));
    const pickBoxes = [cushion, backrest];
    // Seats are in row order. Bound short runs without changing their hit-test
    // order, including the priority of chairs at exactly the same distance.
    const sightRay = new THREE.Ray();
    const center = new THREE.Vector3();
    const sightGroups = [];
    for (const target of targets) {
      const {seat} = target;
      let group = sightGroups[sightGroups.length - 1];
      if (!group || group.row !== seat.row || group.targets.length === 8) {
        group = {row:seat.row, bounds:new THREE.Box3(), targets:[]};
        sightGroups.push(group);
      }
      group.targets.push(target);
      group.bounds.expandByPoint(center.set(seat.x, seat.baseY + 0.62, seat.z));
    }
    const sightBound = Math.max(0.55, Math.hypot(plan.seatWidth * 0.55, plan.seatDepth * 0.55));
    for (const group of sightGroups) group.bounds.expandByScalar(sightBound);
    function anchor(seat, forward = approach) {
      return point(seat.x + Math.sin(seat.yaw) * forward, seat.z + Math.cos(seat.yaw) * forward);
    }

    function nearest(pos) {
      let best = seats[0], distanceSq = Infinity;
      for (const seat of seats) {
        const sq = (pos.x - seat.x) ** 2 + (pos.y - seat.z) ** 2;
        if (sq < distanceSq) { best = seat; distanceSq = sq; }
      }
      return best;
    }

    // Test the seat pad and back independently so aiming through the gap between
    // rows never selects the nearest chair by proximity alone.
    function sightedSeat(pos, origin, direction) {
      let best = null, distance = Infinity;
      sightRay.set(origin, direction);
      for (const group of sightGroups) {
        if (!sightRay.intersectsBox(group.bounds)) continue;
        for (const {seat, sin, cos} of group.targets) {
          const dx = origin.x - seat.x, dz = origin.z - seat.z;
          const dy = origin.y - (seat.baseY + 0.62);
          const along = -(dx * direction.x + dy * direction.y + dz * direction.z);
          if (along < -sightBound || along > distance + sightBound ||
              dx*dx + dy*dy + dz*dz - along*along > sightBound ** 2) continue;
          ray.origin.set(cos*dx - sin*dz, origin.y - seat.baseY, sin*dx + cos*dz);
          ray.direction.set(cos*direction.x - sin*direction.z, direction.y, sin*direction.x + cos*direction.z);
          for (const box of pickBoxes) {
            if (!ray.intersectBox(box, hit)) continue;
            const d = hit.distanceTo(ray.origin);
            if (d < distance) { best = seat; distance = d; }
          }
        }
      }
      return best && Math.hypot(pos.x - best.x, pos.y - best.z) <= reach ? best : null;
    }

    // Between the right wing and centre block in the mid-hall row, facing the screen along the inner aisle.
    const spawnRow = plan.rows[Math.min(4, plan.rows.length - 1)];
    const rightWing = spawnRow?.seats.filter(s => s.block === 'right') || [];
    const centerBlock = spawnRow?.seats.filter(s => s.block === 'center') || [];
    const aisleA = rightWing.at(-1) || seatsByName.get('G8') || seats[0];
    const aisleB = centerBlock[0] || seatsByName.get('G9') || seats[1] || seats[0];
    const spawn = anchor(aisleA).lerp(anchor(aisleB), 0.52);

    return { move, surfaceHeight, spawn, anchor, approach, isOpen, nearest, sightedSeat };
  };
}());
