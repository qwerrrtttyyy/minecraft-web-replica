/**
 * 村民交易纯逻辑（1.6.3-alpha.1「村民与村庄」内容更新）。
 *
 * 报价抽取与价格浮动**全部走确定性哈希**，禁止 Math.random：
 * 同一 (seed, entityId) 必须永远得到同一组报价与同一价格。否则会话重建后
 * 「同一个村民的报价变了」，联机观察时两端也会看到不同价格。
 *
 * 本模块是纯函数模块：不 import three / World / DOM，可直接进 Vitest。
 *
 * 1.6.8-alpha.2「村民职业与工作站」追加：职业表查表与「村内序号 → 职业」的确定性绑定。
 */
import { PROFESSIONS, type ProfessionDef, TRADER, TRADER_TRADES, TRADES, type TradeOffer, VILLAGES } from './tuning';

/** 32 位整数混合哈希，返回 [0,1)。同一组入参永远同一结果 */
export function villageHash(...parts: readonly number[]): number {
  let h = 0x9e3779b9;
  for (const p of parts) {
    h ^= p | 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4294967296;
}

/** 字符串 → 32 位整数（FNV-1a），供报价 id 参与哈希 */
export function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 从报价池确定性抽取 count 条（Fisher–Yates + 哈希随机）。
 *
 * 职业口径（1.6.8-alpha.2）：带 `profession` 的条目只对绑定该职业的村民可见；
 * 缺省 `profession` 的条目是通用报价，任何村民都看得到。
 * 未传职业（无工作站的旧村 / 关闭村庄内容）时**只看通用池**——
 * 职业专属报价不该出现在无职业村民的货架上。
 */
export function pickOffers(
  table: readonly TradeOffer[],
  seed: number,
  entityId: number,
  count: number,
  profession?: string,
): TradeOffer[] {
  const pool = table.filter((o) => !o.profession || o.profession === profession);
  const order = pool.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(villageHash(seed, entityId, i, 0x7a11) * (i + 1));
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }
  const take = Math.max(0, Math.min(count, pool.length));
  return order.slice(0, take).map((i) => pool[i]);
}

/**
 * 报价的实际付出数量：give.count 在 [base - jitter, base + jitter] 内确定性取值，
 * 且不低于 1。jitter 省略或 ≤ 0 时返回固定价。
 */
export function offerCost(offer: TradeOffer, seed: number, entityId: number): number {
  const base = offer.give.count;
  const jitter = offer.jitter ?? 0;
  if (jitter <= 0) return base;
  const span = jitter * 2 + 1;
  const roll = Math.floor(villageHash(seed, entityId, hashText(offer.id), 0x51ce) * span);
  return Math.max(1, base - jitter + roll);
}

/** 结算后的报价：实际付出数量已按 (seed, entityId) 固定下来 */
export interface ResolvedOffer {
  offer: TradeOffer;
  /** 玩家实际需要付出的数量（浮动后） */
  cost: number;
}

const resolve = (offers: readonly TradeOffer[], seed: number, entityId: number): ResolvedOffer[] =>
  offers.map((offer) => ({ offer, cost: offerCost(offer, seed, entityId) }));

/** 某个村民的报价（条数取 VILLAGES.offersPerVillager） */
export function villagerOffers(seed: number, entityId: number, profession?: string): ResolvedOffer[] {
  return resolve(pickOffers(TRADES, seed, entityId, VILLAGES.offersPerVillager, profession), seed, entityId);
}

/** 职业表查表：未知 id（含 undefined）返回 undefined，调用方回退到通用外观 / 通用报价 */
export function professionDef(id: string | undefined): ProfessionDef | undefined {
  return id === undefined ? undefined : PROFESSIONS.find((p) => p.id === id);
}

/**
 * 村内第 index 位村民绑定的职业：按工作站列表顺序取模。
 *
 * 绑定关系完全由村庄布局决定（布局本身是确定性哈希派生），因此同一世界、同一村、
 * 同一序号的村民永远同一职业；重进世界与联机两端结论一致，且不需要进存档。
 * 没有工作站（旧村 / 布局未含工作站）时返回 undefined，实体与报价都走通用口径。
 */
export function villagerProfession(stations: readonly { profession: string }[], index: number): string | undefined {
  if (stations.length === 0) return undefined;
  const n = stations.length;
  return stations[((index % n) + n) % n].profession;
}

/** 某个流浪商人的报价（条数取 TRADER.offers） */
export function traderOffers(seed: number, entityId: number): ResolvedOffer[] {
  return resolve(pickOffers(TRADER_TRADES, seed, entityId, TRADER.offers), seed, entityId);
}

/** 报价 key 的独立盐（与结构布局的 VILLAGE.salt 无关，避免两套派生互相耦合） */
const OFFER_KEY_SALT = 0x0ffe5;

/**
 * 村民报价的稳定 key：由**村庄归属**（候选格 + 序号）派生，绝不用运行期 entity.id。
 * 运行期 id 会随实体增删漂移——重进世界或联机两端会看到不同报价，违反确定性红线。
 */
export function villagerOfferKey(seed: number, gx: number, gz: number, index: number): number {
  return Math.floor(villageHash(seed, gx, gz, OFFER_KEY_SALT + index) * 4294967296) >>> 0;
}

/**
 * 流浪商人报价的稳定 key：由**出现序号**派生（serial 由确定性刷新计数给出），
 * 同一次到访的商人无论何时打开面板，报价都相同。
 */
export function traderOfferKey(seed: number, serial: number): number {
  return Math.floor(villageHash(seed, serial, OFFER_KEY_SALT + 0x7ade) * 4294967296) >>> 0;
}
