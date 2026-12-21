import * as THREE from 'three';
import { WHEEL_ATTACH, REST_LENGTH, COM_HEIGHT } from './playerCar.js';
import { WHEEL_RADIUS } from './wheel.js';
import { clamp, lerp, damp } from './util.js';

export const GEAR_RATIOS = [3.15, 2.05, 1.5, 1.18, 0.97, 0.82];
const FINAL_DRIVE = 3.55;
const IDLE_RPM = 900;
const MAX_RPM = 7400;

const SPRING_K = 45000; // N/m per wheel
const DAMPER_BUMP = 4200;
const DAMPER_REBOUND = 5600;
const ARB_K = 21000; // anti-roll bar
const MAX_DRIVE = 12200; // N total at the rear axle
const MAX_REVERSE = 6000;
const MAX_NITRO = 9000;
const MAX_BRAKE = 15000; // N total

/**
 * Custom rigid-body vehicle with 4-wheel raycast suspension.
 * Body frame: origin at CoM, forward = -Z, up = +Y, right = +X.
 */
export class Vehicle {
  constructor() {
    this.pos = new THREE.Vector3(9.6, COM_HEIGHT, -20);
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.angVel = new THREE.Vector3();

    this.mass = 1400;
    this.invMass = 1 / this.mass;
    // local inertia (x = lateral/roll, y = vertical/yaw, z = longitudinal/pitch)
    this.inertia = new THREE.Vector3(2580, 2780, 640);
    this.invInertia = new THREE.Vector3(1 / 2580, 1 / 2780, 1 / 640);

    this.input = { up: false, down: false, left: false, right: false, handbrake: false, nitro: false };

    // smoothed controls
    this.steer = 0;
    this.throttle = 0;
    this.brake = 0;
    this.reverse = 0;

    // telemetry
    this.speed = 0; // signed forward m/s
    this.speedKmh = 0;
    this.rpm = IDLE_RPM;
    this.gear = 0; // 0 = N, -1 = R, 1..6
    this.shiftTimer = 0;
    this.nitro = 1;
    this.nitroActive = false;
    this.boost = 0;
    this.slip = 0;
    this.slipLateral = 0;
    this.braking = false;
    this.reversing = false;
    this.groundedCount = 4;

    this.wheels = WHEEL_ATTACH.map((attach, i) => ({
      attach: attach.clone(),
      isFront: i < 2,
      isRear: i >= 2,
      compression: 0.08,
      grounded: true,
      load: 3000,
      steer: 0,
      spin: 0,
      spinVel: 0,
      centerY: -(REST_LENGTH - 0.08),
      vLong: 0,
      vLat: 0,
    }));

    this._acc = 0;
    // scratch
    this._force = new THREE.Vector3();
    this._torque = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._tmp3 = new THREE.Vector3();
    this._tmpQ = new THREE.Quaternion();
  }

  reset(z = this.pos.z) {
    this.pos.set(9.6, COM_HEIGHT + 0.05, z);
    this.vel.set(0, 0, 0);
    this.angVel.set(0, 0, 0);
    this.quat.identity();
    this.steer = 0;
    this.speed = 0;
    this.gear = 1;
    this.shiftTimer = 0;
    this.rpm = IDLE_RPM;
  }

  /** World-space inverse inertia applied to a world torque/impulse vector. */
  _applyInvInertia(worldVec, out) {
    const q = this.quat;
    out.copy(worldVec).applyQuaternion(this._tmpQ.copy(q).invert());
    out.x *= this.invInertia.x;
    out.y *= this.invInertia.y;
    out.z *= this.invInertia.z;
    return out.applyQuaternion(q);
  }

  /** External impulse (N·s) applied at a world point. */
  applyImpulse(impulse, worldPoint) {
    this.vel.addScaledVector(impulse, this.invMass);
    const r = this._tmp.subVectors(worldPoint, this.pos);
    const tq = this._tmp2.crossVectors(r, impulse);
    this._applyInvInertia(tq, this._tmp3);
    this.angVel.add(this._tmp3);
  }

