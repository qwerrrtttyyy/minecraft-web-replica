import * as THREE from 'three';
import { professionDef } from '../core/village';
import { BALL } from './basketball';
import {
  sharedBasic,
  sharedBoxGeometry,
  sharedCanvasTexture,
  sharedLambert,
  sharedMappedLambert,
  sharedSphereGeometry,
} from './modelResources';
import { applyPostureLayer, type PostureSample } from './posture';

/**
 * 角色与生物模型：原版风格的盒装模型 + 程序化皮肤纹理。
 *
 * 几何 / 材质 / 纹理通过 modelResources 进程级共享，多个实例复用同一引用；
 * Group / Mesh 本身仍每实例新建，动画闭包与变换不受影响。
 */

const lambert = (color: number) => sharedLambert(color);

function box(w: number, h: number, d: number, mat: THREE.Material | THREE.Material[]): THREE.Mesh {
  const m = new THREE.Mesh(sharedBoxGeometry(w, h, d), mat);
  return m;
}

/** 肢体：顶部为旋转轴心 */
function limb(w: number, h: number, d: number, mat: THREE.Material | THREE.Material[]): THREE.Group {
  const g = new THREE.Group();
  const m = box(w, h, d, mat);
  m.position.y = -h / 2;
  g.add(m);
  return g;
}

function faceTexture(key: string, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  return sharedCanvasTexture(key, draw);
}

const SKIN = 0xb9855c;
const SHIRT = 0x00a8a8;
const PANTS = 0x3b3b8f;
const SHOE = 0x4a4a4a;

function steveHeadMaterials(): THREE.Material[] {
  const px = (ctx: CanvasRenderingContext2D, x: number, y: number, c: string) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, 1, 1);
  };
  const front = faceTexture('steve:front', (ctx) => {
    ctx.fillStyle = '#b9855c';
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillStyle = '#3c2e1e';
    ctx.fillRect(0, 0, 8, 2);
    px(ctx, 0, 2, '#3c2e1e');
    px(ctx, 7, 2, '#3c2e1e');
    // 眼睛
    px(ctx, 2, 3, '#ffffff');
    px(ctx, 3, 3, '#523d8c');
    px(ctx, 5, 3, '#523d8c');
    px(ctx, 6, 3, '#ffffff');
    // 鼻子与嘴
    px(ctx, 3, 4, '#a06a44');
    px(ctx, 4, 4, '#a06a44');
    px(ctx, 3, 5, '#6e4a32');
    px(ctx, 4, 5, '#6e4a32');
  });
  const side = faceTexture('steve:side', (ctx) => {
    ctx.fillStyle = '#b9855c';
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillStyle = '#3c2e1e';
    ctx.fillRect(0, 0, 8, 2);
    ctx.fillRect(0, 2, 1, 2);
  });
  const top = faceTexture('steve:top', (ctx) => {
    ctx.fillStyle = '#3c2e1e';
    ctx.fillRect(0, 0, 8, 8);
  });
  const skin = faceTexture('steve:skin', (ctx) => {
    ctx.fillStyle = '#b9855c';
    ctx.fillRect(0, 0, 8, 8);
  });
  const mk = (key: string, t: THREE.Texture) => sharedMappedLambert(key, t);
  // BoxGeometry 材质顺序: +x -x +y -y +z -z；正面朝 +z
  return [
    mk('steve:side', side),
    mk('steve:side', side),
    mk('steve:top', top),
    mk('steve:skin', skin),
    mk('steve:front', front),
    mk('steve:top', top),
  ];
}

export class PlayerModel {
  readonly group = new THREE.Group();
  private armL: THREE.Group;
  private armR: THREE.Group;
  private legL: THREE.Group;
  private legR: THREE.Group;
  private head: THREE.Mesh;
  private body: THREE.Mesh;

  constructor() {
    const skinM = lambert(SKIN);
    const shirtM = lambert(SHIRT);
    const pantsM = lambert(PANTS);
    const shoeM = lambert(SHOE);

    this.head = box(0.5, 0.5, 0.5, steveHeadMaterials());
    this.head.position.y = 1.75;
    this.body = box(0.5, 0.75, 0.25, shirtM);
    this.body.position.y = 1.125;

    const armMat = [shirtM, shirtM, shirtM, skinM, shirtM, shirtM];
    this.armL = limb(0.25, 0.75, 0.25, armMat);
    this.armL.position.set(-0.375, 1.5, 0);
    this.armR = limb(0.25, 0.75, 0.25, armMat);
    this.armR.position.set(0.375, 1.5, 0);

    const legMat = [pantsM, pantsM, pantsM, shoeM, pantsM, pantsM];
    this.legL = limb(0.25, 0.75, 0.25, legMat);
    this.legL.position.set(-0.125, 0.75, 0);
    this.legR = limb(0.25, 0.75, 0.25, legMat);
    this.legR.position.set(0.125, 0.75, 0);

    this.group.add(this.head, this.body, this.armL, this.armR, this.legL, this.legR);
  }

  update(pos: THREE.Vector3, yaw: number, walkPhase: number, moving: boolean, swing: number, pitch: number) {
    this.group.position.copy(pos);
    this.group.rotation.y = yaw;
    const amp = moving ? 0.75 : 0;
    const s = Math.sin(walkPhase) * amp;
    this.legL.rotation.x = s;
    this.legR.rotation.x = -s;
    this.armL.rotation.x = -s * 0.8;
    this.armR.rotation.x = s * 0.8;
    if (swing > 0) {
      this.armR.rotation.x = -Math.sin(swing * Math.PI) * 2.1;
    }
    this.head.rotation.x = pitch * 0.6;
  }
}

export interface MobModel {
  group: THREE.Group;
  /**
   * 第三参仅篮球使用：自旋角速度，用于分格线的轻微摆动。
   * 第四参为姿态采样（P4-B）：接入姿态的 builder 在其上叠加 attack / hurt / work 变换；
   * 省略不看第四参的旧 builder 完全不受影响（回落到原有腿摆）。
   */
  animate(phase: number, moving: boolean, spin?: { x: number; y: number; z: number }, pose?: PostureSample): void;
  /** 可选：在岗开关（村民用）。实体的在岗判定变化时调用，模型据此切换工作动作 */
  setWorking?(on: boolean): void;
}

/** 猪 */
export function buildPig(): MobModel {
  const group = new THREE.Group();
  const pink = lambert(0xf0a5a2);
  const darkPink = lambert(0xd87f7e);
  const body = box(0.62, 0.55, 1.0, pink);
  body.position.y = 0.72;
  const head = box(0.5, 0.5, 0.45, pink);
  head.position.set(0, 0.85, 0.68);
  const snout = box(0.26, 0.18, 0.08, darkPink);
  snout.position.set(0, 0.78, 0.94);
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.08, 0.08, 0.02, eyeM);
  eyeL.position.set(-0.14, 0.95, 0.91);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.14;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.2, 0.32],
    [0.2, 0.32],
    [-0.2, -0.32],
    [0.2, -0.32],
  ] as const) {
    const leg = limb(0.2, 0.45, 0.2, pink);
    leg.position.set(x, 0.45, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, head, snout, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.7 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 羊 */
export function buildSheep(): MobModel {
  const group = new THREE.Group();
  const wool = lambert(0xe9ecec);
  const face = lambert(0xc9b8a4);
  const legM = lambert(0x8a7a66);
  const body = box(0.72, 0.65, 1.05, wool);
  body.position.y = 0.82;
  const head = box(0.4, 0.42, 0.4, face);
  head.position.set(0, 1.0, 0.68);
  const woolCap = box(0.44, 0.2, 0.3, wool);
  woolCap.position.set(0, 1.22, 0.62);
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.07, 0.07, 0.02, eyeM);
  eyeL.position.set(-0.11, 1.02, 0.89);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.11;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.24, 0.34],
    [0.24, 0.34],
    [-0.24, -0.34],
    [0.24, -0.34],
  ] as const) {
    const leg = limb(0.18, 0.5, 0.18, legM);
    leg.position.set(x, 0.5, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, head, woolCap, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.65 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}
/** 僵尸：绿皮、双臂前伸的敌对生物 */
/** 骷髅：复用僵尸骨架，改白骨配色，手持骨箭 */
export function buildSkeleton(): MobModel {
  const group = new THREE.Group();
  const bone = lambert(0xe4e4d8);
  const boneDark = lambert(0xb9b9aa);
  const eyeM = lambert(0x1a1a1a);

  const body = box(0.5, 0.75, 0.25, boneDark);
  body.position.y = 1.125;
  // 肋骨纹理：几道白色横条
  for (let i = 0; i < 3; i++) {
    const rib = box(0.46, 0.06, 0.27, bone);
    rib.position.set(0, 0.9 + i * 0.2, 0);
    group.add(rib);
  }

  const head = box(0.5, 0.5, 0.5, bone);
  head.position.y = 1.75;
  const eyeL = box(0.1, 0.1, 0.02, eyeM);
  eyeL.position.set(-0.12, 1.8, 0.26);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;

  const armMat = [bone, bone, bone, bone, bone, bone];
  const arms: THREE.Group[] = [];
  for (const x of [-0.375, 0.375]) {
    const arm = limb(0.18, 0.75, 0.18, armMat);
    arm.position.set(x, 1.5, 0);
    arm.rotation.x = -Math.PI / 2.1;
    arms.push(arm);
    group.add(arm);
  }

  const legMat = [bone, bone, bone, boneDark, bone, bone];
  const legs: THREE.Group[] = [];
  for (const x of [-0.125, 0.125]) {
    const leg = limb(0.2, 0.75, 0.2, legMat);
    leg.position.set(x, 0.75, 0);
    legs.push(leg);
    group.add(leg);
  }

  group.add(body, head, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.72 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      arms[0].rotation.x = -Math.PI / 2.1 + Math.sin(phase * 0.5) * 0.12;
      arms[1].rotation.x = -Math.PI / 2.1 - Math.sin(phase * 0.5) * 0.12;
      if (pose) {
        applyPostureLayer(pose, { body, head, legs, arms, armRestX: [-Math.PI / 2.1, -Math.PI / 2.1] });
      }
    },
  };
}

