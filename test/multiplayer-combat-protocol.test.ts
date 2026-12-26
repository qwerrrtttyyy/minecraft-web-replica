/**
 * v6 战斗帧回归：协议编解码 + 链路搬运（意图上报 / 结算广播）。
 *
 * 这里只验证「链路搬运」——宿主仲裁本身由装配根注入，见 core:multiplayer 接线。
 */

import { describe, expect, it, vitest } from 'vitest';

import type { EntityManager } from '../src/entity/entity';
import type { SurvivalState } from '../src/player/survival';
import { arbitrateGuestAttack } from '../src/plugins/builtin/multiplayer';
import { NetRegistry } from '../src/services/net/NetRegistry';
import { ExtensionRegistry } from '../src/services/plugins/extensions';
import { type LinkWorld, MultiplayerLink } from '../src/services/replay/linkup';
import {
  decodeAttackIntent,
  decodeDamage,
  decodeEntityHurt,
  decodeKick,
  decodeMessage,
  decodePing,
  decodePlayerDeath,
  encodeAttackIntentMessage,
  encodeDamageMessage,
  encodeEntityHurtMessage,
  encodeKickMessage,
  encodePingMessage,
  encodePlayerDeathMessage,
  MESSAGE_TYPE,
} from '../src/services/replay/protocol';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';

const stubWorld = (): LinkWorld => ({ applyRemoteEdit: () => true });
const flush = async (ms = 20): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

class Endpoint implements NetTransport {
  readonly sent: Uint8Array[] = [];
  private handler: MessageHandler | null = null;
  private closed = false;

  constructor(
    readonly selfId: string,
    private readonly deliverTo: (from: string, data: Uint8Array) => void,
  ) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    this.sent.push(data.slice());
    this.deliverTo(this.selfId, data);
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }
}

const makePair = (): { registry: NetRegistry; host: Endpoint; guest: Endpoint } => {
  let host: Endpoint | null = null;
  let guest: Endpoint | null = null;
  host = new Endpoint('host', (from, data) => queueMicrotask(() => guest?.receive(from, data)));
  guest = new Endpoint('guest', (from, data) => queueMicrotask(() => host?.receive(from, data)));
  const registry = new NetRegistry();
  registry.registerTransport('test:pair', (req) => (req.selfId === 'host' ? host! : guest!));
  return { registry, host, guest };
};

const makeOpts = (registry: NetRegistry): Record<string, unknown> => ({
  registry,
  transport: 'test:pair',
  pumpIntervalMs: 0,
  positionIntervalMs: 0,
  playerStateIntervalMs: 0,
});

const makeLinks = (registry: NetRegistry, extra: Record<string, unknown> = {}) => {
  const opts = { ...makeOpts(registry), ...extra };
  return { host: new MultiplayerLink(opts), guest: new MultiplayerLink(opts) };
};

describe('v6 战斗协议编解码', () => {
  it('四种帧均可往返；坏包一律拒绝', () => {
    const intent = { targetKind: 'mob' as const, targetId: 'm-1', yaw: 0.5, pitch: -0.2, charge: 1, toolId: 'i:sword' };
    expect(decodeAttackIntent(decodeMessage(encodeAttackIntentMessage(MESSAGE_TYPE.ATTACK_INTENT, intent))!)).toEqual(
      intent,
    );
    expect(
      decodeAttackIntent(
        decodeMessage(encodeAttackIntentMessage(MESSAGE_TYPE.ATTACK_INTENT, { ...intent, targetKind: 'x' }))!,
      ),
    ).toBeNull();

    const damage = { target: 'g-1', amount: 4, kind: 'attack' as const, source: 'i:sword' };
    expect(decodeDamage(decodeMessage(encodeDamageMessage(MESSAGE_TYPE.DAMAGE, damage))!)).toEqual(damage);
    expect(
      decodeDamage(decodeMessage(encodeDamageMessage(MESSAGE_TYPE.DAMAGE, { ...damage, amount: Number.NaN }))!),
    ).toBeNull();

    const hurt = { netId: 'm-1', amount: 6, kind: 'attack' as const, source: 'i:sword', fatal: true };
    expect(decodeEntityHurt(decodeMessage(encodeEntityHurtMessage(MESSAGE_TYPE.ENTITY_HURT, hurt))!)).toEqual(hurt);

    const death = { id: 'g-1', x: 1.5, y: 40, z: -2, keepInventory: true };
    expect(decodePlayerDeath(decodeMessage(encodePlayerDeathMessage(MESSAGE_TYPE.PLAYER_DEATH, death))!)).toEqual(
      death,
    );
    expect(
      decodePlayerDeath(
        decodeMessage(encodePlayerDeathMessage(MESSAGE_TYPE.PLAYER_DEATH, { ...death, keepInventory: 1 }))!,
      ),
    ).toBeNull();

    // v7：PING/PONG 共用同一载荷（nonce）
    expect(decodePing(decodeMessage(encodePingMessage(MESSAGE_TYPE.PING, { nonce: 42 }))!)).toEqual({
      nonce: 42,
    });
    expect(decodePing(decodeMessage(encodePingMessage(MESSAGE_TYPE.PING, {}))!)).toBeNull();

    // v9：KICK 原因往返
    expect(decodeKick(decodeMessage(encodeKickMessage(MESSAGE_TYPE.KICK, { reason: '太吵了' }))!)).toEqual({
      reason: '太吵了',
    });
    expect(decodeKick(decodeMessage(encodeKickMessage(MESSAGE_TYPE.KICK, {}))!)).toBeNull();
  });
});

