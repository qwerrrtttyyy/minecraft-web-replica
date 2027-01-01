/** 实体级黑板：行为树节点间共享的键值状态，读档后重置。 */
export class Blackboard {
  private readonly map = new Map<string, unknown>();

  get<T>(key: string, defaultValue?: T): T | undefined {
    // 单次 Map 查找替代 has()+get() 双查找：AI 每实体每帧会对多个键反复读取，
    // 省掉一次哈希定位在大量实体场景下可累积可观开销。
    // 约定：黑板值均为已定义的标量/对象，不存储 undefined，因此 undefined
    // 等价于"键不存在"并返回默认值。
    const value = this.map.get(key);
    return value !== undefined ? (value as T) : defaultValue;
  }

  set(key: string, value: unknown): void {
    this.map.set(key, value);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  del(key: string): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}
