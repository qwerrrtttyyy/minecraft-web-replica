import * as THREE from 'three';
import type { EntityManager } from '../../entity/entity';
import { RemoteEntityPool } from '../../entity/remoteEntities';
import { RemotePlayerRenderer } from '../../entity/remotePlayers';
import { knockbackOf } from '../../player/combatRules';
import type { Player } from '../../player/player';
import { heldToolId, resolveAttack } from '../../player/playerHooks';
import type { SurvivalState } from '../../player/survival';
import { DEFAULT_TRANSPORT_ID, TOKENS } from '../../services';
import type { ExtensionRegistry, PluginDefinition } from '../../services/plugins';
import { type DamageKind, EXTENSION_POINTS, type PlayerStatePayload } from '../../services/plugins/extensions';
import { type HostEntitySource, MultiplayerLink } from '../../services/replay/linkup';
import type { AttackIntentBody } from '../../services/replay/protocol';
import { MultiplayerPanel } from '../../ui/multiplayerPanel';
import { collectMobAttacks, type ThreatMob } from './mobThreat';
import { createRemotePlayerStates } from './multiplayerStates';
import { pickRemoteTarget } from './remoteAttackTarget';

/**
 * 内置插件：联机（v1.6.0-beta.3 基础协作；v1.7.1-alpha.1「独乐不如众乐」多访客房间）。
 *
 * 定位是**可选模式**：不创建房间时，本插件不挂 editHook、不建连接，
 * 单机行为与未安装时逐项一致（沿用「卸载后无残留」的内置插件纪律）。
 *
 * 之所以做成内置而非按需安装：联机是「入口显式开启」的模式开关——
 * 暂停菜单里多一个按钮，比让用户先从插件市场装一遍更少摩擦。
 */