export function buildZombie(): MobModel {
  const group = new THREE.Group();
  const skin = lambert(0x6d9c58);
  const shirt = lambert(0x2f6d63);
  const pants = lambert(0x35357c);
  const eyeM = lambert(0x1b2a16);

  const body = box(0.5, 0.75, 0.25, shirt);
  body.position.y = 1.125;

  const head = box(0.5, 0.5, 0.5, skin);
  head.position.y = 1.75;
  const eyeL = box(0.1, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.12, 1.8, 0.26);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const mouth = box(0.22, 0.04, 0.02, lambert(0x2c3f24));
  mouth.position.set(0, 1.63, 0.26);

  const armMat = [shirt, shirt, shirt, skin, shirt, shirt];
  const arms: THREE.Group[] = [];
  for (const x of [-0.375, 0.375]) {
    const arm = limb(0.25, 0.75, 0.25, armMat);
    arm.position.set(x, 1.5, 0);
    arm.rotation.x = -Math.PI / 2.1;
    arms.push(arm);
    group.add(arm);
  }

  const legMat = [pants, pants, pants, lambert(0x2a2a2a), pants, pants];
  const legs: THREE.Group[] = [];
  for (const x of [-0.125, 0.125]) {
    const leg = limb(0.25, 0.75, 0.25, legMat);
    leg.position.set(x, 0.75, 0);
    legs.push(leg);
    group.add(leg);
  }

  group.add(body, head, eyeL, eyeR, mouth);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.72 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      arms[0].rotation.x = -Math.PI / 2.1 + Math.sin(phase * 0.5) * 0.12;
      arms[1].rotation.x = -Math.PI / 2.1 - Math.sin(phase * 0.5) * 0.12;
      if (pose) {
        applyPostureLayer(pose, { body, head, legs, arms, armRestX: [-Math.PI / 2.1, -Math.PI / 2.1] });
      }
    },
  };
}

/** 马：长身长颈、鬃毛与长尾，草原上最高大的动物 */
export function buildHorse(): MobModel {
  const group = new THREE.Group();
  const coat = lambert(0x8a5a32);
  const dark = lambert(0x4a2f1c);
  const mane = lambert(0x2f1d10);
  const body = box(0.8, 0.62, 1.45, coat);
  body.position.y = 1.12;
  const neck = box(0.32, 0.6, 0.32, coat);
  neck.position.set(0, 1.62, 0.62);
  const head = box(0.34, 0.34, 0.62, coat);
  head.position.set(0, 1.92, 0.86);
  const muzzle = box(0.24, 0.22, 0.2, dark);
  muzzle.position.set(0, 1.84, 1.2);
  const maneBox = box(0.12, 0.62, 0.16, mane);
  maneBox.position.set(0, 1.66, 0.44);
  const tail = box(0.12, 0.5, 0.12, dark);
  tail.position.set(0, 1.18, -0.82);
  const earL = box(0.08, 0.16, 0.06, coat);
  earL.position.set(-0.12, 2.14, 0.8);
  const earR = earL.clone();
  earR.position.x = 0.12;
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.07, 0.07, 0.02, eyeM);
  eyeL.position.set(-0.14, 1.98, 1.12);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.14;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.24, 0.5],
    [0.24, 0.5],
    [-0.24, -0.5],
    [0.24, -0.5],
  ] as const) {
    const leg = limb(0.16, 0.82, 0.16, dark);
    leg.position.set(x, 0.82, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, neck, head, muzzle, maneBox, tail, earL, earR, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.55 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 野牛：厚重躯干 + 肩峰 + 弯角，草原上最壮实的动物 */
export function buildBison(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0x4a3524);
  const dark = lambert(0x33241a);
  const horn = lambert(0xd8cfc0);
  const body = box(1.0, 0.78, 1.4, fur);
  body.position.y = 1.05;
  const hump = box(0.9, 0.42, 0.6, dark);
  hump.position.set(0, 1.5, 0.32);
  const head = box(0.55, 0.5, 0.5, dark);
  head.position.set(0, 1.18, 0.86);
  const beard = box(0.34, 0.26, 0.12, dark);
  beard.position.set(0, 0.86, 0.98);
  const hornL = box(0.24, 0.08, 0.08, horn);
  hornL.position.set(-0.36, 1.44, 0.86);
  const hornR = hornL.clone();
  hornR.position.x = 0.36;
  const eyeM = lambert(0x101010);
  const eyeL = box(0.07, 0.07, 0.02, eyeM);
  eyeL.position.set(-0.2, 1.24, 1.1);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.2;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.3, 0.48],
    [0.3, 0.48],
    [-0.3, -0.48],
    [0.3, -0.48],
  ] as const) {
    const leg = limb(0.2, 0.72, 0.2, dark);
    leg.position.set(x, 0.72, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, hump, head, beard, hornL, hornR, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.45 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 羊驼：蓬松身 + 长颈小耳，温顺的产毛动物 */
export function buildAlpaca(): MobModel {
  const group = new THREE.Group();
  const wool = lambert(0xe8dcc8);
  const face = lambert(0xc9b8a0);
  const body = box(0.72, 0.62, 1.0, wool);
  body.position.y = 1.05;
  const neck = box(0.26, 0.72, 0.26, wool);
  neck.position.set(0, 1.75, 0.4);
  const head = box(0.34, 0.32, 0.34, wool);
  head.position.set(0, 2.14, 0.4);
  const muzzle = box(0.28, 0.22, 0.08, face);
  muzzle.position.set(0, 2.08, 0.58);
  const earL = box(0.08, 0.14, 0.06, face);
  earL.position.set(-0.14, 2.36, 0.36);
  const earR = earL.clone();
  earR.position.x = 0.14;
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.07, 0.07, 0.02, eyeM);
  eyeL.position.set(-0.12, 2.2, 0.6);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.22, 0.34],
    [0.22, 0.34],
    [-0.22, -0.34],
    [0.22, -0.34],
  ] as const) {
    const leg = limb(0.14, 0.68, 0.14, face);
    leg.position.set(x, 0.68, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, neck, head, muzzle, earL, earR, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.6 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 狐狸：小体型、尖吻大尾，轻快敏捷 */
export function buildFox(): MobModel {
  const group = new THREE.Group();
  const orange = lambert(0xd8722c);
  const cream = lambert(0xf2ece0);
  const dark = lambert(0x2a1c14);
  const body = box(0.42, 0.34, 0.72, orange);
  body.position.y = 0.5;
  const head = box(0.34, 0.32, 0.34, orange);
  head.position.set(0, 0.74, 0.44);
  const snout = box(0.18, 0.14, 0.2, cream);
  snout.position.set(0, 0.66, 0.64);
  const nose = box(0.07, 0.07, 0.04, dark);
  nose.position.set(0, 0.68, 0.75);
  const earL = box(0.08, 0.16, 0.06, orange);
  earL.position.set(-0.12, 0.98, 0.4);
  const earR = earL.clone();
  earR.position.x = 0.12;
  const tail = box(0.18, 0.18, 0.44, cream);
  tail.position.set(0, 0.56, -0.5);
  const tailBase = box(0.18, 0.18, 0.16, orange);
  tailBase.position.set(0, 0.52, -0.32);
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.06, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.12, 0.8, 0.6);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.14, 0.24],
    [0.14, 0.24],
    [-0.14, -0.24],
    [0.14, -0.24],
  ] as const) {
    const leg = limb(0.1, 0.42, 0.1, dark);
    leg.position.set(x, 0.42, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, head, snout, nose, earL, earR, tail, tailBase, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.8 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs, extras: [tail] });
    },
  };
}

