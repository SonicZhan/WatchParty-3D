(function () {
  'use strict';

  // Luxury giant-screen auditorium layout: 8 curved stadium rows (A–H), 156 spacious seats.
  // Preserves the 22.4 m × 12.6 m shallow-curved silver screen and walkable stage apron
  // while cutting seat count by ~65% for higher visual craft and lower GPU overhead.
  const layout = [
    ['A', 0, 10, 0],
    ['B', 4, 10, 4],
    ['C', 4, 11, 4],
    ['D', 4, 12, 4],
    ['E', 4, 13, 4],
    ['F', 4, 14, 4],
    ['G', 4, 15, 4],
    ['H', 4, 15, 4],
  ];

  const seatWidth = 0.66;
  const seatDepth = 0.58;
  const seatPitch = 0.74;
  const aisleStep = 1.88;
  const rowPitch = 1.38;
  const rise = 0.165;
  const firstRowZ = 4.95;
  const firstRowRadius = 17.5;
  const arcOriginZ = firstRowZ - firstRowRadius;
  const stageFrontZ = 2.58;
  const stageHeight = 0.68;
  const stageHalfWidth = 13.55;
  const stageRampDepth = 2.2;
  const stageStairStart = 8.8;
  const ceilingY = 14.9;

  const bounds = { minX: -13.55, maxX: 13.55, minZ: -2.96, maxZ: 17.4 };

  // Shallow-curved giant 16:9 screen centered on the stage datum.
  const screen = { x: 0, y: 7.38, z: -2.5, width: 22.4, height: 12.6, sag: 0.12 };
  const screenRadius = (screen.width ** 2 / 4 + screen.sag ** 2) / (2 * screen.sag);
  function screenDepth(x) {
    const dx = Math.min(Math.abs(x), screen.width / 2);
    return dx * dx / (screenRadius + Math.sqrt(screenRadius ** 2 - dx ** 2));
  }

  function profileAt(coordinate, profile) {
    if (coordinate <= profile[0][0]) return profile[0][1];
    for (let i = 1; i < profile.length; i++) {
      const [end, endValue] = profile[i];
      if (coordinate <= end) {
        const [start, startValue] = profile[i - 1];
        return startValue + (endValue - startValue) * (coordinate - start) / (end - start);
      }
    }
    return profile[profile.length - 1][1];
  }

  const wallProfile = [
    [bounds.minZ, 13.45],
    [0, 13.3],
    [2.58, 13.0],
    [4.9, 12.55],
    [13.5, 12.45],
    [15.4, 12.0],
    [16.4, 10.6],
    [bounds.maxZ, 7.6],
  ];
  function halfWidthAt(z) {
    return profileAt(z, wallProfile);
  }

  function sideX(side, z) {
    return Math.sign(side) * halfWidthAt(z);
  }

  const ceilingProfile = [
    [bounds.minZ, ceilingY],
    [stageFrontZ, ceilingY],
    [14.8, 10.2],
    [bounds.maxZ, 9.6],
  ];
  function ceilingAt(z) {
    return profileAt(z, ceilingProfile);
  }

  function chairAt(row, sideDistance, number, block) {
    const radius = firstRowRadius + row.index * rowPitch;
    const theta = sideDistance / radius;
    return {
      x: radius * Math.sin(theta),
      z: arcOriginZ + radius * Math.cos(theta),
      baseY: row.baseY,
      yaw: Math.PI + theta,
      label: row.label + number,
      row: row.label,
      number,
      block,
    };
  }

  const rows = layout.map(([label, left, center, right], index) => {
    const row = {
      label,
      index,
      z: firstRowZ + index * rowPitch,
      baseY: index * rise,
      seats: [],
    };
    const centerHalf = ((center - 1) * seatPitch) / 2;
    const placements = [];
    // Numbering goes from house-right (+x) to house-left (-x), matching the original convention.
    for (let i = right - 1; i >= 0; i--) {
      placements.push([centerHalf + aisleStep + i * seatPitch, 'right']);
    }
    for (let i = 0; i < center; i++) {
      placements.push([centerHalf - i * seatPitch, 'center']);
    }
    for (let i = 0; i < left; i++) {
      placements.push([-(centerHalf + aisleStep + i * seatPitch), 'left']);
    }
    placements.forEach(([arcDist, block], j) => {
      row.seats.push(chairAt(row, arcDist, j + 1, block));
    });
    return row;
  });
  const seats = rows.flatMap((row) => row.seats);

  function arcBoundary(centreZ, x) {
    const radius = centreZ - arcOriginZ;
    const lateral = Math.min(Math.abs(x), radius * 0.94);
    return arcOriginZ + Math.sqrt(radius * radius - lateral * lateral);
  }

  function treadFront(index, x) {
    const row = rows[Math.min(index, rows.length - 1)];
    const outerPitch = index >= rows.length ? rowPitch : 0;
    const seatLineZ = arcBoundary(row.z + outerPitch, x);
    return Math.max(stageFrontZ, seatLineZ - 0.62);
  }

  const steps = rows.map((row) => ({
    frontZ: treadFront(row.index, 0),
    backZ: treadFront(row.index + 1, 0),
    topY: row.baseY,
    frontZAt(x) { return treadFront(row.index, x); },
    backZAt(x) { return treadFront(row.index + 1, x); },
  }));

  const lastTread = steps[steps.length - 1];
  const rearLanding = {
    frontZ: lastTread.backZ,
    backZ: bounds.maxZ,
    topY: rows[rows.length - 1].baseY,
    frontZAt(x) { return lastTread.backZAt(x); },
    backZAt() { return bounds.maxZ; },
  };
  steps.push(rearLanding);

  function apronZ(x) {
    return stageFrontZ - 0.48 * (x / stageHalfWidth) ** 2;
  }

  function floorHeight(x, z) {
    if (z <= stageFrontZ && Math.abs(x) <= stageHalfWidth) {
      const depth = apronZ(x) - z;
      if (depth <= 0) return 0;
      const fraction = Math.min(1, depth / stageRampDepth);
      return stageHeight * (Math.abs(x) >= stageStairStart ? Math.ceil(4 * fraction) / 4 : fraction);
    }
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (z >= step.frontZAt(x) && z <= step.backZAt(x)) return step.topY;
    }
    return 0;
  }

  const wheelchairs = [
    { row: 'A', side: -1, distance: 4.8 },
    { row: 'A', side: 1, distance: 4.8 },
    { row: 'H', side: -1, distance: 10.6 },
    { row: 'H', side: 1, distance: 10.6 },
  ].map(({ row, side, distance }, index) => {
    const reference = rows.find((entry) => entry.label === row);
    const position = chairAt(reference, distance * side, index + 1, 'accessible');
    return {
      ...position,
      label: row + '-WC' + (side < 0 ? 'L' : 'R'),
      width: 0.9,
      depth: 1.25,
    };
  });

  window.CINEMA_PLAN = {
    // World distances are in metres; the spectator is a small robot.
    spectatorScale: 2 / 3,
    cushionTop: 0.454,
    seats,
    wheelchairs,
    rows,
    bounds,
    screen,
    screenDepth,
    floorHeight,
    steps,
    halfWidthAt,
    sideX,
    ceilingAt,
    ceilingY,
    stageHeight,
    stageFrontZ,
    stageHalfWidth,
    stageRampDepth,
    stageStairStart,
    apronZ,
    seatWidth,
    seatDepth,
    seatPitch,
    rowPitch,
  };
}());