export const multiplayerPlugin: PluginDefinition = {
  manifest: {
    id: 'core:multiplayer',
    version: '1.7.1-alpha.1',
    description: '多访客房间：手工信令联机（剪贴板交换 SDP / ICE），可选模式',
    permissions: [],
  },
  setup(ctx) {
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    const panelHost = d.panelHost;
    const world = d.world;
    // v3（PR-2）：联机编排不再直接构造具体传输，改从网络扩展点按 id 解析
    // （'rtc' = 内置 WebRTC + 手工信令）；注册表经可信通道取用。
    const net = ctx.services.require(TOKENS.NetRegistry);
    const logger = ctx.services.optional(TOKENS.Log);
    const link = new MultiplayerLink({
      registry: net,
      transport: DEFAULT_TRANSPORT_ID,
      // v9：被房主移出时给出明确日志（面板成员行也会显示「已移出」语义靠状态刷新）
      onKicked: (reason) => ctx.log('被房主移出房间', reason),
    });
    // 联机链路通知统一进日志工具（面板可查 / 可复制）
    if (logger) link.setLogSink((line) => logger.info('net', line));
    const panel = new MultiplayerPanel({
      link,
      onHost: (capacity) => {
        link.hostRoom(world, { capacity });
        // 实体源接线必须在开房成功之后：syncHostEntities 内部要求 isActive，
        // setup 期调用只会拿到空操作（审查 F2）；重复开房时它自身幂等
        link.syncHostEntities(hostEntitySource);
      },
      onJoin: (code) => link.joinRoom(world, code),
      // 已连接：把对方回传的信令投回去（宿主按 peer 标签路由）；未连接等同加入
      onDeliver: (code) => (link.isActive ? link.submitCode(code) : link.joinRoom(world, code)),
      onCopy: copyText,
      onPaste: pasteText,
      // v10：访客断线重连——沿用稳定 clientId 与本地水位重新握手续传
      onReconnect: () => {
        link.resumeRoom(world);
      },
    });

    const unregister = panelHost.register({
      id: 'multiplayer',
      label: '联机',
      root: panel.root,
      onShow: () => {
        link.tick();
        panel.show();
      },
      onHide: () => panel.hide(),
    });

    // 远端玩家渲染：只要还在房间里就随帧插值，与面板是否打开无关；
    // 位置源（Player 每帧的 pos/yaw/pitch）一併接入，未开房时采样泵不跑。
    const renderer = new RemotePlayerRenderer(d.scene, () => link.getRemotePositions());
    const removeFrameSystem = d.addFrameSystem({
      name: 'multiplayer.remote-players',
      phase: 'render',
      priority: 5,
      update: (dt) => renderer.update(dt),
    });
    link.setLocalPositionProvider(() => ({
      x: d.player.pos.x,
      y: d.player.pos.y,
      z: d.player.pos.z,
      yaw: d.player.yaw,
      pitch: d.player.pitch,
      moving: Math.hypot(d.player.vel.x, d.player.vel.z) > 0.6,
    }));

    // 玩家状态同步（v5）：本端采样经 player:state-snapshot 管道补齐护甲点数后上报；
    // 远端状态表变化时刷新右上角 HUD（纯表现层，不参与权威）。
    link.setPlayerStateProvider(() => {
      const base = { hp: d.survival.health, food: d.survival.hunger, armor: 0 };
      if (!ctx.extensions.has(EXTENSION_POINTS.PLAYER_STATE_SNAPSHOT)) return base;
      const { payload } = ctx.extensions.reduce<PlayerStatePayload>(EXTENSION_POINTS.PLAYER_STATE_SNAPSHOT, base);
      return { hp: Math.round(payload.hp), food: Math.round(payload.food), armor: Math.round(payload.armor) };
    });
    const stateHud =
      typeof document !== 'undefined' ? createRemotePlayerStates(link, panelHost.anchor('above-hotbar-right')) : null;

    // ---- v6 宿主仲裁：访客的攻击意图在宿主本地结算，结果广播（星型权威） ----
    // 客户端的出手间隔可以被伪造，宿主侧再按攻击者限流（防御性，不依赖客户端自律）
    const ATTACK_MIN_GAP_SEC = 0.2;
    const lastAttackAt = new Map<string, number>();
    const offGuestAttack = link.onGuestAttack((from, intent) => {
      if (!link.isActive || link.role !== 'host') return;
      const now = performance.now() / 1000;
      if (now - (lastAttackAt.get(from) ?? -Infinity) < ATTACK_MIN_GAP_SEC) return;
      lastAttackAt.set(from, now);
      // P5-5：宿主侧走统一 receiveAttack，访客斧类攻击可触发盾牌破防；
      // 协议不变（仍只传意图），访客侧因 DAMAGE 帧无工具 / 方向信息暂不能格挡。
      arbitrateGuestAttack(link, ctx.extensions, d.entities, d.survival, from, intent, d.player);
    });
    // 宿主自身受到的伤害 / 死亡也告知访客（表现层与死亡播报）
    const offLocalDamage = ctx.events.on('survival:damage', ({ amount, kind, cause }) => {
      if (link.role !== 'host') return;
      // 事件里的 kind 是字符串，这里按协议枚举窄化（核心只发已知类型）
      const k: DamageKind = kind ? (kind as DamageKind) : 'other';
      link.sendDamage({ target: 'host', amount, kind: k, source: cause });
    });
    const offLocalDeath = ctx.events.on('survival:death', ({ keepInventory }) => {
      if (link.role === 'host') {
        link.sendPlayerDeath({
          id: link.selfId,
          x: d.player.pos.x,
          y: d.player.pos.y,
          z: d.player.pos.z,
          keepInventory: keepInventory ?? true,
        });
        return;
      }
      // 访客死亡是本地发生的（饥饿 / 远端伤害就地落账），必须报给宿主权威回播
      if (link.role === 'guest' && link.isActive) link.sendDeathNotice();
    });
    // 宿主收到访客死亡宣告：把该 peer 的表现状态压到 0 血并广播 PLAYER_DEATH
    const offGuestDeath = link.onGuestDeath((from) => {
      const pos = link.getRemotePositions().get(from);
      link.markPlayerDead(from);
      link.sendPlayerDeath({
        id: from,
        x: pos?.x ?? 0,
        y: pos?.y ?? 0,
        z: pos?.z ?? 0,
        keepInventory: true,
      });
    });
    // 访客侧：指向自己的伤害就地落账（combat:damage-incoming 管道自动生效，护甲减伤免改）
    const offRemoteDamage = link.onRemoteDamage((body) => {
      if (link.role !== 'guest' || body.target !== link.selfId) return;
      d.survival.damage(body.amount, body.source, true, body.kind);
    });
    const offRemoteDeath = link.onRemotePlayerDeath((body) => {
      if (link.role !== 'guest') return;
      ctx.log('有玩家死亡', { id: body.id, keepInventory: body.keepInventory });
    });

    // ---- v6 联机拾取：宿主复核距离与存在性后移除并回执 ----
    const offGuestPickup = link.onGuestPickup((from, body) => {
      if (link.role !== 'host' || !link.isActive) return;
      const drop = d.drops.items.find((it) => it.netId === body.dropNetId);
      if (!drop) return;
      const picker = link.getRemotePositions().get(from);
      if (!picker) return;
      const dx = picker.x - drop.pos.x;
      const dy = picker.y + 1 - drop.pos.y;
      const dz = picker.z - drop.pos.z;
      if (dx * dx + dy * dy + dz * dz > 3.5 * 3.5) return;
      const removed = d.drops.removeByNetId(drop.netId);
      if (!removed) return;
      link.sendPickupGranted({
        dropNetId: removed.netId,
        name: removed.name,
        count: removed.count,
        by: from,
      });
    });
    // 访客侧：走近远端掉落物自动发起拾取（对齐原作靠近即入包的手感）；回执本人入包
    const pickedPending = new Set<string>();
    const pickupTimer = setInterval(() => {
      if (paused || link.role !== 'guest' || !link.isActive) return;
      const origin = d.player.pos;
      let bestNetId: string | null = null;
      let bestDistSq = 1.8 * 1.8;
      entityPool.eachTarget((netId, pos) => {
        if (pickedPending.has(netId)) return;
        const dx = pos.x - origin.x;
        const dy = pos.y - origin.y;
        const dz = pos.z - origin.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq <= bestDistSq) {
          bestDistSq = distSq;
          bestNetId = netId;
        }
      });
      const target = bestNetId;
      if (!target) return;
      pickedPending.add(target);
      setTimeout(() => pickedPending.delete(target), 1500);
      link.sendPickupIntent({ dropNetId: target });
    }, 250) as unknown as number;
    const offPickupGranted = link.onRemotePickupGranted((body) => {
      if (link.role !== 'guest' || body.by !== link.selfId) return;
      if (!d.survival.addDrop(body.name, body.count)) ctx.log('拾取失败（物品未注册）', body.name);
    });
    // 远端实体受击反馈：普通伤害 → 短促放大；致死（fatal）→ 倒地淡出而不是瞬间消失
    const offEntityHurt = link.onRemoteEntityHurt((body) => {
      if (body.fatal) entityPool.kill(body.netId);
      else entityPool.flash(body.netId);
    });
    // 队友受击反馈：DAMAGE 指向某 peer 时让他的头像红闪一下（两端通用，宿主视角也看得到）
    const offPlayerHurt = link.onRemoteDamage((body) => {
      if (body.target === 'host') return;
      renderer.flash(body.target);
    });

    // ---- v6 生物 → 远端玩家：宿主侧周期扫描并广播伤害（权威在宿主） ----
    // 暂停 / 菜单时实体模拟不推进，扫描也必须停——否则访客会在宿主暂停期间持续掉血
    let paused = false;
    const offPause = ctx.events.on('game:pause', ({ paused: p }) => {
      paused = p;
    });
    const mobCooldowns = new Map<string, number>();
    const mobTimer = setInterval(() => {
      if (paused || link.role !== 'host' || !link.isActive) return;
      const victims = [...link.getRemotePositions()]
        .filter(([id]) => id !== 'host')
        .map(([id, p]) => ({ id, x: p.x, y: p.y, z: p.z }));
      if (victims.length === 0) return;
      const now = performance.now() / 1000;
      const mobs: ThreatMob[] = d.entities.entities.map((e) => ({
        netId: e.netId,
        hostile: e.hostile,
        pos: e.pos,
        type: {
          id: e.type.id,
          label: e.type.label,
          damage: e.type.damage,
          attackRange: e.type.attackRange,
        },
      }));
      const { attacks, touched } = collectMobAttacks(mobs, victims, mobCooldowns, now);
      for (const key of touched) mobCooldowns.set(key, now + 1.05);
      for (const a of attacks) {
        link.sendDamage({ target: a.target, amount: a.amount, kind: 'attack', source: a.source });
      }
    }, 200) as unknown as number;

    // ---- v6 访客攻击意图：准星落在远端目标上就上报宿主（本地只挥手） ----
    const remoteEye = new THREE.Vector3();
    const remoteDir = new THREE.Vector3();
    d.player.remoteAttackTarget = () => {
      d.player.eyePosition(remoteEye);
      d.player.viewDirection(remoteDir);
      return pickRemoteTarget({
        role: link.role,
        isActive: link.isActive,
        eye: remoteEye,
        dir: remoteDir,
        players: link.getRemotePositions(),
        forEachMob: (fn) => entityPool.eachTarget(fn),
      });
    };
    d.player.onRemoteAttack = (target) => {
      link.sendAttackIntent({
        targetKind: target.kind,
        targetId: target.id,
        yaw: d.player.yaw,
        pitch: d.player.pitch,
        charge: d.player.attackCharge,
        toolId: heldToolId(d.player.selectedStack()),
      });
    };

    // 远端实体镜像（PR-3）：访客侧只按网络帧增删 / 插值，不本地推进 AI。
    // 建模工厂由组装根注入（生物复用同款 MobModel 构建器，掉落物复用共享网格）。
    const entityPool = new RemoteEntityPool(d.scene, d.createRemoteEntityObject);
    const unsubscribeEntityEvents = link.onEntityEvent((event) => {
      if (event.kind === 'spawn') entityPool.applySpawn(event.event);
      else if (event.kind === 'despawn') entityPool.applyDespawn(event.event);
      else entityPool.applyMove(event.records);
    });
    const removeEntityFrameSystem = d.addFrameSystem({
      name: 'multiplayer.remote-entities',
      phase: 'render',
      priority: 6,
      update: (dt) => entityPool.update(dt),
    });
    // 宿主侧数据源：只在已开房且活跃时接线（link 内部判断），离开时由 link.dispose 收线
    const hostEntitySource: HostEntitySource = {
      // 零分配遍历（位置参数）：广播器每 200ms 调一次，连条目对象都不造
      eachMob: (cb) => {
        for (const e of d.entities.entities) cb(e.netId, e.type.id, e.pos, e.yaw);
      },
      eachDrop: (cb) => {
        for (const i of d.drops.items) cb(i.netId, i.name, i.pos);
      },
      setMobSpawned: (cb) => {
        d.entities.onEntitySpawned = cb
          ? (e) => cb({ netId: e.netId, typeId: e.type.id, pos: e.pos, yaw: e.yaw, baby: e.baby })
          : null;
      },
      setMobDespawned: (cb) => {
        d.entities.onEntityDespawned = cb ? (e) => cb(e.netId) : null;
      },
      setDropSpawned: (cb) => {
        d.drops.onItemSpawned = cb ? (i) => cb({ netId: i.netId, name: i.name, pos: i.pos }) : null;
      },
      setDropRemoved: (cb) => {
        d.drops.onItemRemoved = cb ? (i) => cb(i.netId) : null;
      },
    };

    ctx.onDispose(() => {
      offGuestAttack();
      offPause();
      offLocalDamage();
      offLocalDeath();
      offGuestDeath();
      offRemoteDamage();
      offRemoteDeath();
      offEntityHurt();
      offPlayerHurt();
      clearInterval(pickupTimer);
      clearInterval(mobTimer);
      offGuestPickup();
      offPickupGranted();
      // 玩家身上的远程攻击钩子随插件停用一并摘掉，避免残留闭包指向已销毁的 link
      d.player.remoteAttackTarget = undefined;
      d.player.onRemoteAttack = undefined;
      stateHud?.dispose();
      link.setLogSink(null);
      unregister();
      removeFrameSystem();
      removeEntityFrameSystem();
      unsubscribeEntityEvents();
      renderer.dispose();
      entityPool.dispose();
      panel.dispose();
      link.dispose();
    });
  },
};

