import type * as THREE from 'three';
import type { SoundEngine } from '../../audio/sound';
import type { DropManager } from '../../entity/droppedItem';
import type { EntityManager } from '../../entity/entity';
import type { RemoteEntityLike } from '../../entity/remoteEntities';
import type { EnchantState } from '../../player/enchanting';
import type { EquipmentState } from '../../player/equipmentState';
import type { HotbarState, Player } from '../../player/player';
import type { Stack, SurvivalState } from '../../player/survival';
import type { SystemPhase } from '../../services/perf/FrameScheduler';
import type { EntitySpawnEvent } from '../../services/replay/entitySync';
import type { PanelHost } from '../../services/ui/PanelHost';
import type { HUD } from '../../ui/hud';
import type { BlockRegistry } from '../../world/blocks';
import type { World } from '../../world/world';

/**
 * 内置插件的运行期依赖集合。
 *
 * 组装根把 boot() 中原本散落的闭包变量一次性打包注册进服务容器
 * （TOKENS.BuiltinDeps），插件只依赖这个稳定接口，不再依赖 main.ts 的作用域。
 */
export interface BuiltinDeps {
  hud: HUD;
  sound: SoundEngine;
  player: Player;
  survival: SurvivalState;
  registry: BlockRegistry;
  /** 渲染场景（联机远端玩家等需要把模型挂进场景的插件用） */
  scene: THREE.Scene;
  /** 生物实体管理器（PR-3：联机实体同步的宿主侧数据源） */
  entities: EntityManager;
  /** 掉落物管理器（同上） */
  drops: DropManager;
  /**
   * 由网络帧构建访客侧镜像模型（PR-3）：按 kind 分派到 MobModel / 掉落物网格，
   * 未知类型返回 null（镜像池直接忽略）。组装根注入，插件不感知具体建模。
   */
  createRemoteEntityObject(event: EntitySpawnEvent): RemoteEntityLike | null;
  /**
   * 注册一个逐帧系统（复用主调度器）；返回注销函数。
   * 供必须随帧驱动的插件能力（如远端玩家插值渲染）使用。
   */
  addFrameSystem(spec: {
    name: string;
    phase?: SystemPhase;
    priority?: number;
    update(dt: number, t?: number): void;
  }): () => void;
  /** 面板宿主与联机世界实例（core:multiplayer 经 BuiltinDeps 取用，不直取受限令牌） */
  panelHost: PanelHost;
  world: World;
  hotbar: HotbarState;
  /** P5-3：世界种子（附魔 / 耐久豁免确定性哈希的入参） */
  seed: number;
  /** P5-3：附魔台与铁砧的附魔状态（按背包键存，随世界存档） */
  enchanting: EnchantState;
  /** P5-3：core:tools 的手持 / 武器耐久状态；缺省时插件自建（旧测试兼容） */
  toolEquipment?: EquipmentState;
  /** P5-3：core:armor 的盔甲耐久状态；缺省时插件自建（旧测试兼容） */
  armorEquipment?: EquipmentState;
  buzz(ms: number): void;
  parseKey(key: string): Stack;
  syncUseMode(): void;
  markDirty(): void;
  saveNow(): void;
  /** 状态机钩子：死亡时由插件回调组装根切换 mode / 释放指针锁 */
  onDeath(cause: string): void;
}
