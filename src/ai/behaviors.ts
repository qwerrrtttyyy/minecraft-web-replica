import { MOB_AI, MOB_RANGED } from '../core/tuning';

export const pigBehavior = {
  root: {
    type: 'action',
    name: 'wander',
    nodeType: 'Wander',
    speed: 1.15,
    idleMin: 1.5,
    idleMax: 3.5,
    walkMin: 2,
    walkMax: 4,
  },
} as const;

export const sheepBehavior = {
  root: {
    type: 'action',
    name: 'wander',
    nodeType: 'Wander',
    speed: 1.0,
    idleMin: 1.5,
    idleMax: 3.5,
    walkMin: 2,
    walkMax: 4,
  },
} as const;

/** 蜜蜂：单一访花动作。没有花时 BeeForage 自己会退化为低空漫游。 */
export const beeBehavior = {
  root: {
    type: 'action',
    name: 'forage',
    nodeType: 'BeeForage',
    radius: 9,
    speed: 2.1,
    pollinateTime: 1.6,
    pollinateAmount: 10,
  },
} as const;

/** 沙滩蟹（热带风光）：慢速漫步，横行节奏靠更长的停顿体现 */
export const crabBehavior = {
  root: {
    type: 'action',
    name: 'wander',
    nodeType: 'Wander',
    speed: 0.9,
    idleMin: 2.5,
    idleMax: 5,
    walkMin: 1.5,
    walkMax: 3,
  },
} as const;

/** 鹦鹉（热带风光）：飞行漫游，物理由 flying 分流悬停趋近 */
export const parrotBehavior = {
  root: {
    type: 'action',
    name: 'fly',
    nodeType: 'Wander',
    speed: 1.8,
    idleMin: 1.5,
    idleMax: 3.5,
    walkMin: 2,
    walkMax: 4,
  },
} as const;

/** 秃鹫（荒芜的大陆）：宽翼缓拍的飞行盘旋，节奏比鹦鹉更慢更稳 */
export const vultureBehavior = {
  root: {
    type: 'action',
    name: 'fly',
    nodeType: 'Wander',
    speed: 1.6,
    idleMin: 2.5,
    idleMax: 4.5,
    walkMin: 3,
    walkMax: 5,
  },
} as const;

/** 蝎子（荒芜的大陆）：夜行敌对——近距离追击蛰刺，远距离贴地潜行 */
export const scorpionBehavior = {
  root: {
    type: 'selector',
    name: 'scorpion_root',
    recheck: true,
    children: [
      {
        type: 'sequence',
        name: 'combat',
        children: [
          {
            type: 'condition',
            name: 'can_see_player',
            nodeType: 'DistanceLt',
            target: 'player',
            dist: 18,
            horizontal: true,
          },
          {
            type: 'parallel',
            name: 'chase_attack',
            children: [
              {
                type: 'action',
                name: 'chase',
                nodeType: 'ChasePlayer',
                speed: 1.35,
                stopDist: 0,
                speedFar: 1.35,
                speedClose: 1.1,
                closeDist: 2,
              },
              {
                type: 'action',
                name: 'attack',
                nodeType: 'AttackPlayer',
                damage: 2,
                cooldown: 1.2,
                attackRange: 1.6,
              },
            ],
          },
        ],
      },
      {
        type: 'action',
        name: 'wander',
        nodeType: 'Wander',
        speed: 1.35,
        idleMin: 2,
        idleMax: 4.5,
        walkMin: 2,
        walkMax: 4,
      },
    ],
  },
} as const;

/** 雪豹：云峰上的伏击捕食者；近距离追击，远处沿山脊漫游 */
export const snowLeopardBehavior = {
  root: {
    type: 'selector',
    name: 'snow_leopard_root',
    recheck: true,
    children: [
      {
        type: 'sequence',
        name: 'ambush',
        children: [
          {
            type: 'condition',
            name: 'prey_near',
            nodeType: 'DistanceLt',
            target: 'player',
            dist: 20,
            horizontal: true,
          },
          {
            type: 'parallel',
            name: 'pounce',
            children: [
              {
                type: 'action',
                name: 'chase',
                nodeType: 'ChasePlayer',
                speed: 1.85,
                stopDist: 0,
                speedFar: 1.85,
                speedClose: 2.15,
                closeDist: 3,
              },
              { type: 'action', name: 'attack', nodeType: 'AttackPlayer', damage: 4, cooldown: 1.2, attackRange: 1.9 },
            ],
            // 追击仍在 Running 时，攻击够不到只是暂时失败；两个都失败才退出伏击。
            failureCount: 2,
          },
        ],
      },
      {
        type: 'action',
        name: 'stalk',
        nodeType: 'Wander',
        speed: 1.25,
        idleMin: 2.5,
        idleMax: 5,
        walkMin: 2.5,
        walkMax: 5,
      },
    ],
  },
} as const;

