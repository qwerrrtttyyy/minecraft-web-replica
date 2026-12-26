//! Rust 插件 V2 · `wasm:module` 零 import 纯计算模块（确定性矿脉场）。
//!
//! 载体契约：零 import、纯数值导出、确定性（同输入必同输出）。
//! 这是「多语言通用载体」的样板：C / Zig / AssemblyScript 只要按同一组
//! C ABI 导出即可平替本模块，宿主无需感知语言差异。
//!
//! 编译：cargo build --release --target wasm32-unknown-unknown
//! 产物由 scripts/build-rust-plugin-v2.mjs 校验（必须零 import）后内联。
#![no_std]

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// 确定性 2D 整数哈希：纯整数运算，无 std / 无 libm / 零 import。
/// 与 JS 参考实现约定一致，便于跨语言（C / Zig / AssemblyScript）复现。
#[no_mangle]
pub extern "C" fn mc_hash2(x: i32, z: i32, seed: i32) -> i32 {
    let mut h: u32 = (x as u32)
        .wrapping_mul(0x1f1f_1f1f)
        ^ (z as u32).wrapping_mul(0x27d4_eb2d)
        ^ (seed as u32).wrapping_mul(0x9e37_79b9);
    h ^= h >> 15;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    (h & 0x7fff) as i32
}

/// 矿脉判定：给定列坐标与种子，返回该列是否应生成矿脉（0/1）。
/// threshold 越大矿脉越密（mc_hash2 的值域为 0..0x7fff）。
#[no_mangle]
pub extern "C" fn mc_ore_vein(cx: i32, cz: i32, seed: i32, threshold: i32) -> i32 {
    let h = mc_hash2(cx, cz, seed);
    if h < threshold {
        1
    } else {
        0
    }
}

/// 矿脉厚度：1..=8，与 host 载体 `ore_depth` 契约一致，供宿主决定在该列向下堆几格矿石。
#[no_mangle]
pub extern "C" fn mc_ore_depth(cx: i32, cz: i32, seed: i32) -> i32 {
    let h = mc_hash2(cx ^ 0x5a5a, cz ^ 0xa5a5, seed);
    ((h >> 4) & 0x7) + 1
}

/// 载体指纹：固定常量 0x52555354（ASCII "RUST"）。
/// 供构建脚本与测试校验「加载的确实是本 Rust 模块」，而非同名的 C 平替品。
#[no_mangle]
pub extern "C" fn mc_rust_fingerprint() -> i32 {
    0x5255_5354
}
