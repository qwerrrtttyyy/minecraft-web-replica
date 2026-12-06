//! Rust 插件 V2 · `wasm:host` 宿主导入插件（世界生成矿脉扩展）。
//!
//! 载体契约（对齐 native/host_plugin_fixture.c，见 carriers/hostABI.ts）：
//!  - 导出：`mc_plugin_abi` / `mc_scratch_ptr` / `mc_scratch_size` / `_start` /
//!    `mc_hook(kind, a, b, c, d)` / `_dispose`；
//!  - 导入：仅白名单 `env.*`（mc_log / mc_ext_register / mc_world_set / mc_rand /
//!    mc_storage_set），由 .cargo/config.toml 的 `--import-undefined` 落成 WASM import；
//!  - `mc_hook` 的四个载荷参数是 **f64**（payloadNumbers 数值通道），整数坐标需显式转换。
//!
//! 功能：订阅 `worldgen:column`，按确定性矿脉场在生成期放矿石方块，
//! 验证「Rust → WASM → 插件 V2 → worldgen 扩展点 → world:write」端到端链路。
//!
//! 已知语义差异（B 路线约束，刻意不改宿主）：`mc_world_set` 走
//! `scope.world.setBlock`，生成期写入可能记入存档差分；与 JS 侧 `payload.set`
//! 直改列缓冲不等价。详见 docs/RUST_PLUGIN_V2.md。
#![no_std]

use core::sync::atomic::{AtomicI32, Ordering};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

// ---- 宿主导入（白名单 env.*）----
extern "C" {
    #[link_name = "mc_log"]
    fn mc_log(ptr: i32, len: i32);
    #[link_name = "mc_ext_register"]
    fn mc_ext_register(ptr: i32, len: i32) -> i32;
    #[link_name = "mc_world_set"]
    fn mc_world_set(x: i32, y: i32, z: i32, id: i32) -> i32;
    #[link_name = "mc_rand"]
    fn mc_rand() -> f64;
    #[link_name = "mc_storage_set"]
    fn mc_storage_set(kp: i32, kl: i32, vp: i32, vl: i32);
}

// ---- 数据段字符串常量（其地址即线性内存中的合法 ptr）----
static S_INIT: &[u8] = b"rust-v2-host:init";
static S_WORLDGEN: &[u8] = b"worldgen:column";
static S_VEINS: &[u8] = b"veins";

// ---- 矿脉参数（与 calc 模块同一套确定性约定）----
const SEED: i32 = 2026;
const THRESHOLD: i32 = 8000; // mc_hash2 值域 0..0x7fff，约 24% 的列出矿
const ORE_SILVER: i32 = 178;
const ORE_TIN: i32 = 179;
const ORE_AMETHYST: i32 = 180;

static KIND: AtomicI32 = AtomicI32::new(-1);
static VEINS: AtomicI32 = AtomicI32::new(0);

// scratch：与 C fixture 相同的 4096 字节私有缓冲，供 mc_storage_set 传值。
static mut SCRATCH: [u8; 4096] = [0; 4096];

// ---- 确定性哈希（与 calc 模块 mc_hash2 同算法，跨语言可复现）----

fn hash2(x: i32, z: i32, seed: i32) -> i32 {
    let mut h: u32 = (x as u32)
        .wrapping_mul(0x1f1f_1f1f)
        ^ (z as u32).wrapping_mul(0x27d4_eb2d)
        ^ (seed as u32).wrapping_mul(0x9e37_79b9);
    h ^= h >> 15;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    (h & 0x7fff) as i32
}

/// 矿脉判定：hash < threshold 视为出矿。
fn ore_vein(cx: i32, cz: i32, seed: i32, threshold: i32) -> bool {
    hash2(cx, cz, seed) < threshold
}

/// 矿脉厚度 1..=8。
fn ore_depth(cx: i32, cz: i32, seed: i32) -> i32 {
    ((hash2(cx ^ 0x5a5a, cz ^ 0xa5a5, seed) >> 4) & 0x7) + 1
}