/** 金雕：宽翼盘旋；玩家靠近时俯冲，垂直判定由实体攻击逻辑限制 */
export const goldenEagleBehavior = {
  root: {
    type: 'selector',
    name: 'golden_eagle_root',
    recheck: true,
    children: [
      {
        type: 'sequence',
        name: 'dive',
        children: [
          {
            type: 'condition',
            name: 'target_near',
            nodeType: 'DistanceLt',
            target: 'player',
            dist: 14,
            horizontal: true,
          },
          {
            type: 'parallel',
            name: 'dive_attack',
            children: [
              {
                type: 'action',
                name: 'chase',
                nodeType: 'ChasePlayer',
                speed: 2.2,
                stopDist: 0,
                speedFar: 1.9,
                speedClose: 2.4,
                closeDist: 2,
              },
              { type: 'action', name: 'attack', nodeType: 'AttackPlayer', damage: 2, cooldown: 1.4, attackRange: 1.7 },
            ],
            failureCount: 2,
          },
        ],
      },
      {
        type: 'action',
        name: 'soar',
        nodeType: 'Wander',
        speed: 1.5,
        idleMin: 2,
        idleMax: 4,
        walkMin: 3,
        walkMax: 6,
      },
    ],
  },
} as const;

/**
 * 僵尸：看见玩家后追击，丢失视线后仍朝最后看见的位置走完记忆时间，再回落漫游。
 *
 * 通用结构：`hunt` 并行分支每帧用 TrackPlayer 刷新目标记忆，`engage` 只在记得目标时才
 * 追击 / 攻击；根 selector 必须 recheck —— 否则一旦掉进漫游分支就再也不会重新评估追击条件。
 */