/** 牛：白身棕斑、双角与粉鼻 */
export function buildCow(): MobModel {
  const group = new THREE.Group();
  const brown = lambert(0x5b3f2a);
  const white = lambert(0xe8e2d5);
  const pink = lambert(0xdca0a0);
  const body = box(0.8, 0.7, 1.2, white);
  body.position.y = 0.95;
  const patch = box(0.82, 0.5, 0.5, brown);
  patch.position.set(0, 1.0, -0.3);
  const head = box(0.55, 0.5, 0.5, brown);
  head.position.set(0, 1.15, 0.78);
  const muzzle = box(0.36, 0.24, 0.1, pink);
  muzzle.position.set(0, 1.0, 1.05);
  const hornL = box(0.1, 0.16, 0.1, white);
  hornL.position.set(-0.22, 1.45, 0.78);
  const hornR = hornL.clone();
  hornR.position.x = 0.22;
  const eyeM = lambert(0x1a1a1a);
  const eyeL = box(0.08, 0.08, 0.02, eyeM);
  eyeL.position.set(-0.16, 1.22, 1.02);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.16;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.26, 0.38],
    [0.26, 0.38],
    [-0.26, -0.38],
    [0.26, -0.38],
  ] as const) {
    const leg = limb(0.2, 0.6, 0.2, brown);
    leg.position.set(x, 0.6, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, patch, head, muzzle, hornL, hornR, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.6 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 鸡：白羽红冠、黄喙与短腿 */
export function buildChicken(): MobModel {
  const group = new THREE.Group();
  const white = lambert(0xf2f0e8);
  const red = lambert(0xc0392b);
  const yellow = lambert(0xe8c24b);
  const eyeM = lambert(0x1a1a1a);
  const body = box(0.35, 0.35, 0.45, white);
  body.position.y = 0.35;
  const head = box(0.26, 0.26, 0.26, white);
  head.position.set(0, 0.6, 0.18);
  const beak = box(0.12, 0.08, 0.1, yellow);
  beak.position.set(0, 0.56, 0.34);
  const comb = box(0.08, 0.12, 0.18, red);
  comb.position.set(0, 0.76, 0.14);
  const wattle = box(0.08, 0.1, 0.06, red);
  wattle.position.set(0, 0.46, 0.32);
  const eyeL = box(0.05, 0.05, 0.02, eyeM);
  eyeL.position.set(-0.09, 0.64, 0.3);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.09;
  const legs: THREE.Group[] = [];
  for (const x of [-0.1, 0.1]) {
    const leg = limb(0.07, 0.28, 0.07, yellow);
    leg.position.set(x, 0.28, 0);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, head, beak, comb, wattle, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.8 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 兔：灰褐毛、长耳与白尾 */
export function buildRabbit(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0x9c8b7a);
  const furLight = lambert(0xd9d2c5);
  const eyeM = lambert(0x1a1a1a);
  const body = box(0.4, 0.38, 0.55, fur);
  body.position.y = 0.32;
  const head = box(0.32, 0.3, 0.3, fur);
  head.position.set(0, 0.46, 0.34);
  const earL = box(0.1, 0.34, 0.08, fur);
  earL.position.set(-0.1, 0.76, 0.3);
  const earR = box(0.1, 0.34, 0.08, fur);
  earR.position.set(0.1, 0.76, 0.3);
  const tail = box(0.16, 0.16, 0.16, furLight);
  tail.position.set(0, 0.38, -0.34);
  const eyeL = box(0.06, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.1, 0.5, 0.5);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.1;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.14, 0.18],
    [0.14, 0.18],
    [-0.14, -0.18],
    [0.14, -0.18],
  ] as const) {
    const leg = limb(0.12, 0.24, 0.14, fur);
    leg.position.set(x, 0.24, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, head, earL, earR, tail, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.85 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs, extras: [earL, earR] });
    },
  };
}

/** 麋鹿（大陆）：瘦长褐身、浅色臀斑与分叉鹿角，腿部动画比牛更轻快 */
export function buildElk(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0x8a6544);
  const dark = lambert(0x5b422e);
  const cream = lambert(0xd8c8a8);
  const antlerM = lambert(0xc6b18a);
  const eyeM = lambert(0x171512);
  const body = box(0.62, 0.62, 1.08, fur);
  body.position.y = 1.08;
  const rump = box(0.5, 0.42, 0.28, cream);
  rump.position.set(0, 1.12, -0.48);
  const neck = box(0.3, 0.62, 0.32, dark);
  neck.position.set(0, 1.42, 0.48);
  neck.rotation.x = -0.22;
  const head = box(0.34, 0.32, 0.5, fur);
  head.position.set(0, 1.68, 0.68);
  const snout = box(0.24, 0.18, 0.2, dark);
  snout.position.set(0, 1.6, 0.98);
  for (const side of [-1, 1]) {
    const eye = box(0.055, 0.055, 0.025, eyeM);
    eye.position.set(side * 0.12, 1.74, 0.92);
    group.add(eye);
    const beam = box(0.07, 0.46, 0.07, antlerM);
    beam.position.set(side * 0.17, 1.98, 0.62);
    beam.rotation.z = side * -0.28;
    const tine1 = box(0.06, 0.28, 0.06, antlerM);
    tine1.position.set(side * 0.3, 2.08, 0.62);
    tine1.rotation.z = side * -0.65;
    const tine2 = box(0.05, 0.22, 0.05, antlerM);
    tine2.position.set(side * 0.18, 2.16, 0.45);
    tine2.rotation.x = 0.55;
    group.add(beam, tine1, tine2);
  }
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.2, 0.38],
    [0.2, 0.38],
    [-0.2, -0.38],
    [0.2, -0.38],
  ] as const) {
    const leg = limb(0.14, 0.82, 0.16, dark);
    leg.position.set(x, 0.82, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, rump, neck, head, snout);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.72 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      head.rotation.x = moving ? Math.sin(phase * 2) * 0.035 : 0;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 野牛（大陆）：宽肩厚躯、短弯角与深色蹄腿，受击后会低头反击 */
export function buildContinentBison(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0x594033);
  const shaggy = lambert(0x3d2b24);
  const hornM = lambert(0xd6c9aa);
  const eyeM = lambert(0x151210);
  const body = box(0.94, 0.82, 1.28, fur);
  body.position.y = 1.02;
  const shoulders = box(1.02, 0.58, 0.58, shaggy);
  shoulders.position.set(0, 1.28, 0.32);
  const head = box(0.56, 0.5, 0.48, shaggy);
  head.position.set(0, 1.12, 0.82);
  const muzzle = box(0.4, 0.25, 0.16, fur);
  muzzle.position.set(0, 0.98, 1.1);
  for (const side of [-1, 1]) {
    const horn = box(0.3, 0.12, 0.14, hornM);
    horn.position.set(side * 0.37, 1.36, 0.8);
    horn.rotation.z = side * 0.28;
    const eye = box(0.06, 0.06, 0.025, eyeM);
    eye.position.set(side * 0.18, 1.18, 1.07);
    group.add(horn, eye);
  }
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.29, 0.42],
    [0.29, 0.42],
    [-0.29, -0.42],
    [0.29, -0.42],
  ] as const) {
    const leg = limb(0.22, 0.64, 0.24, shaggy);
    leg.position.set(x, 0.64, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, shoulders, head, muzzle);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.55 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      head.rotation.x = moving ? -0.08 : 0;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 雪豹（大陆）：灰白绒毛、黑色斑纹、粗长尾与低伏体态，适合山地跃迁 */
export function buildSnowLeopard(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0xc8ccd0);
  const spot = lambert(0x555e66);
  const belly = lambert(0xe8e8e2);
  const eyeM = lambert(0x9fc86a);
  const body = box(0.62, 0.48, 1.08, fur);
  body.position.y = 0.62;
  const chest = box(0.54, 0.42, 0.34, belly);
  chest.position.set(0, 0.56, 0.4);
  const head = box(0.44, 0.38, 0.4, fur);
  head.position.set(0, 0.82, 0.66);
  for (const side of [-1, 1]) {
    const ear = box(0.12, 0.14, 0.1, spot);
    ear.position.set(side * 0.15, 1.06, 0.62);
    const eye = box(0.07, 0.05, 0.025, eyeM);
    eye.position.set(side * 0.12, 0.86, 0.87);
    group.add(ear, eye);
  }
  for (const [x, z] of [
    [-0.2, 0.18],
    [0.2, -0.12],
    [-0.14, -0.34],
    [0.15, 0.36],
  ] as const) {
    const mark = box(0.12, 0.08, 0.12, spot);
    mark.position.set(x, 0.86, z);
    group.add(mark);
  }
  const tail = limb(0.14, 0.82, 0.14, fur);
  tail.position.set(0, 0.68, -0.58);
  tail.rotation.x = -1.05;
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.2, 0.38],
    [0.2, 0.38],
    [-0.2, -0.38],
    [0.2, -0.38],
  ] as const) {
    const leg = limb(0.16, 0.44, 0.18, spot);
    leg.position.set(x, 0.44, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, chest, head, tail);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.78 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      tail.rotation.z = Math.sin(phase * 0.8) * 0.16;
      if (pose) applyPostureLayer(pose, { body, head, legs, extras: [tail] });
    },
  };
}