/// 矿种：银 / 锡 / 紫水晶矿石。
fn pick_ore(cx: i32, cz: i32) -> i32 {
    match hash2(cx ^ 0x1234, cz ^ 0x5678, SEED) & 0x3 {
        0 => ORE_SILVER,
        1 => ORE_TIN,
        _ => ORE_AMETHYST,
    }
}

// ---- scratch itoa（非负计数，写入缓冲尾部）----

fn write_count(v: i32) {
    let mut buf = [0u8; 16];
    let mut n = 0usize;
    let mut x = v as u32;
    if x == 0 {
        buf[0] = b'0';
        n = 1;
    } else {
        while x > 0 {
            buf[n] = b'0' + (x % 10) as u8;
            x /= 10;
            n += 1;
        }
        buf[..n].reverse();
    }
    // 区内下标写入 scratch 尾部，传给宿主时换成绝对地址
    let offset = (4096 - 64) as isize;
    let base = core::ptr::addr_of_mut!(SCRATCH) as *mut u8;
    unsafe {
        for (i, b) in buf[..n].iter().enumerate() {
            *base.add(offset as usize + i) = *b;
        }
        mc_storage_set(
            S_VEINS.as_ptr() as i32,
            S_VEINS.len() as i32,
            base as i32 + offset as i32,
            n as i32,
        );
    }
}

// ---- 载体导出 ----

#[no_mangle]
pub extern "C" fn mc_plugin_abi() -> i32 {
    1
}

#[no_mangle]
pub extern "C" fn mc_scratch_ptr() -> i32 {
    core::ptr::addr_of_mut!(SCRATCH) as i32
}

#[no_mangle]
pub extern "C" fn mc_scratch_size() -> i32 {
    4096
}

#[no_mangle]
pub extern "C" fn _start() {
    unsafe {
        mc_log(S_INIT.as_ptr() as i32, S_INIT.len() as i32);
        KIND.store(
            mc_ext_register(S_WORLDGEN.as_ptr() as i32, S_WORLDGEN.len() as i32),
            Ordering::Relaxed,
        );
    }
}

/// 扩展点回调。worldgen:column 的数值通道：a = cx，b = cz。
#[no_mangle]
pub extern "C" fn mc_hook(kind: i32, a: f64, b: f64, _c: f64, _d: f64) {
    let k = KIND.load(Ordering::Relaxed);
    if kind == k && k >= 0 {
        let cx = a as i32;
        let cz = b as i32;
        if ore_vein(cx, cz, SEED, THRESHOLD) {
            // chunk 内确定性偏移，避免所有矿脉堆在列原点；mc_world_set 要世界方块坐标。
            let lx = (hash2(cx, cz, SEED ^ 0x1111) & 0x0f) as i32;
            let lz = (hash2(cx, cz, SEED ^ 0x2222) & 0x0f) as i32;
            let wx = cx * 16 + lx;
            let wz = cz * 16 + lz;
            let depth = ore_depth(cx, cz, SEED);
            let ore = pick_ore(cx, cz);
            // 埋深 24..31，向下叠 depth 格矿石（世界坐标，生成期走 payload.set，不记存档差分）
            let base_y = 24 + (hash2(cx, cz, SEED ^ 0x3c3c) & 0x7);
            for i in 0..depth {
                unsafe { mc_world_set(wx, base_y - i, wz, ore) };
            }
            write_count(VEINS.fetch_add(1, Ordering::Relaxed) + 1);
        }
    }
    // 走一次确定性 PRNG，验证宿主播种路径（结果仅用于防止被优化掉）
    let r = unsafe { mc_rand() };
    if r < 0.0 {
        unsafe { mc_log(S_INIT.as_ptr() as i32, S_INIT.len() as i32) };
    }
}

#[no_mangle]
pub extern "C" fn _dispose() {
    VEINS.store(0, Ordering::Relaxed);
    KIND.store(-1, Ordering::Relaxed);
}