/**
 * 宿主仲裁（v6）：把访客的攻击意图在本地结算成权威结果。
 *
 * - 打生物：按本端实体表找 netId → 用 player:attack 管道算伤害（工具 / 蓄力）→ 本地 hurt
 *   → 广播 ENTITY_HURT（含是否致死）；死亡掉落由既有生成 / 移除钩子同步。
 * - 打玩家：算出伤害后广播 DAMAGE；目标为宿主时就地落账（护甲减伤自动生效），
 *   目标为访客时由对方收到帧后自行落账（同样过自己的 combat:damage-incoming）。
 */
export function arbitrateGuestAttack(
  link: MultiplayerLink,
  ext: ExtensionRegistry,
  entities: EntityManager,
  survival: SurvivalState,
  from: string,
  intent: AttackIntentBody,
  /** P5-5：宿主玩家；传入时用统一受击管道结算（含盾牌格挡 / 斧破防） */
  player?: Pick<Player, 'receiveAttack'> | null,
): void {
  // 宿主复核攻击距离：访客只能打到自己附近的靶（防远距挂死，权威在宿主）
  const attacker = link.getRemotePositions().get(from);
  if (!attacker) return;
  const REACH_SQ = 4.5 * 4.5;
  const inReach = (x: number, y: number, z: number): boolean => {
    const dx = x - attacker.x;
    const dz = z - attacker.z;
    const dy = Math.abs(y - attacker.y);
    return dx * dx + dz * dz <= REACH_SQ && dy <= 2.5;
  };

  if (intent.targetKind === 'mob') {
    const mob = entities.entities.find((e) => e.netId === intent.targetId && !e.dead);
    if (!mob || !inReach(mob.pos.x, mob.pos.y, mob.pos.z)) return;
    const amount = resolveAttack(ext, intent.toolId, mob.type.id, intent.charge);
    mob.hurt(amount, attacker.x, attacker.z, knockbackOf(intent.toolId));
    link.sendEntityHurt({
      netId: intent.targetId,
      amount,
      kind: 'attack',
      source: `player:${from}`,
      fatal: mob.dead,
    });
    return;
  }
  // 打玩家：目标必须在线（宿主或某个远端访客），否则丢弃
  if (intent.targetId !== 'host' && !link.getRemotePositions().has(intent.targetId)) return;
  const amount = resolveAttack(ext, intent.toolId, 'player', intent.charge);
  link.sendDamage({ target: intent.targetId, amount, kind: 'attack', source: `player:${from}` });
  if (intent.targetId !== 'host') return;
  // 宿主：有玩家实例则过格挡（正面举盾全额削减 + 扣耐久 + 斧破防）；否则保持旧直落账口径
  if (player) {
    player.receiveAttack(amount, '联机玩家', 'attack', attacker.x, attacker.z, intent.toolId);
  } else {
    survival.damage(amount, '联机玩家', true, 'attack');
  }
}

/** 写剪贴板；权限或协议不支持时抛错，交给面板降级为手动全选 */
async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('clipboard write unavailable');
  await navigator.clipboard.writeText(text);
}

/** 读剪贴板；不可用时返回 null（面板提示手动粘贴） */
async function pasteText(): Promise<string | null> {
  if (!navigator.clipboard?.readText) return null;
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