/** 金雕（大陆）：深褐宽翼、金棕色头颈与白色尾基，滑翔时翼尖上翘 */
export function buildGoldenEagle(): MobModel {
  const group = new THREE.Group();
  const bodyM = lambert(0x49352a);
  const gold = lambert(0xb08a48);
  const featherM = lambert(0x6a5140);
  const white = lambert(0xd8d4c8);
  const beakM = lambert(0xd6b45a);
  const eyeM = lambert(0x17130e);
  const body = box(0.38, 0.36, 0.58, bodyM);
  body.position.y = 0.48;
  const head = box(0.25, 0.24, 0.24, gold);
  head.position.set(0, 0.72, 0.3);
  const beak = box(0.1, 0.12, 0.18, beakM);
  beak.position.set(0, 0.68, 0.46);
  beak.rotation.x = 0.28;
  const tail = box(0.3, 0.035, 0.32, white);
  tail.position.set(0, 0.42, -0.42);
  const wingL = box(0.78, 0.035, 0.4, featherM);
  wingL.position.set(-0.52, 0.58, 0);
  const wingR = wingL.clone();
  wingR.position.x = 0.52;
  for (const side of [-1, 1]) {
    const eye = box(0.05, 0.05, 0.02, eyeM);
    eye.position.set(side * 0.09, 0.77, 0.41);
    group.add(eye);
    for (let i = 0; i < 3; i++) {
      const tip = box(0.16, 0.025, 0.32 - i * 0.04, bodyM);
      tip.position.set(side * (0.62 + i * 0.12), 0.56 - i * 0.015, -0.04 + i * 0.04);
      group.add(tip);
    }
  }
  group.add(body, head, beak, tail, wingL, wingR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const flap = Math.sin(phase * 4.2) * 0.5;
      wingL.rotation.z = 0.18 + flap;
      wingR.rotation.z = -0.18 - flap;
      tail.rotation.x = 0.18 + (moving ? Math.sin(phase * 2) * 0.08 : 0);
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR], extras: [tail] });
    },
  };
}

/** 苦力怕：绿皮、四足、无颈的裂口脸（内容更新：更多生物） */
export function buildCreeper(): MobModel {
  const group = new THREE.Group();
  const skin = lambert(0x5fbf4a);
  const skinDark = lambert(0x3f8a33);
  const face = lambert(0x1d2c19);
  const body = box(0.5, 0.75, 0.3, skin);
  body.position.y = 1.05;
  const head = box(0.52, 0.5, 0.42, skin);
  head.position.y = 1.75;
  const eyeL = box(0.1, 0.12, 0.02, face);
  eyeL.position.set(-0.13, 1.82, 0.22);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.13;
  const mouth = box(0.16, 0.14, 0.02, face);
  mouth.position.set(0, 1.62, 0.22);
  const legs: THREE.Group[] = [];
  for (const x of [-0.14, 0.14]) {
    for (const z of [-0.12, 0.12]) {
      const leg = limb(0.2, 0.65, 0.2, z > 0 ? skin : skinDark);
      leg.position.set(x, 0.65, z);
      legs.push(leg);
      group.add(leg);
    }
  }
  group.add(body, head, eyeL, eyeR, mouth);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.7 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      legs[2].rotation.x = -s;
      legs[3].rotation.x = s;
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
  };
}

/** 蜘蛛：黑褐躯体 + 八条分节腿 + 红色眼组 */
export function buildSpider(): MobModel {
  const group = new THREE.Group();
  const body = lambert(0x2b2118);
  const headM = lambert(0x3b2d20);
  const eyeM = lambert(0xc4302a);
  const abdomen = box(0.62, 0.42, 0.66, body);
  abdomen.position.set(0, 0.5, -0.32);
  const head = box(0.42, 0.34, 0.4, headM);
  head.position.set(0, 0.48, 0.25);
  for (const [x, y] of [
    [-0.12, 0.56],
    [0.12, 0.56],
    [-0.16, 0.48],
    [0.16, 0.48],
  ] as const) {
    const eye = box(0.06, 0.06, 0.02, eyeM);
    eye.position.set(x, y, 0.46);
    group.add(eye);
  }
  const legs: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const leg = new THREE.Group();
      const upper = box(0.1, 0.1, 0.55, body);
      upper.position.set(side * 0.36, 0.08, 0.2 - i * 0.16);
      upper.rotation.y = side * (0.3 + i * 0.16);
      const lower = box(0.08, 0.42, 0.08, body);
      lower.position.set(side * 0.56, -0.2, 0.2 - i * 0.16);
      leg.add(upper, lower);
      leg.position.y = 0.5;
      legs.push(leg);
      group.add(leg);
    }
  }
  group.add(abdomen, head);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.5 : 0;
      legs.forEach((leg, i) => {
        leg.rotation.x = (i % 2 ? -s : s) * 0.6;
      });
      if (pose) applyPostureLayer(pose, { body: abdomen, head, legs, legSigns: [1, -1] });
    },
  };
}

/** 鱿鱼：紫色外套膜 + 八条触腕 + 大白眼（水中悬浮） */
export function buildSquid(): MobModel {
  const group = new THREE.Group();
  const skin = lambert(0x8a5aa8);
  const skinDark = lambert(0x6d4387);
  const eyeWhite = lambert(0xf4f0ea);
  const eyeM = lambert(0x1a1a1a);
  const mantle = box(0.55, 0.6, 0.55, skin);
  mantle.position.y = 0.52;
  const head = box(0.4, 0.28, 0.4, skinDark);
  head.position.y = 0.18;
  const eyeL = box(0.1, 0.1, 0.02, eyeWhite);
  eyeL.position.set(-0.12, 0.2, 0.21);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const pupilL = box(0.05, 0.05, 0.02, eyeM);
  pupilL.position.set(-0.12, 0.2, 0.23);
  const pupilR = pupilL.clone();
  pupilR.position.x = 0.12;
  const tentacles: THREE.Group[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const t = limb(0.07, 0.32, 0.07, i % 2 ? skin : skinDark);
    t.position.set(Math.cos(a) * 0.16, 0.06, Math.sin(a) * 0.16);
    tentacles.push(t);
    group.add(t);
  }
  group.add(mantle, head, eyeL, eyeR, pupilL, pupilR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      tentacles.forEach((t, i) => {
        t.rotation.x = Math.sin(phase * (moving ? 1.6 : 0.7) + i) * 0.22;
      });
      if (pose) applyPostureLayer(pose, { body: mantle, head, extras: tentacles });
    },
  };
}

/** 蜜蜂：黄黑条纹身体 + 半透明双翼，翅膀高频扇动（愿春风永续） */
/** 星蛾（1.6.12 行星式内容更新）：夜行飞蛾——柔光蛾身、大而薄的双翅、羽状触角与腹端萤点 */
export function buildStarMoth(): MobModel {
  const group = new THREE.Group();
  const bodyM = lambert(0xd8d4c4);
  const bodyDark = lambert(0x8a8474);
  const eyeM = lambert(0x141414);
  const wingMat = sharedBasic(
    'star_moth:wing',
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xbfe8d8,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
  );
  const glowMat = sharedBasic('star_moth:glow', () => new THREE.MeshBasicMaterial({ color: 0xfff6d8 }));
  const body = box(0.36, 0.32, 0.52, bodyM);
  body.position.y = 0.5;
  const head = box(0.26, 0.26, 0.2, bodyDark);
  head.position.set(0, 0.54, 0.34);
  const eyeL = box(0.06, 0.07, 0.02, eyeM);
  eyeL.position.set(-0.1, 0.58, 0.45);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.1;
  // 羽状触角：两根小短棒斜向前上
  const antennaL = limb(0.03, 0.16, 0.03, bodyDark);
  antennaL.position.set(-0.07, 0.68, 0.42);
  antennaL.rotation.x = -0.7;
  const antennaR = limb(0.03, 0.16, 0.03, bodyDark);
  antennaR.position.set(0.07, 0.68, 0.42);
  antennaR.rotation.x = -0.7;
  // 大而薄的双翅（比蜜蜂更宽）
  const wingL = box(0.52, 0.02, 0.3, wingMat);
  wingL.position.set(-0.32, 0.62, 0);
  wingL.rotation.z = 0.5;
  const wingR = box(0.52, 0.02, 0.3, wingMat);
  wingR.position.set(0.32, 0.62, 0);
  wingR.rotation.z = -0.5;
  // 腹端萤点：暗夜里可见的微光
  const glow = box(0.1, 0.1, 0.14, glowMat);
  glow.position.set(0, 0.5, -0.2);
  group.add(body, head, eyeL, eyeR, antennaL, antennaR, wingL, wingR, glow);
  return {
    group,
    animate(phase, _moving, _spin, pose) {
      // 翅膀扇动比蜜蜂更缓更柔
      const flap = Math.sin(phase * 10) * 0.85;
      wingL.rotation.z = 0.5 + flap;
      wingR.rotation.z = -0.5 - flap;
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR] });
    },
  };
}

/** 陨星浮灵（1.6.12 行星式内容更新）：陨星荒原的敌对残响——浮空岩壳 + 裂纹橙光 */
export function buildMeteorWisp(): MobModel {
  const group = new THREE.Group();
  const rock = lambert(0x4a4d55);
  const rockDark = lambert(0x2e3138);
  const crackMat = sharedBasic('meteor_wisp:crack', () => new THREE.MeshBasicMaterial({ color: 0xff9a5a }));
  const eyeMat = sharedBasic('meteor_wisp:eye', () => new THREE.MeshBasicMaterial({ color: 0xffd8a8 }));
  const shell = box(0.55, 0.5, 0.55, rock);
  shell.position.y = 0.62;
  const cap = box(0.42, 0.14, 0.42, rockDark);
  cap.position.y = 0.92;
  const eyeL = box(0.1, 0.12, 0.02, eyeMat);
  eyeL.position.set(-0.12, 0.66, 0.28);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  // 壳体裂纹：橙光从裂隙里透出
  const crackF = box(0.36, 0.03, 0.02, crackMat);
  crackF.position.set(0, 0.55, 0.28);
  const crackL = box(0.02, 0.03, 0.36, crackMat);
  crackL.position.set(-0.28, 0.55, 0);
  const crackR = crackL.clone();
  crackR.position.x = 0.28;
  // 环绕的碎石残片
  const shardL = limb(0.08, 0.2, 0.08, rockDark);
  shardL.position.set(-0.3, 0.35, 0.1);
  shardL.rotation.z = 0.5;
  const shardR = limb(0.08, 0.2, 0.08, rockDark);
  shardR.position.set(0.3, 0.35, 0.1);
  shardR.rotation.z = -0.5;
  group.add(shell, cap, eyeL, eyeR, crackF, crackL, crackR, shardL, shardR);
  return {
    group,
    animate(phase, _moving, _spin, pose) {
      // 壳体轻微起伏（浮空感），碎石随移动摆动
      shell.position.y = 0.62 + Math.sin(phase * 3) * 0.03;
      cap.position.y = shell.position.y + 0.3;
      shardL.rotation.x = Math.sin(phase * 4) * 0.25;
      shardR.rotation.x = -Math.sin(phase * 4) * 0.25;
      if (pose) applyPostureLayer(pose, { body: shell, head: cap });
    },
  };
}

