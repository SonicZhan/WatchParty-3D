/* Ground movement and projected air acceleration in world units. */
(function (host) {
  const step = 1 / 120;
  function create(scale) {
    let vx = 0, vz = 0, vy = 0, clearance = 0, airborne = false;
    let previousPaceScale = 1;
    let buffered = 0, remainder = 0, airTime = -1, tuck = 0, duck = 0, jumped = false;
    // Raise the arc while retaining the takeoff-to-landing time for chained jumps.
    const jumpDuration = .848;
    const jumpApex = 1.05 * scale;
    const gravity = 8 * jumpApex / (jumpDuration * jumpDuration);
    const impulse = 4 * jumpApex / jumpDuration;
    function advance(dt, input, move) {
      const paceScale = input.paceScale ?? 1;
      if (paceScale < previousPaceScale) {
        vx *= paceScale / previousPaceScale;
        vz *= paceScale / previousPaceScale;
      }
      previousPaceScale = paceScale;
      remainder += dt;
      while (remainder + 1e-10 >= step) {
        remainder -= step;
        duck += ((input.crouch ? 1 : 0) - duck) * (1 - Math.exp(-15 * step));
        if (!airborne && buffered > 0) {
          vy = impulse;
          airborne = true;
          jumped = true;
          airTime = 0;
          buffered = 0;
        }
        buffered = Math.max(0, buffered - step);
        const standingPace = input.sprint && !input.crouch ? 4.4 : 2.85;
        const pace = (standingPace + (1.2 - standingPace) * duck) * scale * paceScale;
        const speed = Math.hypot(vx, vz);
        if (!airborne && speed > 0) {
          const kept = Math.max(0, speed - Math.max(speed, scale) * 7.5 * step) / speed;
          vx *= kept;
          vz *= kept;
        }
        const cap = airborne ? .9 * scale * paceScale : pace;
        const add = Math.max(0, Math.min(cap - vx * input.x - vz * input.z,
          step * (airborne ? 4.4 : 13) * (airborne ? 2.85 * scale * paceScale : pace)));
        vx += input.x * add;
        vz += input.z * add;
        const top = Math.hypot(vx, vz) / (7 * scale * paceScale);
        if (top > 1) { vx /= top; vz /= top; }
        const oldTuck = tuck;
        tuck = jumped ? .27 * scale * duck : 0;
        if (airborne) {
          clearance += vy * step - .5 * gravity * step * step + tuck - oldTuck;
          vy -= gravity * step;
          airTime += step;
        }
        const contact = move(vx * step, vz * step, airborne ? Math.max(0,clearance) : .18, airborne);
        if (contact.wallX) vx = 0;
        if (contact.wallZ) vz = 0;
        if (airborne || contact.rise < -.035) {
          clearance -= contact.rise;
          airborne = true;
          airTime = Math.max(0, airTime);
          if (clearance <= 0 && vy <= 0) {
            airborne = false; clearance = 0; tuck = 0; vy = 0; airTime = -1;
            jumped = false;
          }
        }
      }
      return {speed:Math.hypot(vx,vz), height:Math.max(0,clearance), crouch:duck,
        jump:airborne ? Math.min(.99, airTime / (2*impulse/gravity)) : -1};
    }
    return {advance, queueJump() { buffered = .085; }, stop() { vx = vz = buffered = 0; },
      reset() { vx = vz = vy = clearance = buffered = remainder = tuck = duck = 0; airborne = jumped = false; airTime = -1; }};
  }
  host.CinemaMovement = {create};
})(globalThis);