describe('v9 房间权限（KICK）', () => {
  it('房主踢人：访客收到原因并自行退出；非宿主调用被拒', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry);
    let kicked: string | null = null;
    // 把 onKicked 挂到访客侧链路上
    const kickedLink = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
      onKicked: (reason) => {
        kicked = reason;
      },
    });
    links.guest.dispose();

    links.host.hostRoom(stubWorld());
    kickedLink.joinRoom(stubWorld(), '');
    await flush();

    const memberId = links.host.status().members[0]?.id ?? '';
    expect(memberId).not.toBe('');

    // 权限：访客不能踢任何人
    expect(kickedLink.kickPeer('host')).toBe(false);

    expect(links.host.kickPeer(memberId, '测试移出')).toBe(true);
    await flush();
    expect(kicked).toBe('测试移出');
    expect(kickedLink.getKickedReason()).toBe('测试移出');
    expect(kickedLink.isActive).toBe(false);
    expect(links.host.getPlayerStates().has(memberId)).toBe(false);

    links.host.dispose();
  });
});

describe('v6 战斗帧链路搬运', () => {
  it('访客攻击意图上达宿主（onGuestAttack）', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry);
    const seen: { from: string; intent: unknown }[] = [];
    links.host.onGuestAttack((from, intent) => seen.push({ from, intent }));

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush();

    const intent = { targetKind: 'player' as const, targetId: 'host', yaw: 0, pitch: 0, charge: 0.8, toolId: null };
    links.guest.sendAttackIntent(intent);
    await flush();

    expect(seen).toHaveLength(1);
    expect(seen[0].intent).toEqual(intent);

    links.host.dispose();
    links.guest.dispose();
  });

  it('未加入时 sendAttackIntent 静默丢弃（不报错、不出帧）', () => {
    const { registry, guest } = makePair();
    const link = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
    });
    expect(() =>
      link.sendAttackIntent({ targetKind: 'mob', targetId: 'm', yaw: 0, pitch: 0, charge: 1, toolId: null }),
    ).not.toThrow();
    expect(guest.sent).toHaveLength(0);
    link.dispose();
  });

  it('宿主仲裁：打生物本地化结算并广播；打玩家广播 DAMAGE，目标为宿主时就地落账', () => {
    const hurt = vitest.fn();
    const mob = { netId: 'm-1', pos: { x: 0, y: 0, z: 2 }, dead: false, type: { id: 'zombie' }, hurt };
    const entities = { entities: [mob] } as unknown as EntityManager;
    const damage = vitest.fn();
    const playerDamage = vitest.fn();
    const entityHurt = vitest.fn();
    /** 攻击者站在 (1, 0, 0)；目标在 (0, 0, 2)，水平距离 √5 < 4.5 */
    const remotes = new Map([
      ['g-1', { x: 1, y: 0, z: 0 }],
      ['g-2', { x: 9, y: 0, z: 9 }],
    ]);
    const link = {
      isActive: true,
      role: 'host',
      selfId: 'host',
      getRemotePositions: () => remotes,
      sendDamage: (b: unknown) => damage(b),
      sendEntityHurt: (b: unknown) => entityHurt(b),
    } as unknown as MultiplayerLink;
    // 宿主本地落账走 SurvivalState.damage，与广播的 sendDamage 分开记账
    const survival = { damage: playerDamage } as unknown as SurvivalState;
    const ext = new ExtensionRegistry();

    arbitrateGuestAttack(link, ext, entities, survival, 'g-1', {
      targetKind: 'mob',
      targetId: 'm-1',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(hurt).toHaveBeenCalledTimes(1);
    expect(entityHurt).toHaveBeenCalledTimes(1);
    expect((entityHurt.mock.calls[0][0] as { fatal: boolean }).fatal).toBe(false);

    // 目标不存在：不结算、不广播
    arbitrateGuestAttack(link, ext, entities, survival, 'g-1', {
      targetKind: 'mob',
      targetId: 'missing',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(hurt).toHaveBeenCalledTimes(1);
    expect(entityHurt).toHaveBeenCalledTimes(1);

    arbitrateGuestAttack(link, ext, entities, survival, 'g-1', {
      targetKind: 'player',
      targetId: 'host',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(damage).toHaveBeenCalledWith(expect.objectContaining({ target: 'host', kind: 'attack' }));
    // 目标就是宿主：广播之外还要就地落账（护甲管道在 SurvivalState 内生效）
    expect(playerDamage).toHaveBeenCalledTimes(1);
    expect(playerDamage.mock.calls[0][0]).toBeGreaterThan(0);

    // 距离复核：攻击者不在场（掉线/无位置）直接丢弃
    arbitrateGuestAttack(link, ext, entities, survival, 'offline', {
      targetKind: 'mob',
      targetId: 'm-1',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(hurt).toHaveBeenCalledTimes(1);

    // 打玩家：目标不在线（既非宿主也不在远端表）时丢弃
    arbitrateGuestAttack(link, ext, entities, survival, 'g-1', {
      targetKind: 'player',
      targetId: 'ghost',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(damage).toHaveBeenCalledTimes(1);

    // 在线访客作为目标：正常广播（由对方自行落账）
    arbitrateGuestAttack(link, ext, entities, survival, 'g-1', {
      targetKind: 'player',
      targetId: 'g-2',
      yaw: 0,
      pitch: 0,
      charge: 1,
      toolId: null,
    });
    expect(damage).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'g-2', kind: 'attack' }));
  });

  it('v7 时延探测：两端周期性 PING/PONG，各自得到对端 RTT', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry, { pingIntervalMs: 10 });

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush(80);

    expect(links.host.getPings().size).toBeGreaterThan(0);
    expect(links.guest.getPings().get('host')).toBeTypeOf('number');
    for (const rtt of links.host.getPings().values()) {
      expect(rtt).toBeGreaterThanOrEqual(0);
    }

    links.host.dispose();
    links.guest.dispose();
    expect(links.host.getPings().size).toBe(0);
  });

  it('访客死亡宣告上达宿主；宿主可据此标记该 peer 死亡', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry);
    const notices: string[] = [];
    links.host.onGuestDeath((from) => notices.push(from));

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush();

    links.guest.sendDeathNotice();
    await flush();
    expect(notices).toHaveLength(1);

    // 宿主标记死亡：状态表该 peer 血量为 0，且表项保留（重生后可覆盖）
    const peerId = notices[0];
    links.host.markPlayerDead(peerId);
    expect(links.host.getPlayerStates().get(peerId)?.hp).toBe(0);
    expect(links.host.getPlayerStates().has(peerId)).toBe(true);

    // 未加入时静默丢弃
    const lone = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
    });
    expect(() => lone.sendDeathNotice()).not.toThrow();
    lone.dispose();

    links.host.dispose();
    links.guest.dispose();
  });

  it('宿主广播 DAMAGE / ENTITY_HURT / PLAYER_DEATH 全部到达访客侧订阅者', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry);
    const damages: unknown[] = [];
    const hurts: unknown[] = [];
    const deaths: unknown[] = [];
    links.guest.onRemoteDamage((b) => damages.push(b));
    links.guest.onRemoteEntityHurt((b) => hurts.push(b));
    links.guest.onRemotePlayerDeath((b) => deaths.push(b));

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush();

    links.host.sendDamage({ target: 'guest', amount: 3, kind: 'attack', source: 'i:sword' });
    links.host.sendEntityHurt({ netId: 'm-1', amount: 6, kind: 'attack', source: 'i:sword', fatal: false });
    links.host.sendPlayerDeath({ id: 'guest', x: 0, y: 40, z: 0, keepInventory: false });
    await flush();

    expect(damages).toEqual([{ target: 'guest', amount: 3, kind: 'attack', source: 'i:sword' }]);
    expect(hurts).toEqual([{ netId: 'm-1', amount: 6, kind: 'attack', source: 'i:sword', fatal: false }]);
    expect(deaths).toEqual([{ id: 'guest', x: 0, y: 40, z: 0, keepInventory: false }]);

    links.host.dispose();
    links.guest.dispose();
  });
});