export function buildCaveBat(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0x4a3f38);
  const furDark = lambert(0x322a26);
  const eyeMat = sharedBasic('cave_bat:eye', () => new THREE.MeshBasicMaterial({ color: 0xd8c8a8 }));
  const wingMat = lambert(0x3a312c);
  const body = box(0.32, 0.28, 0.4, fur);
  body.position.y = 0.62;
  const head = box(0.24, 0.22, 0.2, furDark);
  head.position.set(0, 0.68, 0.28);
  const earL = limb(0.06, 0.14, 0.04, furDark);
  earL.position.set(-0.09, 0.82, 0.28);
  earL.rotation.z = 0.3;
  const earR = limb(0.06, 0.14, 0.04, furDark);
  earR.position.set(0.09, 0.82, 0.28);
  earR.rotation.z = -0.3;
  const eyeL = box(0.05, 0.05, 0.02, eyeMat);
  eyeL.position.set(-0.07, 0.7, 0.38);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.07;
  const wingL = box(0.5, 0.02, 0.32, wingMat);
  wingL.position.set(-0.3, 0.66, 0);
  wingL.rotation.z = 0.35;
  const wingR = box(0.5, 0.02, 0.32, wingMat);
  wingR.position.set(0.3, 0.66, 0);
  wingR.rotation.z = -0.35;
  group.add(body, head, earL, earR, eyeL, eyeR, wingL, wingR);
  return {
    group,
    animate(phase, _moving, _spin, pose) {
      const flap = Math.sin(phase * 14) * 0.75;
      wingL.rotation.z = 0.35 + flap;
      wingR.rotation.z = -0.35 - flap;
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR] });
    },
  };
}

export function buildKarstBeetle(): MobModel {
  const group = new THREE.Group();
  const shell = lambert(0x5a4a3a);
  const shellDark = lambert(0x3a3028);
  const legMat = lambert(0x2e251e);
  const eyeMat = sharedBasic('karst_beetle:eye', () => new THREE.MeshBasicMaterial({ color: 0xffd8a8 }));
  const body = box(0.56, 0.3, 0.64, shell);
  body.position.y = 0.42;
  const ridge = box(0.12, 0.06, 0.56, shellDark);
  ridge.position.y = 0.59;
  const head = box(0.34, 0.24, 0.24, shellDark);
  head.position.set(0, 0.4, 0.42);
  const hornL = limb(0.05, 0.2, 0.05, shellDark);
  hornL.position.set(-0.1, 0.52, 0.56);
  hornL.rotation.x = -0.5;
  const hornR = limb(0.05, 0.2, 0.05, shellDark);
  hornR.position.set(0.1, 0.52, 0.56);
  hornR.rotation.x = -0.5;
  const eyeL = box(0.05, 0.05, 0.02, eyeMat);
  eyeL.position.set(-0.12, 0.44, 0.55);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const legs: ReturnType<typeof limb>[] = [];
  for (const x of [-0.32, 0.32]) {
    for (const z of [-0.2, 0.04, 0.26]) {
      const leg = limb(0.06, 0.24, 0.06, legMat);
      leg.position.set(x, 0.24, z);
      leg.rotation.z = x < 0 ? 0.6 : -0.6;
      legs.push(leg);
    }
  }
  group.add(body, ridge, head, hornL, hornR, eyeL, eyeR, ...legs);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      if (moving) {
        legs.forEach((leg, i) => {
          leg.rotation.x = Math.sin(phase * 10 + i) * 0.35;
        });
      }
      if (pose) applyPostureLayer(pose, { body, head });
    },
  };
}

export function buildBee(): MobModel {
  const group = new THREE.Group();
  const fur = lambert(0xe8b830);
  const furLight = lambert(0xf6d25a);
  const stripe = lambert(0x2a2418);
  const eyeM = lambert(0x141414);
  const wingMat = sharedBasic(
    'bee:wing',
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xdff4ff,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
  );
  // 身体：略呈椭圆的盒装，长度沿 z 轴
  const body = box(0.46, 0.36, 0.6, fur);
  body.position.y = 0.58;
  const belly = box(0.34, 0.2, 0.5, furLight);
  belly.position.set(0, 0.42, 0.02);
  // 三道黑条纹（沿 z 方向环绕）
  const stripes: THREE.Mesh[] = [];
  for (const z of [-0.18, 0.02, 0.22]) {
    const s = box(0.48, 0.38, 0.07, stripe);
    s.position.set(0, 0.58, z);
    stripes.push(s);
    group.add(s);
  }
  // 头
  const head = box(0.3, 0.3, 0.24, stripe);
  head.position.set(0, 0.62, 0.42);
  const eyeL = box(0.07, 0.08, 0.02, eyeM);
  eyeL.position.set(-0.12, 0.67, 0.55);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  // 螫针
  const sting = box(0.08, 0.08, 0.14, stripe);
  sting.position.set(0, 0.55, -0.37);
  // 双翼：薄盒模拟半透明翅面，根部位於身体上方
  const wingL = box(0.46, 0.02, 0.24, wingMat);
  wingL.position.set(-0.3, 0.8, 0.02);
  wingL.rotation.z = 0.38;
  const wingR = box(0.46, 0.02, 0.24, wingMat);
  wingR.position.set(0.3, 0.8, 0.02);
  wingR.rotation.z = -0.38;
  // 足：四条细短腿，收拢在身体下方
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.2, 0.16],
    [0.2, 0.16],
    [-0.2, -0.12],
    [0.2, -0.12],
  ] as const) {
    const leg = limb(0.05, 0.22, 0.05, stripe);
    leg.position.set(x, 0.42, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, belly, head, eyeL, eyeR, sting, wingL, wingR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      // 翅膀扇动频率远高于步行动画；悬停时也保持扇动
      const flap = Math.sin(phase * 8.5) * 0.75;
      wingL.rotation.z = 0.38 + flap;
      wingR.rotation.z = -0.38 - flap;
      wingL.rotation.x = Math.cos(phase * 8.5) * 0.12;
      wingR.rotation.x = -Math.cos(phase * 8.5) * 0.12;
      legs.forEach((leg, i) => {
        leg.rotation.x = moving ? Math.sin(phase * 2.2 + i) * 0.25 : 0;
      });
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR], legs });
    },
  };
}

/** 沙滩蟹（热带风光）：红色圆壳 + 双钳 + 六短腿，钳子随行走轻微开合 */
export function buildCrab(): MobModel {
  const group = new THREE.Group();
  const shell = lambert(0xc4453a);
  const shellLight = lambert(0xe0604e);
  const claw = lambert(0xd4544a);
  const eyeM = lambert(0x141414);
  // 圆壳：扁宽盒体贴地
  const body = box(0.5, 0.22, 0.42, shell);
  body.position.y = 0.24;
  const top = box(0.4, 0.1, 0.32, shellLight);
  top.position.set(0, 0.36, 0.02);
  // 双钳：身体前侧两个小盒
  const clawL = box(0.16, 0.12, 0.2, claw);
  clawL.position.set(-0.32, 0.22, 0.2);
  const clawR = box(0.16, 0.12, 0.2, claw);
  clawR.position.set(0.32, 0.22, 0.2);
  // 眼柄：两根细柱 + 眼点
  const eyeStalkL = box(0.05, 0.14, 0.05, claw);
  eyeStalkL.position.set(-0.1, 0.44, 0.16);
  const eyeStalkR = box(0.05, 0.14, 0.05, claw);
  eyeStalkR.position.set(0.1, 0.44, 0.16);
  const eyeL = box(0.06, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.1, 0.52, 0.17);
  const eyeR = box(0.06, 0.06, 0.02, eyeM);
  eyeR.position.set(0.1, 0.52, 0.17);
  // 六条短腿
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.24, 0.1],
    [0.24, 0.1],
    [-0.26, -0.04],
    [0.26, -0.04],
    [-0.22, -0.16],
    [0.22, -0.16],
  ] as const) {
    const leg = limb(0.05, 0.18, 0.05, shell);
    leg.position.set(x, 0.14, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, top, clawL, clawR, eyeStalkL, eyeStalkR, eyeL, eyeR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const open = moving ? Math.sin(phase * 6) * 0.25 : Math.sin(phase * 1.2) * 0.06;
      clawL.rotation.y = open;
      clawR.rotation.y = -open;
      legs.forEach((leg, i) => {
        leg.rotation.x = moving ? Math.sin(phase * 5 + i) * 0.35 : 0;
      });
      if (pose) {
        applyPostureLayer(pose, { body, legs, arms: [clawL, clawR], extras: [eyeStalkL, eyeStalkR] });
      }
    },
  };
}