  /** Advance with fixed substeps. dt is simulation time (already time-scaled). */
  step(dt) {
    const h = 1 / 120;
    this._acc += dt;
    let n = 0;
    while (this._acc >= h && n < 10) {
      this._substep(h);
      this._acc -= h;
      n++;
    }
    if (n === 10) this._acc = 0;
  }

  _substep(dt) {
    const inp = this.input;
    const bUp = this._tmp3.set(0, 1, 0).applyQuaternion(this.quat).clone();
    const down = bUp.clone().negate();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);

    const speed = this.vel.dot(fwd);
    this.speed = speed;

    // ---------- driver inputs ----------
    this.steer = damp(this.steer, (inp.left ? 1 : 0) - (inp.right ? 1 : 0), 7, dt);
    const steerMax = 0.5 / (1 + Math.abs(speed) * 0.065);
    const steerAngle = this.steer * steerMax;

    // forward / brake / reverse logic
    let wantThrottle = inp.up ? 1 : 0;
    let wantBrake = 0;
    let wantReverse = 0;
    if (inp.down) {
      if (speed > 0.8) wantBrake = 1;
      else wantReverse = 1;
    }
    this.throttle = damp(this.throttle, wantThrottle, 12, dt);
    this.brake = damp(this.brake, wantBrake, 18, dt);
    this.reverse = damp(this.reverse, wantReverse, 10, dt);
    this.braking = wantBrake > 0.5 || (inp.handbrake && Math.abs(speed) > 0.5);
    this.reversing = wantReverse > 0.5;

    // ---------- gearbox ----------
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    const wheelRpm = (Math.abs(speed) / (2 * Math.PI * WHEEL_RADIUS)) * 60 * FINAL_DRIVE;
    if (wantReverse > 0.5) {
      this.gear = -1;
    } else if (Math.abs(speed) < 0.4 && wantThrottle < 0.1) {
      this.gear = 0;
    } else {
      if (this.gear <= 0) this.gear = 1;
      let rpmInGear = wheelRpm * GEAR_RATIOS[this.gear - 1];
      if (rpmInGear > 6700 && this.gear < 6 && this.shiftTimer <= 0) {
        this.gear++;
        this.shiftTimer = 0.32;
      } else if (this.gear > 1 && rpmInGear < 2250 && this.shiftTimer <= 0) {
        this.gear--;
        this.shiftTimer = 0.24;
      }
    }
    const ratio = this.gear === -1 ? 3.4 : this.gear >= 1 ? GEAR_RATIOS[this.gear - 1] : 0;
    let targetRpm = this.gear === 0 ? IDLE_RPM + wantThrottle * 3600 : clamp(wheelRpm * ratio, IDLE_RPM, MAX_RPM + 250);
    if (this.gear >= 1 && Math.abs(speed) < 4) targetRpm = Math.max(targetRpm, IDLE_RPM + wantThrottle * 2200 * (1 - Math.abs(speed) / 4));
    if (this.gear === -1) targetRpm = clamp(IDLE_RPM + Math.abs(speed) * 900, IDLE_RPM, 5200);
    this.rpm = damp(this.rpm, Math.min(targetRpm, MAX_RPM + 300), 9, dt);
    const shiftCut = this.shiftTimer > 0 ? 0.35 : 1;

    // nitro
    this.nitroActive = inp.nitro && this.nitro > 0.01 && wantThrottle > 0.5 && this.gear > 0;
    if (this.nitroActive) this.nitro = Math.max(0, this.nitro - dt * 0.26);
    else this.nitro = Math.min(1, this.nitro + dt * 0.055);
    this.boost = damp(this.boost, wantThrottle > 0.5 ? 1 : 0, 4, dt);

