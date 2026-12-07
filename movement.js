/* Source/CPMA-inspired ground movement, coyote/buffered jumps, and air control in world units. */
(function (host) {
  const step = 1 / 120;
  function create(scale) {
    let vx = 0, vz = 0, vy = 0, clearance = 0, airborne = false;
    let previousPaceScale = 1;
    let buffered = 0, coyote = 0, remainder = 0, airTime = -1, tuck = 0, duck = 0, jumped = false;

    // Smooth high-arc jump (+10% height, -30% gravity): floatier hang & gentler descent (~0.72s air time).
    const jumpApex = 1.44375 * scale;
    const riseTime = 0.37;
    const gravityUp = 2 * jumpApex / (riseTime * riseTime);
    const gravityFall = gravityUp * 1.28;
    const impulse = 2 * jumpApex / riseTime;
    const apexThreshold = 0.72 * scale;
    const maxFallSpeed = 16 * scale;
    const nominalJumpDuration = riseTime + Math.sqrt(2 * jumpApex / gravityFall);

    const coyoteWindow = 0.12;
    const bufferWindow = 0.14;
    const groundFriction = 10.5;
    const groundAccel = 16.5;
    const airAccel = 14.0;
    const walkPace = 3.45;
    const sprintPace = 5.45;
    const crouchPace = 1.55;
    const maxSpeed = 7.8;

    function advance(dt, input, move) {
      const paceScale = input.paceScale ?? 1;
      if (paceScale < previousPaceScale) {
        vx *= paceScale / previousPaceScale;
        vz *= paceScale / previousPaceScale;
      }
      previousPaceScale = paceScale;

      let ix = input.x || 0;
      let iz = input.z || 0;
      const inputMag = Math.hypot(ix, iz);
      if (inputMag > 1) {
        ix /= inputMag;
        iz /= inputMag;
      }

      let landing = 0;
      let tookOff = false;

      remainder += dt;
      while (remainder + 1e-10 >= step) {
        remainder -= step;
        duck += ((input.crouch ? 1 : 0) - duck) * (1 - Math.exp(-20 * step));

        if (!airborne) {
          coyote = coyoteWindow;
          if (input.jumpHeld) buffered = Math.max(buffered, step * 2);
        } else {
          coyote = Math.max(0, coyote - step);
        }

        if (buffered > 0 && (!airborne || (!jumped && coyote > 0))) {
          vy = impulse;
          airborne = true;
          jumped = true;
          airTime = 0;
          buffered = 0;
          coyote = 0;
          clearance = Math.max(0, clearance);
          tookOff = true;
        }
        buffered = Math.max(0, buffered - step);

        const standingPace = input.sprint && !input.crouch ? sprintPace : walkPace;
        const pace = (standingPace + (crouchPace - standingPace) * duck) * scale * paceScale;
        const speed = Math.hypot(vx, vz);

        if (!airborne && speed > 0) {
          const stopSpeed = 1.65 * scale * paceScale;
          let frictionMul = 1;
          if (inputMag > 0.01 && speed > 1e-4) {
            const align = (vx * ix + vz * iz) / speed;
            if (align < -0.05) frictionMul = 1.55;
          }
          const drop = Math.max(speed, stopSpeed) * groundFriction * frictionMul * step;
          const kept = Math.max(0, speed - drop) / speed;
          vx *= kept;
          vz *= kept;
        }

        if (inputMag > 0.001) {
          if (!airborne) {
            const add = Math.max(0, Math.min(pace - (vx * ix + vz * iz), step * groundAccel * pace));
            vx += ix * add;
            vz += iz * add;
          } else {
            // Hybrid CPMA / Quake air control: pure Quake air-strafe + high-speed CPMA turn steer & mid-air brake.
            const cap = 0.95 * scale * paceScale;
            const accelSpeed = 2.85 * scale * paceScale;
            const add = Math.max(0, Math.min(cap - (vx * ix + vz * iz), step * airAccel * accelSpeed));
            vx += ix * add;
            vz += iz * add;

            const curSpeed = Math.hypot(vx, vz);
            if (curSpeed > 0.2 * scale) {
              const dot = (vx * ix + vz * iz) / curSpeed;
              if (dot > 0.05 && curSpeed > 1.45 * scale * paceScale) {
                const k = 2.6 * dot * dot * step;
                const nx = vx + ix * curSpeed * k;
                const nz = vz + iz * curSpeed * k;
                const nLen = Math.hypot(nx, nz);
                if (nLen > 1e-6) {
                  vx = (nx / nLen) * curSpeed;
                  vz = (nz / nLen) * curSpeed;
                }
              } else if (dot < -0.25) {
                const brake = Math.min(curSpeed, 6.5 * scale * paceScale * step * (-dot));
                const keep = (curSpeed - brake) / curSpeed;
                vx *= keep;
                vz *= keep;
              }
            }
          }
        }

        const top = Math.hypot(vx, vz) / (maxSpeed * scale * paceScale);
        if (top > 1) {
          vx /= top;
          vz /= top;
        }

        const oldTuck = tuck;
        tuck = jumped ? 0.27 * scale * duck : 0;
        if (airborne) {
          let g = vy > 0 ? gravityUp : gravityFall;
          if (jumped && Math.abs(vy) < apexThreshold) g = gravityUp * 0.72;
          clearance += vy * step - 0.5 * g * step * step + tuck - oldTuck;
          vy = Math.max(-maxFallSpeed, vy - g * step);
          airTime += step;
        }

        const contact = move(vx * step, vz * step, airborne ? Math.max(0, clearance) : 0.18, airborne);
        if (contact.nx || contact.nz) {
          const into = vx * contact.nx + vz * contact.nz;
          if (into < 0) {
            vx -= into * contact.nx;
            vz -= into * contact.nz;
          }
        } else {
          if (contact.wallX) vx = 0;
          if (contact.wallZ) vz = 0;
        }

        if (airborne || contact.rise < -0.035) {
          clearance -= contact.rise;
          airborne = true;
          airTime = Math.max(0, airTime);
          if (clearance <= 0 && vy <= 0) {
            const impact = Math.min(1, Math.max(0, (-vy - 4.2 * scale) / (5.5 * scale)));
            if (impact > landing) landing = impact;
            airborne = false;
            clearance = 0;
            tuck = 0;
            vy = 0;
            airTime = -1;
            jumped = false;
            coyote = coyoteWindow;
          }
        }
      }

      return {
        speed: Math.hypot(vx, vz),
        height: Math.max(0, clearance),
        crouch: duck,
        jump: airborne ? Math.min(0.99, airTime / nominalJumpDuration) : -1,
        vx,
        vz,
        vy,
        grounded: !airborne,
        landing,
        tookOff,
        remainder,
      };
    }

    return {
      advance,
      queueJump() { buffered = bufferWindow; },
      stop() { vx = vz = buffered = 0; },
      reset() {
        vx = vz = vy = clearance = buffered = coyote = remainder = tuck = duck = 0;
        airborne = jumped = false;
        airTime = -1;
      },
    };
  }
  host.CinemaMovement = { create };
})(globalThis);