/** 鹦鹉（热带风光）：羽色小身体 + 收拢双翼 + 潒，飞行时翅膀扑动（镜像蜜蜂框架） */
export function buildParrot(): MobModel {
  const group = new THREE.Group();
  const feather = lambert(0x2fa84e);
  const featherLight = lambert(0x5cc97a);
  const red = lambert(0xd43a3a);
  const beakM = lambert(0xe8b83a);
  const eyeM = lambert(0x141414);
  const wingMat = sharedBasic(
    'parrot:wing',
    () =>
      new THREE.MeshBasicMaterial({
        color: 0xd43a3a,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
  );
  // 身体：略瘦长的盒装，头在前上
  const body = box(0.3, 0.3, 0.44, feather);
  body.position.y = 0.5;
  const belly = box(0.22, 0.2, 0.34, featherLight);
  belly.position.set(0, 0.4, 0.02);
  const head = box(0.26, 0.26, 0.24, red);
  head.position.set(0, 0.68, 0.24);
  const beak = box(0.1, 0.08, 0.12, beakM);
  beak.position.set(0, 0.66, 0.4);
  const eyeL = box(0.06, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.1, 0.72, 0.37);
  const eyeR = box(0.06, 0.06, 0.02, eyeM);
  eyeR.position.set(0.1, 0.72, 0.37);
  // 尾羽：身后一片红色薄板
  const tail = box(0.14, 0.03, 0.3, red);
  tail.position.set(0, 0.46, -0.32);
  tail.rotation.x = 0.3;
  // 双翼：红色薄板，飞行时扑动
  const wingL = box(0.4, 0.02, 0.26, wingMat);
  wingL.position.set(-0.28, 0.56, 0);
  const wingR = box(0.4, 0.02, 0.26, wingMat);
  wingR.position.set(0.28, 0.56, 0);
  group.add(body, belly, head, beak, eyeL, eyeR, tail, wingL, wingR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const flap = Math.sin(phase * 7) * 0.7;
      wingL.rotation.z = 0.35 + flap;
      wingR.rotation.z = -0.35 - flap;
      tail.rotation.x = 0.3 + (moving ? Math.sin(phase * 3.5) * 0.08 : 0);
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR], extras: [tail] });
    },
  };
}

/** 秃鹫（荒芜的大陆）：深褐食腐猛禽，宽翼缓拍 + 秃头红颈，盘旋剪影一眼可辨 */
export function buildVulture(): MobModel {
  const group = new THREE.Group();
  const bodyM = lambert(0x4a3a30);
  const darkM = lambert(0x322620);
  const headM = lambert(0xc8a888);
  const neckM = lambert(0xb05848);
  const beakM = lambert(0x8a7a5a);
  const eyeM = lambert(0x141414);
  const wingMat = new THREE.MeshBasicMaterial({
    color: 0x3a2c24,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  // 身体：敦实的深褐盒，背部隆起
  const body = box(0.44, 0.4, 0.62, bodyM);
  body.position.y = 0.55;
  const back = box(0.36, 0.14, 0.4, darkM);
  back.position.set(0, 0.78, -0.05);
  // 秃头 + 红颈：食腐者的标志性配色
  const neck = box(0.2, 0.18, 0.14, neckM);
  neck.position.set(0, 0.72, 0.32);
  const head = box(0.26, 0.22, 0.24, headM);
  head.position.set(0, 0.85, 0.38);
  const beak = box(0.1, 0.09, 0.18, beakM);
  beak.position.set(0, 0.83, 0.54);
  beak.rotation.x = 0.35;
  const eyeL = box(0.05, 0.05, 0.02, eyeM);
  eyeL.position.set(-0.09, 0.9, 0.5);
  const eyeR = box(0.05, 0.05, 0.02, eyeM);
  eyeR.position.set(0.09, 0.9, 0.5);
  // 尾羽：身后展开的扇形深色薄板
  const tail = box(0.34, 0.03, 0.26, darkM);
  tail.position.set(0, 0.5, -0.44);
  tail.rotation.x = 0.22;
  // 宽双翼：展幅明显大于鹦鹉，缓拍
  const wingL = box(0.62, 0.03, 0.34, wingMat);
  wingL.position.set(-0.44, 0.62, 0);
  const wingR = box(0.62, 0.03, 0.34, wingMat);
  wingR.position.set(0.44, 0.62, 0);
  group.add(body, back, neck, head, beak, eyeL, eyeR, tail, wingL, wingR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      // 盘旋感：缓慢大振幅 + 轻微整体侧倾
      const flap = Math.sin(phase * 3.2) * 0.45;
      wingL.rotation.z = 0.28 + flap;
      wingR.rotation.z = -0.28 - flap;
      group.rotation.z = Math.sin(phase * 0.9) * 0.08;
      tail.rotation.x = 0.22 + (moving ? Math.sin(phase * 1.6) * 0.06 : 0);
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR], extras: [tail] });
    },
  };
}

/**
 * 海鸥：白色身体 + 灰翼 + 橙喙的海岸鸟。
 * 站立时轻收双翼、偶尔抖羽；受惊飞离（animate 收到 moving=true）时快速扑翼盘旋。
 */
export function buildSeagull(): MobModel {
  const group = new THREE.Group();
  const white = lambert(0xf4f4ee);
  const gray = lambert(0x8d98a4);
  const beakM = lambert(0xe8862a);
  const eyeM = lambert(0x141414);
  const wingMat = sharedBasic(
    'seagull:wing',
    () =>
      new THREE.MeshBasicMaterial({
        color: 0x9aa6b2,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
  );
  // 身体与头：紧凑的白色盒装，头略前伸
  const body = box(0.34, 0.28, 0.52, white);
  body.position.y = 0.42;
  const head = box(0.24, 0.24, 0.22, white);
  head.position.set(0, 0.62, 0.3);
  const beak = box(0.09, 0.07, 0.17, beakM);
  beak.position.set(0, 0.6, 0.48);
  beak.rotation.x = 0.12;
  const eyeL = box(0.05, 0.05, 0.02, eyeM);
  eyeL.position.set(-0.09, 0.66, 0.41);
  const eyeR = box(0.05, 0.05, 0.02, eyeM);
  eyeR.position.set(0.09, 0.66, 0.41);
  // 尾羽
  const tail = box(0.2, 0.03, 0.2, gray);
  tail.position.set(0, 0.44, -0.34);
  tail.rotation.x = 0.2;
  // 双翼：落地时半收，起飞时展开扑动
  const wingL = box(0.42, 0.025, 0.22, wingMat);
  wingL.position.set(-0.3, 0.54, 0);
  const wingR = box(0.42, 0.025, 0.22, wingMat);
  wingR.position.set(0.3, 0.54, 0);
  // 细长的橙色脚
  const legL = box(0.035, 0.16, 0.035, beakM);
  legL.position.set(-0.09, 0.12, 0.02);
  const legR = box(0.035, 0.16, 0.035, beakM);
  legR.position.set(0.09, 0.12, 0.02);
  group.add(body, head, beak, eyeL, eyeR, tail, wingL, wingR, legL, legR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      // 飞行时大幅扑翼；地面漫步时小幅抖翼与摆尾
      const flap = moving ? Math.sin(phase * 8) * 0.65 : Math.sin(phase * 2.2) * 0.08;
      wingL.rotation.z = 0.18 + flap;
      wingR.rotation.z = -0.18 - flap;
      tail.rotation.x = 0.2 + (moving ? Math.sin(phase * 3) * 0.12 : 0);
      if (pose) applyPostureLayer(pose, { body, head, wings: [wingL, wingR], extras: [tail] });
    },
  };
}

/** 蝎子（荒芜的大陆）：扁平暗甲身 + 双钳 + 上翘带毒囊的尾节，夜行敌对 */
export function buildScorpion(): MobModel {
  const group = new THREE.Group();
  const shellM = lambert(0x5a2e20);
  const shellLight = lambert(0x7a4030);
  const clawM = lambert(0x6a3828);
  const eyeM = lambert(0xe8d060);
  // 扁宽甲身：三段前体 + 头甲
  const body = box(0.5, 0.14, 0.4, shellM);
  body.position.y = 0.16;
  const backSeg = box(0.4, 0.12, 0.26, shellLight);
  backSeg.position.set(0, 0.16, -0.3);
  const head = box(0.34, 0.1, 0.2, shellM);
  head.position.set(0, 0.16, 0.26);
  // 双钳：前侧两把小钳
  const clawL = box(0.14, 0.1, 0.18, clawM);
  clawL.position.set(-0.26, 0.14, 0.4);
  const clawR = box(0.14, 0.1, 0.18, clawM);
  clawR.position.set(0.26, 0.14, 0.4);
  // 眼点：暗夜里的黄绿微光
  const eyeL = box(0.05, 0.05, 0.02, eyeM);
  eyeL.position.set(-0.08, 0.22, 0.36);
  const eyeR = box(0.05, 0.05, 0.02, eyeM);
  eyeR.position.set(0.08, 0.22, 0.36);
  // 尾：五节上翘的尾干（用阶梯小盒近似），末端毒囊 + 螫针
  const tailSegs: THREE.Mesh[] = [];
  for (let k = 0; k < 5; k++) {
    const seg = box(0.12, 0.1, 0.14, k === 4 ? clawM : shellM);
    seg.position.set(0, 0.2 + k * 0.14, -0.42 - k * 0.08);
    tailSegs.push(seg);
    group.add(seg);
  }
  const venom = box(0.16, 0.14, 0.16, shellLight);
  venom.position.set(0, 0.95, -0.74);
  const sting = box(0.04, 0.16, 0.04, eyeM);
  sting.position.set(0, 1.08, -0.74);
  sting.rotation.x = -0.4;
  // 八条短腿（四对）
  const legs: THREE.Group[] = [];
  for (const [x, z] of [
    [-0.3, 0.18],
    [0.3, 0.18],
    [-0.32, 0.02],
    [0.32, 0.02],
    [-0.3, -0.14],
    [0.3, -0.14],
    [-0.26, -0.3],
    [0.26, -0.3],
  ] as const) {
    const leg = limb(0.04, 0.16, 0.04, shellM);
    leg.position.set(x, 0.1, z);
    legs.push(leg);
    group.add(leg);
  }
  group.add(body, backSeg, head, clawL, clawR, eyeL, eyeR, venom, sting);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      // 尾干整体起伏：戒备时高高弓起
      const arch = Math.sin(phase * 2.4) * 0.12;
      for (let k = 0; k < tailSegs.length; k++) {
        tailSegs[k].rotation.x = -0.2 - k * 0.12 + (moving ? arch : arch * 0.4);
      }
      venom.position.y = 0.95 + (moving ? arch * 2 : arch * 0.8);
      sting.position.y = 1.08 + (moving ? arch * 2 : arch * 0.8);
      const open = moving ? Math.sin(phase * 8) * 0.3 : Math.sin(phase * 1.5) * 0.05;
      clawL.rotation.y = open;
      clawR.rotation.y = -open;
      legs.forEach((leg, i) => {
        leg.rotation.x = moving ? Math.sin(phase * 7 + i * 0.9) * 0.4 : 0;
      });
      if (pose) {
        applyPostureLayer(pose, { body, head, legs, arms: [clawL, clawR], extras: tailSegs });
      }
    },
  };
}

