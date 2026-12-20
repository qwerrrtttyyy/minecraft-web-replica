import type { ModCode } from '../../src/plugins/modApi';

export default {
  setup(ctx) {
    const off = ctx.events.on('block:break', (_e) => {
      const current = ctx.storage.get<number>('breakCount') ?? 0;
      ctx.storage.set('breakCount', current + 1);
      ctx.log(`block:break #${current + 1}`);
    });
    return () => off();
  },
} satisfies ModCode;