    // ---------- forces ----------
    const force = this._force.set(0, -9.81 * this.mass, 0);
    const torque = this._torque.set(0, 0, 0);
    const v = this.vel;
    const w = this.angVel;

    // aero drag + downforce
    const sp = v.length();
    force.addScaledVector(v, -0.42 * sp);
    force.addScaledVector(bUp, -0.5 * sp * sp);

    // ---------- suspension & tires ----------
    const wheels = this.wheels;
    const loads = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const wh = wheels[i];
      const aw = this._tmp.copy(wh.attach).applyQuaternion(this.quat).add(this.pos);
      const denom = Math.max(0.25, -down.y);
      const tGround = aw.y / denom;
      const distWC = tGround - WHEEL_RADIUS;
      let x = REST_LENGTH - distWC;
      let Fs = 0;
      let grounded = false;
      if (x > 0 && tGround < 3) {
        grounded = true;
        x = Math.min(x, REST_LENGTH + 0.06);
        const r = new THREE.Vector3().subVectors(aw, this.pos);
        const vA = new THREE.Vector3().crossVectors(w, r).add(v);
        const vSusp = vA.dot(down); // + when compressing
        Fs = SPRING_K * x + (vSusp > 0 ? DAMPER_BUMP : DAMPER_REBOUND) * vSusp;
        if (x > 0.26) Fs += 120000 * (x - 0.26); // bump stop
        Fs = Math.max(0, Fs);
        force.addScaledVector(bUp, Fs);
        torque.add(r.clone().cross(new THREE.Vector3().copy(bUp).multiplyScalar(Fs)));
      }
      wh.compression = x;
      wh.grounded = grounded;
      wh.load = Fs;
      loads[i] = Fs;
    }

    // anti-roll bars
    for (const pair of [[0, 1], [2, 3]]) {
      const [l, r] = pair;
      const diff = wheels[l].compression - wheels[r].compression;
      const arb = ARB_K * diff;
      loads[l] = Math.max(0, loads[l] + arb);
      loads[r] = Math.max(0, loads[r] - arb);
      if (wheels[l].grounded) {
        const aw = this._tmp.copy(wheels[l].attach).applyQuaternion(this.quat).add(this.pos);
        const rv = new THREE.Vector3().subVectors(aw, this.pos);
        const f = new THREE.Vector3().copy(bUp).multiplyScalar(arb);
        force.add(f);
        torque.add(rv.cross(f));
      }
      if (wheels[r].grounded) {
        const aw = this._tmp.copy(wheels[r].attach).applyQuaternion(this.quat).add(this.pos);
        const rv = new THREE.Vector3().subVectors(aw, this.pos);
        const f = new THREE.Vector3().copy(bUp).multiplyScalar(-arb);
        force.add(f);
        torque.add(rv.cross(f));
      }
    }

    // per-wheel tire forces
    let maxSlip = 0;
    for (let i = 0; i < 4; i++) {
      const wh = wheels[i];
      if (!wh.grounded) {
        wh.vLong = 0;
        wh.vLat = 0;
        wh.steer = wh.isFront ? steerAngle : 0;
        continue;
      }
      const aw = this._tmp.copy(wh.attach).applyQuaternion(this.quat).add(this.pos);
      const tGround = aw.y / Math.max(0.25, -down.y);
      const contact = new THREE.Vector3().copy(aw).addScaledVector(down, tGround);
      const rc = new THREE.Vector3().subVectors(contact, this.pos);

      const steerAng = wh.isFront ? steerAngle : 0;
      wh.steer = steerAng;
      const wFwd = new THREE.Vector3().copy(fwd).applyAxisAngle(bUp, steerAng).normalize();
      const wSide = new THREE.Vector3().crossVectors(bUp, wFwd).normalize();

      const vC = new THREE.Vector3().crossVectors(w, rc).add(v);
      const vLong = vC.dot(wFwd);
      const vLat = vC.dot(wSide);
      wh.vLong = vLong;
      wh.vLat = vLat;
      const N = loads[i];

      // ---- longitudinal ----
      let fLong = 0;
      if (wh.isRear) {
        const drive = this.throttle * MAX_DRIVE * shiftCut * Math.max(0.26, 1 - Math.max(0, speed) / 98);
        fLong += drive * 0.5;
        if (this.reverse > 0.05) fLong -= this.reverse * MAX_REVERSE * 0.5 * Math.max(0.25, 1 + Math.min(0, speed) / 18);
        if (this.nitroActive) fLong += MAX_NITRO * 0.5;
      }
      let brakeN = this.brake * MAX_BRAKE * (wh.isFront ? 0.62 : 0.38) * 0.5;
      if (inp.handbrake && wh.isRear) brakeN = 9000;
      if (brakeN > 0) {
        const maxStop = (Math.abs(vLong) * (this.mass / 4)) / dt;
        fLong -= Math.sign(vLong) * Math.min(brakeN, maxStop);
      }
      fLong -= vLong * 18; // rolling / driveline drag
      const longMu = inp.handbrake && wh.isRear ? 0.8 : 1.5;
      const maxLong = longMu * N;
      fLong = clamp(fLong, -maxLong, maxLong);

      // ---- lateral ----
      let mu = 1.25;
      if (inp.handbrake && wh.isRear) mu = 0.3;
      else if (wh.isRear && this.throttle > 0.85 && Math.abs(speed) < 18) mu = 1.02;
      const maxLat = mu * N;
      const fLat = -maxLat * Math.tanh(vLat * 4.2);
      maxSlip = Math.max(maxSlip, Math.abs(vLat));

      const Fw = new THREE.Vector3().addScaledVector(wFwd, fLong).addScaledVector(wSide, fLat);
      force.add(Fw);
      torque.add(rc.cross(Fw));
    }
    this.slipLateral = maxSlip;
    this.slip = damp(this.slip, clamp((maxSlip - 1.4) / 5, 0, 1), 10, dt);
    this.groundedCount = wheels.reduce((a, wh) => a + (wh.grounded ? 1 : 0), 0);

    // ---------- integrate ----------
    v.addScaledVector(force, dt * this.invMass);
    this._applyInvInertia(torque, this._tmp2);
    w.addScaledVector(this._tmp2, dt);
    w.multiplyScalar(1 - 0.55 * dt);

    // clamp angular velocity for stability
    const wl = w.length();
    if (wl > 9) w.multiplyScalar(9 / wl);

    this.pos.addScaledVector(v, dt);
    // quaternion integration: q += 0.5 * (w,0) * q * dt
    const q = this.quat;
    const wx = w.x, wy = w.y, wz = w.z;
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    q.x += 0.5 * dt * (wx * qw + wy * qz - wz * qy);
    q.y += 0.5 * dt * (wy * qw + wz * qx - wx * qz);
    q.z += 0.5 * dt * (wz * qw + wx * qy - wy * qx);
    q.w += 0.5 * dt * (-wx * qx - wy * qy - wz * qz);
    q.normalize();

    // never fall through the road
    if (this.pos.y < 0.22) {
      this.pos.y = 0.22;
      if (v.y < 0) v.y = 0;
    }

    // wheels: visual spin + spring travel
    for (let i = 0; i < 4; i++) {
      const wh = wheels[i];
      const locked = (inp.handbrake && wh.isRear) || (this.brake > 0.7 && Math.abs(wh.vLong) < 0.6);
      wh.spinVel = damp(wh.spinVel, locked ? 0 : wh.vLong / WHEEL_RADIUS, 14, dt);
      wh.spin += wh.spinVel * dt;
      const ext = wh.grounded ? clamp(wh.compression, -0.1, 0.42) : -0.1;
      wh.centerY = -(REST_LENGTH - ext);
    }

    this.speedKmh = Math.abs(speed) * 3.6;
  }
}