/** 篮球：橙色低多边形球体 + 程序化像素分格线，零外部资源 */
export function buildBasketball(): MobModel {
  const group = new THREE.Group();
  const tex = faceTexture('basketball', (ctx) => {
    ctx.fillStyle = '#d2691e';
    ctx.fillRect(0, 0, 8, 8);
    // 明暗斑块保留像素颗粒感
    ctx.fillStyle = '#b95a1a';
    ctx.fillRect(0, 0, 3, 2);
    ctx.fillRect(5, 5, 3, 2);
    ctx.fillStyle = '#e48335';
    ctx.fillRect(1, 3, 2, 2);
    ctx.fillRect(5, 1, 2, 1);
    // 深色分格线：一条经线 + 一条纬线
    ctx.fillStyle = '#2b1408';
    ctx.fillRect(3, 0, 1, 8);
    ctx.fillRect(0, 3, 8, 1);
    // 四角弧缝（阶梯像素），让球面辨识为篮球而非橙色球
    ctx.fillRect(1, 1, 1, 1);
    ctx.fillRect(2, 2, 1, 1);
    ctx.fillRect(5, 5, 1, 1);
    ctx.fillRect(6, 6, 1, 1);
    ctx.fillRect(6, 1, 1, 1);
    ctx.fillRect(5, 2, 1, 1);
    ctx.fillRect(1, 6, 1, 1);
    ctx.fillRect(2, 5, 1, 1);
  });
  const mat = sharedMappedLambert('basketball', tex);
  // 球体位于 group 原点；group 渲染时整体上移一个半径（见 Entity.updateBounce）
  const ball = new THREE.Mesh(sharedSphereGeometry(BALL.RADIUS, 12, 8), mat);
  group.add(ball);
  return {
    group,
    animate(_phase, _moving, spin) {
      // 主滚动由 updateBounce 旋转 group；这里用自旋让分格线有轻微摆动
      if (spin && (spin.x || spin.y || spin.z)) {
        ball.rotation.z = Math.sin(spin.x * 0.1) * 0.04;
      }
    },
  };
}

/** 鱼类模型共享构件：纺锤形身体 + 摆尾 + 背鳍 / 胸鳍（深邃之海） */
export function buildFish(body: number, belly: number, fin: number, opts: { puffer?: boolean } = {}): MobModel {
  const group = new THREE.Group();
  const skin = lambert(body);
  const skinLight = lambert(belly);
  const finMat = lambert(fin);
  const eyeWhite = lambert(0xf4f0ea);
  const eyeM = lambert(0x141414);

  if (opts.puffer) {
    // 河豚：圆球身体 + 放射短刺，膨胀由 Entity.update 缩放 group 实现
    const torso = box(0.42, 0.4, 0.42, skin);
    torso.position.y = 0.2;
    const bellyMesh = box(0.34, 0.16, 0.34, skinLight);
    bellyMesh.position.y = 0.06;
    const tail = box(0.06, 0.16, 0.12, finMat);
    tail.position.set(0.24, 0.22, 0);
    const spikes: THREE.Mesh[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const s = box(0.06, 0.1, 0.06, finMat);
      s.position.set(Math.cos(a) * 0.24, 0.2 + Math.sin(a) * 0.22, 0);
      s.rotation.z = a;
      if (i % 2 === 0) {
        s.position.set(0, 0.2 + Math.sin(a) * 0.24, Math.cos(a) * 0.24);
        s.rotation.z = 0;
        s.rotation.x = a;
      }
      spikes.push(s);
      group.add(s);
    }
    const eyeL = box(0.08, 0.08, 0.03, eyeWhite);
    eyeL.position.set(-0.1, 0.28, 0.22);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.1;
    const pupilL = box(0.04, 0.04, 0.02, eyeM);
    pupilL.position.set(-0.1, 0.28, 0.24);
    const pupilR = pupilL.clone();
    pupilR.position.x = 0.1;
    group.add(torso, bellyMesh, tail, eyeL, eyeR, pupilL, pupilR);
    return {
      group,
      animate(phase, moving, _spin, pose) {
        tail.rotation.y = Math.sin(phase * (moving ? 2.2 : 0.9)) * 0.35;
        if (pose) applyPostureLayer(pose, { body: torso, extras: [tail] });
      },
    };
  }

  // 纺锤鱼身：头 + 躯干 + 腹部，尾鳍绕 Y 轴摆动
  const headM = box(0.16, 0.18, 0.16, skin);
  headM.position.set(-0.24, 0.2, 0);
  const torso = box(0.34, 0.2, 0.14, skin);
  torso.position.set(0.02, 0.2, 0);
  const bellyMesh = box(0.3, 0.1, 0.12, skinLight);
  bellyMesh.position.set(0.02, 0.12, 0);
  const dorsal = box(0.18, 0.1, 0.04, finMat);
  dorsal.position.set(0.02, 0.34, 0);
  const tail = box(0.06, 0.18, 0.02, finMat);
  tail.position.set(0.24, 0.2, 0);
  const finL = box(0.1, 0.03, 0.08, finMat);
  finL.position.set(-0.08, 0.12, 0.1);
  const finR = finL.clone();
  finR.position.z = -0.1;
  const eyeL = box(0.05, 0.05, 0.03, eyeWhite);
  eyeL.position.set(-0.3, 0.24, 0.06);
  const eyeR = eyeL.clone();
  eyeR.position.z = -0.06;
  const pupilL = box(0.03, 0.03, 0.02, eyeM);
  pupilL.position.set(-0.32, 0.24, 0.07);
  const pupilR = pupilL.clone();
  pupilR.position.z = -0.07;
  group.add(headM, torso, bellyMesh, dorsal, tail, finL, finR, eyeL, eyeR, pupilL, pupilR);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      tail.rotation.y = Math.sin(phase * (moving ? 2.4 : 1.0)) * 0.45;
      finL.rotation.x = Math.sin(phase * 1.4) * 0.25;
      finR.rotation.x = -Math.sin(phase * 1.4) * 0.25;
      if (pose) applyPostureLayer(pose, { body: torso, head: headM, extras: [tail, finL, finR] });
    },
  };
}

/**
 * 村民（1.6.3 村民与村庄）：长袍 + 长鼻 + 合拢双臂 + 胸前绿宝石扣。
 * 1.6.8-alpha.2 起按职业换袍色 / 胸扣色与配件（草帽 / 围裙 / 斗笠 / 头巾 / 眼镜与书 / 背囊）；
 * 未指定职业时保持 1.6.3 的默认外观。材质一律按颜色走 modelResources 的共享缓存，
 * 不按实例克隆，因此 6 个职业的材质总量有上界（见 test/entity-model-share.test.ts）。
 */
