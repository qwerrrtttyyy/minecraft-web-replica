/**
 * 生物攻击结算回归：AI 行为树路径与硬编码追击路径都必须走同一个 `strike()`。
 *
 * 背景：1.6.7 集成后 `Entity.strike()` 变成死代码（零调用），两条攻击路径各自内联了
 * 「伤害 + 前扑」，都漏掉 `explodeRadius` 分支 —— 苦力怕贴身只会普通攻击，永远不自爆。
 * 这里把「自爆 / 普攻 / 冷却 / 玩家已死」四种情形钉住，防止再被内联复制回去。
 */
import { describe, it } from 'vitest';

const stubWorld = () => ({
  isSolidAt: () => false,
  getBlock: () => 0,
  surfaceHeight: () => 40,
  getSkyLight: () => 0,
  getBlockLight: () => 0,
  registry: { get: () => ({ name: 'air', liquid: false, solid: false }) },
});

const stubEvents = () => {
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  return {
    log,
    emit: (type: string, payload: unknown) => {
      log.push({ type, payload: payload as Record<string, unknown> });
    },
    on: () => () => {},
  };
};

describe('entity-attack', () => {
  it('两条攻击路径共用 strike：自爆 / 普攻 / 冷却 / 玩家已死', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { Entity, EntityManager } = await import('../src/entity/entity');
    const { NEW_MOBS } = await import('../src/core/tuning');

    const events = stubEvents();
    const world = stubWorld();
    const mobs = new EntityManager(world, new THREE.Scene(), events, 1);
    const creeperType = mobs.getType('creeper');
    const zombieType = mobs.getType('zombie');
    assert.ok(creeperType && zombieType, '苦力怕 / 僵尸类型必须已注册');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`PASS  ${name}${extra ? ' — ' + extra : ''}`);
    };

    /** 贴脸站在玩家旁边，构造一份可观测的 EntityContext */
    const setup = (type) => {
      const e = new Entity(type, 0.5, 40, 0.5, events);
      e.yaw = 0;
      const calls = { hurt: [], explode: [] };
      const ctx = {
        playerPos: { x: 1.0, y: 40, z: 0.5 },
        playerDead: false,
        hurtPlayer: (amount, cause, kind) => {
          calls.hurt.push({ amount, cause, kind });
          return true;
        },
        explode: (x, y, z, radius) => calls.explode.push({ x, y, z, radius }),
      };
      return { e, ctx, calls };
    };

    // 1) 苦力怕：贴脸不立刻爆炸，点燃引信（嘶嘶 + 白烟），走完才自爆
    {
      const { e, ctx, calls } = setup(creeperType);
      e.update(1 / 60, world, ctx);
      ok('苦力怕贴脸先点燃引信而不是立刻爆炸', calls.explode.length === 0 && calls.hurt.length === 0);
      const fuse = events.log.find((ev) => ev.type === 'entity:fuse');
      ok('点燃瞬间发 entity:fuse（ignited=true）', fuse?.payload.ignited === true, JSON.stringify(fuse?.payload));
      // 引信 1.5 秒：推进 1.6 秒后爆炸（测试世界没有地面，实体一直在下落，玩家高度跟着对齐）
      for (let i = 0; i < 100 && calls.explode.length === 0; i++) {
        ctx.playerPos.y = e.pos.y;
        e.update(1 / 60, world, ctx);
      }
      ok('引信走完触发自爆', calls.explode.length === 1, JSON.stringify(calls.explode));
      ok(
        '自爆半径取自生物类型',
        calls.explode[0]?.radius === creeperType.explodeRadius &&
          calls.explode[0].radius === NEW_MOBS.creeper.explodeRadius,
        `radius=${calls.explode[0]?.radius}`,
      );
      ok('自爆不结算普攻伤害', calls.hurt.length === 0);
      ok('自爆后立即死亡（进入掉落流程）', e.dead === true && e.hp === 0);
    }

    // 2) 僵尸：普攻 + 前扑，不爆炸
    {
      const { e, ctx, calls } = setup(zombieType);
      const v0 = Math.hypot(e.vel.x, e.vel.z);
      e.update(1 / 60, world, ctx);
      ok('僵尸贴身造成一次伤害', calls.hurt.length === 1, JSON.stringify(calls.hurt));
      ok(
        '伤害数值与来源正确',
        calls.hurt[0]?.amount === (zombieType.damage ?? 3) && calls.hurt[0]?.kind === 'attack',
        JSON.stringify(calls.hurt[0]),
      );
      ok('僵尸不会爆炸', calls.explode.length === 0);
      // 前扑方向沿 yaw（玩家在 +x 侧时就是 x 方向），只看水平速度增量
      ok(
        '攻击有前扑位移',
        Math.hypot(e.vel.x, e.vel.z) - v0 > 1e-6,
        `|v| ${v0.toFixed(3)} → ${Math.hypot(e.vel.x, e.vel.z).toFixed(3)}`,
      );
    }

    // 3) 冷却：紧接的一帧不再结算
    {
      const { e, ctx, calls } = setup(zombieType);
      e.update(1 / 60, world, ctx);
      e.update(1 / 60, world, ctx);
      ok('攻击冷却内不重复结算', calls.hurt.length === 1, `n=${calls.hurt.length}`);
    }

    // 4) 玩家已死：不结算
    {
      const { e, ctx, calls } = setup(zombieType);
      ctx.playerDead = true;
      e.update(1 / 60, world, ctx);
      ok('玩家死亡后不再攻击', calls.hurt.length === 0 && calls.explode.length === 0);
    }

    // 5) 苦力怕：玩家在引信走完前退远 → 引信复位，不爆炸
    {
      const { e, ctx, calls } = setup(creeperType);
      e.update(1 / 60, world, ctx);
      ctx.playerPos = { x: 12, y: e.pos.y, z: 0.5 };
      for (let i = 0; i < 120; i++) {
        ctx.playerPos.y = e.pos.y;
        e.update(1 / 60, world, ctx);
      }
      ok('玩家退远后引信复位不爆炸', calls.explode.length === 0 && !e.dead);
      // 再次贴近：重新点燃，走完才炸
      ctx.playerPos = { x: 1.0, y: e.pos.y, z: 0.5 };
      for (let i = 0; i < 120 && calls.explode.length === 0; i++) {
        ctx.playerPos.y = e.pos.y;
        e.update(1 / 60, world, ctx);
      }
      ok('再次贴近后重新点燃并自爆', calls.explode.length === 1 && e.dead);
    }

    console.log(`entity-attack: ${passed} 项通过`);
  });
});
