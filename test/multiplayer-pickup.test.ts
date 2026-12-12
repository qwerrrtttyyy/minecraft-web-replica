/**
 * v6 联机拾取回归：协议编解码 + 链路搬运（意图上报 / 结算回执）。
 *
 * 宿主侧的距离复核与移除是 core:multiplayer 的装配逻辑，这里只保证帧与搬运正确。
 */

import { describe, expect, it, vitest } from 'vitest';

import { NetRegistry } from '../src/services/net/NetRegistry';
import { type LinkWorld, MultiplayerLink } from '../src/services/replay/linkup';
import {
  decodeMessage,
  decodePickupGranted,
  decodePickupIntent,
  encodePickupGrantedMessage,
  encodePickupIntentMessage,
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

const makeLinks = (registry: NetRegistry) => {
  const opts = {
    registry,
    transport: 'test:pair',
    pumpIntervalMs: 0,
    positionIntervalMs: 0,
    playerStateIntervalMs: 0,
  };
  return { host: new MultiplayerLink(opts), guest: new MultiplayerLink(opts) };
};

describe('v6 拾取协议编解码', () => {
  it('两种帧均可往返；坏包拒绝', () => {
    const intent = { dropNetId: 'd-7' };
    expect(decodePickupIntent(decodeMessage(encodePickupIntentMessage(MESSAGE_TYPE.PICKUP_INTENT, intent))!)).toEqual(
      intent,
    );
    expect(decodePickupIntent(decodeMessage(encodePickupIntentMessage(MESSAGE_TYPE.PICKUP_INTENT, {}))!)).toBeNull();

    const granted = { dropNetId: 'd-7', name: 'apple', count: 3, by: 'g-1' };
    expect(
      decodePickupGranted(decodeMessage(encodePickupGrantedMessage(MESSAGE_TYPE.PICKUP_GRANTED, granted))!),
    ).toEqual(granted);
    expect(
      decodePickupGranted(
        decodeMessage(encodePickupGrantedMessage(MESSAGE_TYPE.PICKUP_GRANTED, { ...granted, count: 0 }))!,
      ),
    ).toBeNull();
    expect(
      decodePickupGranted(
        decodeMessage(encodePickupGrantedMessage(MESSAGE_TYPE.PICKUP_GRANTED, { ...granted, count: 1.5 }))!,
      ),
    ).toBeNull();
  });
});

describe('v6 拾取链路搬运', () => {
  it('访客意图上达宿主；宿主回执到达访客', async () => {
    const { registry } = makePair();
    const links = makeLinks(registry);
    const seenIntent = vitest.fn();
    const seenGranted = vitest.fn();
    links.host.onGuestPickup(seenIntent);
    links.guest.onRemotePickupGranted(seenGranted);

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush();

    links.guest.sendPickupIntent({ dropNetId: 'd-7' });
    await flush();
    expect(seenIntent).toHaveBeenCalledWith(expect.any(String), { dropNetId: 'd-7' });

    links.host.sendPickupGranted({ dropNetId: 'd-7', name: 'apple', count: 2, by: 'guest-tag' });
    await flush();
    expect(seenGranted).toHaveBeenCalledWith({ dropNetId: 'd-7', name: 'apple', count: 2, by: 'guest-tag' });

    links.host.dispose();
    links.guest.dispose();
  });

  it('未加入时 sendPickupIntent 静默丢弃', () => {
    const { registry, guest } = makePair();
    const link = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
    });
    expect(() => link.sendPickupIntent({ dropNetId: 'd-1' })).not.toThrow();
    expect(guest.sent).toHaveLength(0);
    link.dispose();
  });
});