export function buildVillager(profession?: string): MobModel {
  const group = new THREE.Group();
  const def = professionDef(profession);
  const skin = lambert(0xbd8b68);
  const robe = lambert(def?.robe ?? 0x6b4a2f);
  const robeDark = lambert(def?.robeDark ?? 0x4f3521);
  const brow = lambert(0x3a2a1c);
  const eyeM = lambert(0x1f6f4a);
  const gem = lambert(def?.gem ?? 0x2fd67a);

  const body = box(0.5, 0.75, 0.3, robe);
  body.position.y = 1.125;
  // 袍摆：略宽的下摆盖住大腿
  const skirt = box(0.54, 0.4, 0.34, robeDark);
  skirt.position.y = 0.62;

  const head = box(0.5, 0.56, 0.5, skin);
  head.position.y = 1.78;
  const nose = box(0.12, 0.22, 0.14, skin);
  nose.position.set(0, 1.68, 0.31);
  const browMesh = box(0.4, 0.05, 0.02, brow);
  browMesh.position.set(0, 1.9, 0.26);
  const eyeL = box(0.1, 0.06, 0.02, eyeM);
  eyeL.position.set(-0.12, 1.84, 0.26);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.12;
  const brooch = box(0.08, 0.08, 0.02, gem);
  brooch.position.set(0, 1.32, 0.16);

  // 双臂向前合拢（村民标志性姿态），只随步伐轻微摆动
  const arms: THREE.Group[] = [];
  for (const x of [-0.3, 0.3]) {
    const arm = limb(0.2, 0.6, 0.2, [robe, robe, robe, skin, robe, robe]);
    arm.position.set(x, 1.42, 0.02);
    arm.rotation.x = -0.95;
    arm.rotation.z = x < 0 ? -0.35 : 0.35;
    arms.push(arm);
    group.add(arm);
  }

  const legs: THREE.Group[] = [];
  for (const x of [-0.125, 0.125]) {
    const leg = limb(0.22, 0.75, 0.22, [robeDark, robeDark, robeDark, lambert(0x2a2a2a), robeDark, robeDark]);
    leg.position.set(x, 0.75, 0);
    legs.push(leg);
    group.add(leg);
  }

  group.add(body, skirt, head, nose, browMesh, eyeL, eyeR, brooch);

  // 职业配件（1.6.8-alpha.2）：只加盒装部件，材质按颜色走共享缓存
  const add = (m: THREE.Mesh) => group.add(m);
  switch (def?.id) {
    case 'farmer': {
      const straw = lambert(0xd9b860);
      const brim = box(0.64, 0.06, 0.64, straw);
      brim.position.y = 2.09;
      const crown = box(0.36, 0.12, 0.36, straw);
      crown.position.y = 2.17;
      add(brim);
      add(crown);
      break;
    }
    case 'smith': {
      const apron = box(0.42, 0.52, 0.04, lambert(0x3a2a1c));
      apron.position.set(0, 1.0, 0.17);
      add(apron);
      break;
    }
    case 'fisher': {
      const hat = box(0.66, 0.1, 0.66, lambert(0xc9a85a));
      hat.position.y = 2.11;
      add(hat);
      break;
    }
    case 'butcher': {
      const cloth = lambert(0xf2e6dc);
      const apron = box(0.44, 0.5, 0.04, cloth);
      apron.position.set(0, 1.0, 0.17);
      const band = box(0.52, 0.08, 0.52, cloth);
      band.position.y = 1.96;
      add(apron);
      add(band);
      break;
    }
    case 'librarian': {
      const frame = lambert(0xe8d9a0);
      const lensL = box(0.14, 0.1, 0.02, frame);
      lensL.position.set(-0.12, 1.84, 0.265);
      const lensR = box(0.14, 0.1, 0.02, frame);
      lensR.position.set(0.12, 1.84, 0.265);
      const book = box(0.22, 0.28, 0.06, lambert(0x7a4f8c));
      book.position.set(0, 1.18, 0.3);
      add(lensL);
      add(lensR);
      add(book);
      break;
    }
    case 'cartographer': {
      const pack = box(0.36, 0.42, 0.16, lambert(0x624a2a));
      pack.position.set(0, 1.15, -0.24);
      const roll = box(0.44, 0.08, 0.08, lambert(0xe8dcc0));
      roll.position.set(0, 1.42, -0.24);
      add(pack);
      add(roll);
      break;
    }
    default:
      break;
  }

  let working = false;
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.55 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      if (working && !moving) {
        // 在岗：双臂交替上下挥动（打铁 / 翻土 / 整理的通用动作）
        const w = Math.sin(phase * 2.2);
        arms[0].rotation.x = -0.95 - 0.35 * Math.max(0, w);
        arms[1].rotation.x = -0.95 - 0.35 * Math.max(0, -w);
      } else {
        arms[0].rotation.x = -0.95 + s * 0.15;
        arms[1].rotation.x = -0.95 - s * 0.15;
      }
      // 手臂不交给姿态层：村民的在岗动作已由既有 setWorking 分支负责，叠加会互相覆盖
      if (pose) applyPostureLayer(pose, { body, head, legs });
    },
    setWorking(on) {
      working = on;
    },
  };
}

export function buildCod(): MobModel {
  return buildFish(0x8a9a6a, 0xc9cba0, 0x5f7a4a);
}

export function buildSalmon(): MobModel {
  return buildFish(0xa04a3e, 0xd8b09a, 0x7c352c);
}

/** 热带鱼：每次实例化从礁石色板随机取色（与 yaw 初始化同级视觉随机） */
const TROPICAL_PALETTE: [number, number, number][] = [
  [0xe88835, 0xf2c14e, 0xc25a1e],
  [0x3aa8d8, 0x8fd8f0, 0x2578a0],
  [0xd85aa8, 0xf2a6ce, 0xa04084],
  [0x8ac24a, 0xd2ec8f, 0x5f9430],
  [0xf2d23a, 0x8a6ad8, 0xd8b83a],
];

export function buildTropicalFish(): MobModel {
  const [body, belly, fin] = TROPICAL_PALETTE[(Math.random() * TROPICAL_PALETTE.length) | 0];
  return buildFish(body, belly, fin);
}

export function buildPufferfish(): MobModel {
  return buildFish(0xd8b04a, 0xe8d8a0, 0x8a6a2a, { puffer: true });
}

/**
 * 流浪商人（1.6.3-alpha.1）：与村民同款盒装比例，靠深紫袍 + 兜帽 + 眼罩 + 金腰带
 * 拉开剪影差异；手臂自然下垂、随步伐轻摆（不像村民那样合拢）。
 */
export function buildTrader(): MobModel {
  const group = new THREE.Group();
  const robe = lambert(0x3b2f63);
  const robeDark = lambert(0x2a2145);
  const trim = lambert(0xc9a227);
  const skin = lambert(0xa97a56);
  const cloth = lambert(0x1a1a1a);

  const body = box(0.5, 0.75, 0.3, robe);
  body.position.y = 1.125;
  const skirt = box(0.54, 0.4, 0.34, robeDark);
  skirt.position.y = 0.62;
  // 金色腰带：商人身份的视觉记号
  const belt = box(0.52, 0.1, 0.32, trim);
  belt.position.y = 0.95;

  const head = box(0.5, 0.56, 0.5, skin);
  head.position.y = 1.78;
  const nose = box(0.12, 0.22, 0.14, skin);
  nose.position.set(0, 1.68, 0.31);
  // 兜帽：顶部一块 + 一圈帽檐
  const hoodTop = box(0.56, 0.16, 0.56, robeDark);
  hoodTop.position.y = 2.06;
  const hoodBrim = box(0.6, 0.1, 0.6, robe);
  hoodBrim.position.y = 1.99;
  // 眼罩：横条黑布，遮掉眼睛（蒙面的行商气质）
  const blindfold = box(0.42, 0.1, 0.02, cloth);
  blindfold.position.set(0, 1.85, 0.26);
  // 斜挎肩带：从右肩到左腰
  const strap = box(0.1, 0.72, 0.02, trim);
  strap.position.set(0, 1.15, 0.17);
  strap.rotation.z = -0.5;

  // 手臂自然下垂，随步伐轻微摆动
  const arms: THREE.Group[] = [];
  for (const x of [-0.3, 0.3]) {
    const arm = limb(0.2, 0.6, 0.2, [robe, robe, robe, skin, robe, robe]);
    arm.position.set(x, 1.42, 0.02);
    arm.rotation.z = x < 0 ? 0.08 : -0.08;
    arms.push(arm);
    group.add(arm);
  }

  const legs: THREE.Group[] = [];
  for (const x of [-0.125, 0.125]) {
    const leg = limb(0.22, 0.75, 0.22, [robeDark, robeDark, robeDark, lambert(0x1f1f1f), robeDark, robeDark]);
    leg.position.set(x, 0.75, 0);
    legs.push(leg);
    group.add(leg);
  }

  group.add(body, skirt, belt, head, nose, hoodTop, hoodBrim, blindfold, strap);
  return {
    group,
    animate(phase, moving, _spin, pose) {
      const s = moving ? Math.sin(phase) * 0.5 : 0;
      legs[0].rotation.x = s;
      legs[1].rotation.x = -s;
      arms[0].rotation.x = s * 0.2;
      arms[1].rotation.x = -s * 0.2;
      if (pose) applyPostureLayer(pose, { body, head, legs, arms, armRestX: [0, 0] });
    },
  };
}
