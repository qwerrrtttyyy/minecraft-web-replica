import { describe, expect, it } from 'vitest';
import { SoundEngine } from '../src/audio/sound';

describe('SoundEngine background lifecycle', () => {
  it('stays a no-op and does not throw before audio unlock', () => {
    const sound = new SoundEngine();

    expect(() => {
      sound.setBackgrounded(true);
      sound.setBackgrounded(false);
    }).not.toThrow();
  });
});
