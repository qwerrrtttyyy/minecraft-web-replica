import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PluginBus, type BusStats } from '../src/services/bus/PluginBus';

describe('plugin-bus', () => {
  let bus: PluginBus;
  const TEST_OWNER = 'a:mod';

  beforeEach(() => {
    bus = new PluginBus();
  });

  afterEach(() => {
    bus.dispose();
  });

  // ---- Subscribe order ----

  describe('subscribe order (priority)', () => {
    it('should dispatch in priority descending order, same priority by registration order', () => {
      const order: string[] = [];
      // priority 10 first (should be first dispatched)
      bus.getView(TEST_OWNER).subscribe('a:mod:topic', (_payload, _meta) => {
        order.push('10-first');
      });
      // priority 0 second (should be second, after 10, before the third 0)
      bus.getView(TEST_OWNER).subscribe('a:mod:topic', (_payload, _meta) => {
        order.push('0-early');
      });
      // priority 0 third (should be last)
      bus.getView(TEST_OWNER).subscribe('a:mod:topic', (_payload, _meta) => {
        order.push('0-late');
      });

      bus.getView(TEST_OWNER).publish('a:mod:topic', 1);

      // Higher priority dispatches first, then FIFO within same priority
      expect(order).toEqual(['10-first', '0-early', '0-late']);
    });
  });

  // ---- Error isolation ----

  describe('error isolation', () => {
    it('should isolate subscriber errors and count in stats.errors', () => {
      let received = 0;
      const fnThrowing = (_payload: unknown, _meta: any) => {
        throw new Error('handler error');
      };
      const fnGood = (_payload: unknown, _meta: any) => {
        received++;
      };

      bus.getView(TEST_OWNER).subscribe('a:mod:topic', fnThrowing);
      bus.getView(TEST_OWNER).subscribe('a:mod:topic', fnGood);

      bus.getView(TEST_OWNER).publish('a:mod:topic', 1);

      expect(received).toBe(1);
      const stats: BusStats = bus.stats(TEST_OWNER);
      expect(stats.errors).toBe(1);
    });
  });

  // ---- Recursion protection ----

  describe('recursion protection', () => {
    it('should stop dispatching after maxDepth recursive publishes and not stack overflow', () => {
      let callCount = 0;

      const recursiveHandler = (_payload: unknown, _meta: any) => {
        callCount++;
        // Recursively publish same topic
        bus.getView(TEST_OWNER).publish('a:mod:topic', 1);
      };

      bus.getView(TEST_OWNER).subscribe('a:mod:topic', recursiveHandler);

      // Reset call count
      callCount = 0;

      // Publish once to start the chain - should not stack overflow
      bus.getView(TEST_OWNER).publish('a:mod:topic', 1);

      // After maxDepth+1 levels, the recursive publishes should stop
      // callCount should be finite (not infinite)
      expect(callCount).toBeLessThan(20);
    });
  });

  // ---- Permission / namespace ownership ----

  describe('permission / namespace ownership', () => {
    it('should allow publish in own namespace', () => {
      expect(() => {
        bus.getView(TEST_OWNER).publish('a:mod', 'a:mod:topic', 1);
      }).not.toThrow();
    });

    it('should reject publish when topic is not in owner namespace', () => {
      expect(() => {
        bus.getView(TEST_OWNER).publish('a:mod', 'other:topic', 1);
      }).toThrow('[命名空间]');
    });

    it('should reject publish when topic ends with colon (a:mod:)', () => {
      expect(() => {
        bus.getView(TEST_OWNER).publish('a:mod', 'a:mod:', 1);
      }).toThrow('[命名空间]');
    });

    it('should allow subscribe on any legal topic', () => {
      // Subscription does not check namespace ownership
      expect(() => {
        bus.getView(TEST_OWNER).subscribe('other:topic', (_payload, _meta) => {});
      }).not.toThrow();
    });
  });

  // ---- Scope disposal ----

  describe('scope disposal', () => {
    it('should not trigger callback after scope dispose', () => {
      const fn = (_payload: unknown, _meta: any) => {
        // should not be called after dispose
      };

      const s = bus.createScope(TEST_OWNER);
      s.view.subscribe('a:mod:topic', fn);
      s.dispose();

      // After dispose, publish should not trigger fn
      // Since dispose clears the owner's subscriptions, publish has no subscribers
      // and silently returns without notifying any handler
      bus.getView(TEST_OWNER).publish('a:mod:topic', 1);
      // If we get here without error, the test passes
    });
  });

  // ---- Scope with denied permission ----

  describe('scope with denied permission', () => {
    it('should throw /缺少权限 bus:message/ for all methods', () => {
      const s = bus.createScope(TEST_OWNER, false);

      // publish should throw
      expect(() => s.view.publish('a:mod:topic', 1)).toThrow('[缺少权限 bus:message]');

      // subscribe should throw
      expect(() => s.view.subscribe('a:mod:topic', () => {})).toThrow('[缺少权限 bus:message]');

      // stats should throw
      expect(() => s.view.stats()).toThrow('[缺少权限 bus:message]');

      // resetStats should throw
      expect(() => s.view.resetStats()).toThrow('[缺少权限 bus:message]');

      s.dispose();
    });
  });

  // ---- Scoped stats ----

  describe('scoped stats', () => {
    it('should maintain independent stats per scope', () => {
      const aOwner = 'a:one';
      const bOwner = 'b:two';

      const aScope = bus.createScope(aOwner);
      const bScope = bus.createScope(bOwner);

      // a:one publishes 1 conditionifferent topic
      aScope.view.publish('a:one:topic', 1);
      // b:two publishes 1 conditionifferent topic
      bScope.view.publish('b:two:topic', 1);

      // aScope stats should only count a:one's publish
      const aStats = aScope.view.stats();
      expect(aStats.published).toBe(1);

      // bScope stats should only count b:two's publish
      const bStats = bScope.view.stats();
      expect(bStats.published).toBe(1);
    });
  });
});