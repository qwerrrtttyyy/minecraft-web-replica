import type { ModCode } from '../../src/plugins/modApi';

export default {
  setup(ctx) {
    ctx.events.on('block:break', (e) => {
      const current = ctx.storage.read('breakCount') ?? 0;
      ctx.storage.write('breakCount', current + 1);
      ctx.log(`block:break #${current + 1}`);
    });

    return () => {
      ctx.off('block:break');
    };
  },
} satisfies ModCode;