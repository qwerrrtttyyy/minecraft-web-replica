/**
 * 生物行为配置（1.6.10-alpha.1 起改为 JSON 单一真源）。
 *
 * 升级前 13 种生物的行为散落在 TS 常量里，只有 4 个 JSON 文件（且未被引用），
 * 「数据驱动行为树」名不副实。现在：
 * - 静态行为 → src/ai/behaviors/*.json（schemaVersion 2：root 为 v1 行为树，goals 为 v2 目标分组）
 * - 参数化行为（鱼按种类给速度）→ 本文件保留工厂函数
 *
 * JSON 与 TS 走同一套编译器（BehaviorTree.fromJSON 支持 v1 / v2 双 schema）。
 */
import alpaca from './behaviors/alpaca.json';
import bee from './behaviors/bee.json';
import bison from './behaviors/bison.json';
import caveBat from './behaviors/cave_bat.json';
import chicken from './behaviors/chicken.json';
import cow from './behaviors/cow.json';
import crab from './behaviors/crab.json';
import creeper from './behaviors/creeper.json';
import elk from './behaviors/elk.json';
import fox from './behaviors/fox.json';
import goldenEagle from './behaviors/golden_eagle.json';
import horse from './behaviors/horse.json';
import karstBeetle from './behaviors/karst_beetle.json';
import meteorWisp from './behaviors/meteor_wisp.json';
import parrot from './behaviors/parrot.json';
import pig from './behaviors/pig.json';
import rabbit from './behaviors/rabbit.json';
import scorpion from './behaviors/scorpion.json';
import seagull from './behaviors/seagull.json';
import sheep from './behaviors/sheep.json';
import skeleton from './behaviors/skeleton.json';
import snowLeopard from './behaviors/snow_leopard.json';
import spider from './behaviors/spider.json';
import squid from './behaviors/squid.json';
import starMoth from './behaviors/star_moth.json';
import trader from './behaviors/trader.json';
import villager from './behaviors/villager.json';
import vulture from './behaviors/vulture.json';
import zombie from './behaviors/zombie.json';

/** P5-7 被动生物行为树：食草走停 + 受击逃开（牛 / 鸡 / 兔 / 马 / 羊驼） */
export const cowBehavior = cow;
export const chickenBehavior = chicken;
export const rabbitBehavior = rabbit;
export const horseBehavior = horse;
export const alpacaBehavior = alpaca;
/** P5-7：狐狸怕人——玩家靠近即拉开距离，否则游走 */
export const foxBehavior = fox;
/** P5-7：麋鹿 / 野牛只有走停 + 觅食（受击逃跑 / 愤怒反击由实体层既有计时接管） */
export const elkBehavior = elk;
export const bisonBehavior = bison;
export const pigBehavior = pig;
export const sheepBehavior = sheep;
export const zombieBehavior = zombie;
export const skeletonBehavior = skeleton;
export const creeperBehavior = creeper;
export const spiderBehavior = spider;
export const squidBehavior = squid;
export const beeBehavior = bee;
export const crabBehavior = crab;
export const parrotBehavior = parrot;
export const villagerBehavior = villager;
export const traderBehavior = trader;
/** 秃鹫（上游新增）：高空盘旋的被动生物 */
export const vultureBehavior = vulture;
/** 蝎子（上游新增）：夜行敌对，近距离蛰刺 */
export const scorpionBehavior = scorpion;
/** 雪豹（上游新增）：伏击型敌对捕食者 */
export const snowLeopardBehavior = snowLeopard;
/** 金雕（上游新增）：俯冲型敌对飞行生物 */
export const goldenEagleBehavior = goldenEagle;
/** 海鸥（动态海洋）：海岸/岛屿白天踱步，怕玩家起飞盘旋（起飞/落地由 Entity 同帧分支接管） */
export const seagullBehavior = seagull;
/** 行星式内容更新：星蛾夜里绕晶簇游荡；陨星浮灵敌对追击 */
export const starMothBehavior = starMoth;
export const meteorWispBehavior = meteorWisp;
/** 溶洞更新：洞穴蝙蝠夜里游荡；溶洞甲虫敌对追击 */
export const caveBatBehavior = caveBat;
export const karstBeetleBehavior = karstBeetle;

/**
 * 鱼类巡游行为树（深邃之海）：纯 Wander，速度按种类在 main 装配时给值。
 * 水生实体靠 aquatic 物理悬停游动；接触伤害由河豚自身膨胀逻辑结算，不走行为树。
 */
export const fishBehavior = (speed: number) => ({
  schemaVersion: 2,
  root: {
    type: 'action',
    name: 'swim',
    nodeType: 'Wander',
    speed,
    idleMin: 1.2,
    idleMax: 2.8,
    walkMin: 2,
    walkMax: 5,
  },
  goals: {
    wander: {
      type: 'action',
      name: 'swim',
      nodeType: 'Wander',
      speed,
      idleMin: 1.2,
      idleMax: 2.8,
      walkMin: 2,
      walkMax: 5,
    },
  },
});