export const zombieBehavior = {
  root: {
    type: 'selector',
    name: 'zombie_root',
    recheck: true,
    children: [
      {
        type: 'parallel',
        name: 'hunt',
        children: [
          { type: 'action', name: 'track', nodeType: 'TrackPlayer', maxDist: 26, memory: MOB_AI.memory },
          {
            type: 'sequence',
            name: 'engage',
            children: [
              { type: 'condition', name: 'has_target', nodeType: 'HasTarget' },
              {
                type: 'parallel',
                name: 'chase_attack',
                failureCount: 2,
                children: [
                  {
                    type: 'action',
                    name: 'chase',
                    nodeType: 'ChasePlayer',
                    target: 'blackboard',
                    speed: 1.5225,
                    stopDist: 0,
                    speedFar: 1.5225,
                    speedClose: 1.155,
                    closeDist: 2.2,
                  },
                  {
                    type: 'action',
                    name: 'attack',
                    nodeType: 'AttackPlayer',
                    damage: 3,
                    cooldown: 1.05,
                    attackRange: 1.7,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: 'action',
        name: 'wander',
        nodeType: 'Wander',
        speed: 1.05,
        idleMin: 1.5,
        idleMax: 3.5,
        walkMin: 2,
        walkMax: 4,
      },
    ],
  },
} as const;

/** 骷髅：远程放箭，保持距离不再贴身；没有视线时朝最后看见的位置移动 */
export const skeletonBehavior = {
  root: {
    type: 'selector',
    name: 'skeleton_root',
    recheck: true,
    children: [
      {
        type: 'parallel',
        name: 'hunt',
        children: [
          { type: 'action', name: 'track', nodeType: 'TrackPlayer', maxDist: 26, memory: MOB_AI.memory },
          {
            type: 'sequence',
            name: 'engage',
            children: [
              { type: 'condition', name: 'has_target', nodeType: 'HasTarget' },
              {
                type: 'parallel',
                name: 'kite_shoot',
                failureCount: 2,
                children: [
                  {
                    type: 'action',
                    name: 'chase',
                    nodeType: 'ChasePlayer',
                    target: 'blackboard',
                    speed: 1.45,
                    stopDist: MOB_RANGED.keepDist,
                    speedFar: 1.45,
                    speedClose: 1.1,
                    closeDist: 2.2,
                  },
                  {
                    type: 'action',
                    name: 'shoot',
                    nodeType: 'ShootArrow',
                    range: MOB_RANGED.range,
                    cooldown: MOB_RANGED.cooldown,
                    speed: MOB_RANGED.speed,
                    damage: MOB_RANGED.damage,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: 'action',
        name: 'wander',
        nodeType: 'Wander',
        speed: 1.0,
        idleMin: 1.5,
        idleMax: 3.5,
        walkMin: 2,
        walkMax: 4,
      },
    ],
  },
} as const;

/** 苦力怕：发现玩家后贴近自爆（伤害由实体自爆结算，行为树只负责逼近） */
export const creeperBehavior = {
  root: {
    type: 'selector',
    name: 'creeper_root',
    recheck: true,
    children: [
      {
        type: 'parallel',
        name: 'hunt',
        children: [
          { type: 'action', name: 'track', nodeType: 'TrackPlayer', maxDist: 24, memory: MOB_AI.memory },
          {
            type: 'sequence',
            name: 'engage',
            children: [
              { type: 'condition', name: 'has_target', nodeType: 'HasTarget' },
              {
                type: 'parallel',
                name: 'chase_attack',
                failureCount: 2,
                children: [
                  {
                    type: 'action',
                    name: 'chase',
                    nodeType: 'ChasePlayer',
                    target: 'blackboard',
                    speed: 1.45,
                    stopDist: 0,
                    speedFar: 1.45,
                    speedClose: 1.15,
                    closeDist: 2.2,
                  },
                  {
                    type: 'action',
                    name: 'attack',
                    nodeType: 'AttackPlayer',
                    damage: 0,
                    cooldown: 1.05,
                    attackRange: 1.9,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: 'action',
        name: 'wander',
        nodeType: 'Wander',
        speed: 1.0,
        idleMin: 1.5,
        idleMax: 3.5,
        walkMin: 2,
        walkMax: 4,
      },
    ],
  },
} as const;

/** 蜘蛛：感知距离更远、移动更快，贴身撕咬 */
export const spiderBehavior = {
  root: {
    type: 'selector',
    name: 'spider_root',
    recheck: true,
    children: [
      {
        type: 'parallel',
        name: 'hunt',
        children: [
          { type: 'action', name: 'track', nodeType: 'TrackPlayer', maxDist: 30, memory: MOB_AI.memory },
          {
            type: 'sequence',
            name: 'engage',
            children: [
              { type: 'condition', name: 'has_target', nodeType: 'HasTarget' },
              {
                type: 'parallel',
                name: 'chase_attack',
                failureCount: 2,
                children: [
                  {
                    type: 'action',
                    name: 'chase',
                    nodeType: 'ChasePlayer',
                    target: 'blackboard',
                    speed: 1.8,
                    stopDist: 0,
                    speedFar: 1.8,
                    speedClose: 1.4,
                    closeDist: 2.2,
                  },
                  {
                    type: 'action',
                    name: 'attack',
                    nodeType: 'AttackPlayer',
                    damage: 3,
                    cooldown: 1.05,
                    attackRange: 1.8,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: 'action',
        name: 'wander',
        nodeType: 'Wander',
        speed: 1.05,
        idleMin: 1.5,
        idleMax: 3.5,
        walkMin: 2,
        walkMax: 4,
      },
    ],
  },
} as const;

/** 鱿鱼：水中缓慢游动，无攻击行为 */
export const squidBehavior = {
  root: {
    type: 'action',
    name: 'wander',
    nodeType: 'Wander',
    speed: 0.55,
    idleMin: 2,
    idleMax: 4,
    walkMin: 2,
    walkMax: 4,
  },
} as const;

/**
 * 鱼类巡游行为树（深邃之海）：纯 Wander，速度按种类在 main 装配时给值。
 * 水生实体靠 aquatic 物理悬停游动；接触伤害由河豚自身膨胀逻辑结算，不走行为树。
 */
export const fishBehavior = (speed: number) =>
  ({
    root: {
      type: 'action',
      name: 'swim',
      nodeType: 'Wander',
      speed,
      idleMin: 1.2,
      idleMax: 2.8,
      walkMin: 2,
      walkMax: 5,
    },
  }) as const;

/**
 * 村民（1.6.3 村民与村庄）：白天在村界内走停，夜晚回村中心。
 * 受惊逃跑不在行为树里：Entity.update 读 fleeTimer 直接覆盖移动方向
 * （逃跑必须与受击同帧生效，行为树分帧预算会滞后）。
 */
export const villagerBehavior = {
  root: {
    type: 'selector',
    name: 'villager_root',
    children: [
      {
        type: 'sequence',
        name: 'night_home',
        children: [
          { type: 'condition', name: 'is_night', nodeType: 'IsNight' },
          { type: 'action', name: 'go_home', nodeType: 'GoHome', speed: 1.0, stopDist: 5 },
        ],
      },
      {
        type: 'action',
        name: 'village_wander',
        nodeType: 'VillageWander',
        speed: 1.0,
        idleMin: 2,
        idleMax: 6,
        walkMin: 2,
        walkMax: 5,
      },
    ],
  },
} as const;

/**
 * 流浪商人：只在到访期间于落点附近徘徊，不夜归、不返村。
 * 活动半径由实体层写入黑板 home（TRADER.radius），这里不重复写字面量。
 */
export const traderBehavior = {
  root: {
    type: 'action',
    name: 'trader_wander',
    nodeType: 'VillageWander',
    speed: 1.0,
    idleMin: 3,
    idleMax: 7,
    walkMin: 2,
    walkMax: 4,
  },
} as const;
