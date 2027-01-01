#!/usr/bin/env sh
# =============================================================================
# termux-env.sh — Minecraft-Web-Replica · Termux 环境工具
#
# 用途：在 Termux (Android) 上检查 / 安装 / 诊断 / 准备本项目的运行环境。
# 设计原则：POSIX sh 兼容、无外部依赖（仅使用 termux 自带工具与系统包）、
#         幂等（重复运行安全）、失败时给出可操作的修复指令。
#
# 子命令：
#   doctor   诊断环境（termux / node / npm / git / node_modules / 构建产物 /
#            存储空间 / 内存 / 电池 / 唤醒锁），并给出修复建议
#   setup    安装缺失依赖（nodejs、git、存储权限）并执行 npm ci；
#            --with-browser 可额外安装 chromium；--with-api 可安装 termux-api
#   check    快速探测 node/npm/termux 可用性，适合作为启动前置检查
#   env      输出可被 `eval "$(termux-env.sh env)"` source 的环境变量
#   info     打印详细的运行时与设备信息
#   pkg-install 批量安装 termux 软件包（参数为包名列表）
#   clean    清理构建产物（dist/、dist-web/、test/artifacts/）
#   reset    清理 node_modules 与构建产物，再执行 npm ci + npm run build
#
# 选项：
#   --no-color   关闭 ANSI 颜色输出
#   --json       doctor/check 输出机器可读的 JSON（单行）
#   -h, --help   显示帮助
#
# 路径约定：所有路径基于脚本所在目录的上一级（仓库根），与 CWD 无关。
# =============================================================================

set -u

# --- 颜色输出（Termux / Android 终端多支持 ANSI） ----------------------------
COLOR_RESET='\033[0m'
COLOR_RED='\033[31m'
COLOR_GREEN='\033[32m'
COLOR_YELLOW='\033[33m'
COLOR_BLUE='\033[34m'
COLOR_CYAN='\033[36m'

have_color=1
json_mode=0
if [ -t 1 ] 2>/dev/null; then :; else have_color=0; fi

info()  { [ "$have_color" = 1 ] && printf '%b' "${COLOR_BLUE}>>${COLOR_RESET} "; printf '%s\n' "$*"; }
ok()    { [ "$have_color" = 1 ] && printf '%b' "${COLOR_GREEN}✔${COLOR_RESET} "; printf '%s\n' "$*"; }
warn()  { [ "$have_color" = 1 ] && printf '%b' "${COLOR_YELLOW}⚠${COLOR_RESET} "; printf '%s\n' "$*"; }
err()   { [ "$have_color" = 1 ] && printf '%b' "${COLOR_RED}✘${COLOR_RESET} "; printf '%s\n' "$*"; }

# --- 路径解析（基于脚本位置，与 CWD 无关） -----------------------------------
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/.." && pwd)
pkg_json="$repo_root/package.json"
node_modules="$repo_root/node_modules"
dist_html="$repo_root/dist/index.html"
dist_web="$repo_root/dist-web"

# --- 全局选项解析 -------------------------------------------------------------
with_browser=0
with_api=0

parse_global_opts() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --no-color) have_color=0 ;;
      --json)     json_mode=1 ;;
      --with-browser) with_browser=1 ;;
      --with-api)     with_api=1 ;;
      -h|--help|help) usage; exit 0 ;;
      *) return 1 ;; # 不是全局选项，交给子命令
    esac
    shift
  done
  return 0
}

# --- 帮助 ---------------------------------------------------------------------
usage() {
  cat <<EOF
用法: $0 [--no-color] [--json] <子命令> [选项]

子命令:
  doctor     诊断 Termux 环境是否满足本项目构建/运行要求，并给出修复建议
  setup      安装缺失依赖（nodejs、git、存储权限）并执行 npm ci
             选项：--with-browser（额外安装 chromium）--with-api（安装 termux-api）
  check      快速探测 node/npm/termux 可用性（适合作为启动前置检查）
  env        输出可被 shell source 的环境变量（如 eval "\$($0 env)"）
  info       打印详细的运行时与设备信息
  pkg-install 批量安装 termux 软件包（参数为包名列表）
  clean      清理构建产物（dist/、dist-web/、test/artifacts/）
  reset      清理 node_modules 与构建产物，再执行 npm ci + npm run build

选项:
  --no-color   关闭 ANSI 颜色输出
  --json       doctor/check 输出机器可读的 JSON（单行）
  -h, --help   显示此帮助

示例:
  $0 doctor                  # 诊断当前环境
  $0 setup                   # 首次在 Termux 上准备环境
  $0 setup --with-browser    # 同时安装 chromium，用于浏览器实景验证
  $0 check                   # 仅探测，适合脚本前置
  $0 env                     # 输出环境变量，适合 source 到当前 shell
  $0 reset                   # 彻底重装依赖并重新构建
  $0 pkg-install nodejs git python3  # 批量安装包

更多: README.md「快速开始」、docs/agent/RUNBOOK.md「基线命令」
EOF
}

# --- 工具函数 -----------------------------------------------------------------

is_termux() {
  [ -n "${TERMUX_VERSION:-}" ] || [ -n "${TERMUX_PREFIX:-}" ] || \
    [ -d "/data/data/com.termux" ] 2>/dev/null
}

cmd_exists() {
  command -v "$1" >/dev/null 2>&1
}

# 把版本字符串（如 v26.15.1 或 26.15.1）的主版本号提取出来
version_major() {
  local v="$1"
  v=${v#v}          # 去掉前导 v
  v=${v%%.*}        # 取第一段
  printf '%s' "$v"
}

node_version_ok() {
  if ! cmd_exists node; then return 1; fi
  local ver
  ver=$(node --version 2>/dev/null | sed 's/^v//')
  [ -n "$ver" ] || return 1
  local major
  major=$(version_major "$ver")
  [ "$major" -ge 22 ] 2>/dev/null
}

npm_ci_needed() {
  [ ! -d "$node_modules" ] && return 0
  if [ -f "$repo_root/package-lock.json" ] && \
     [ "$repo_root/package-lock.json" -nt "$node_modules" ]; then
    return 0
  fi
  return 1
}

pkg_install_if_missing() {
  local pkg_name="$1"
  local bin_name="${2:-$1}"
  if cmd_exists "$bin_name"; then
    ok "$pkg_name 已安装 ($bin_name)"
    return 0
  fi
  warn "$pkg_name 未安装，正尝试 pkg 安装..."
  if is_termux && cmd_exists pkg; then
    if pkg install -y "$pkg_name" >/dev/null 2>&1; then
      ok "$pkg_name 安装完成"
      return 0
    fi
  fi
  err "无法自动安装 $pkg_name，请手动：pkg install -y $pkg_name"
  return 1
}

pkg_install_list() {
  local failed=0
  for pkg_name in "$@"; do
    if cmd_exists "$pkg_name"; then
      ok "$pkg_name 已安装"
      continue
    fi
    warn "正在安装 $pkg_name ..."
    if is_termux && cmd_exists pkg; then
      if pkg install -y "$pkg_name" >/dev/null 2>&1; then
        ok "$pkg_name 安装完成"
      else
        err "$pkg_name 安装失败"
        failed=1
      fi
    else
      err "非 Termux 环境或 pkg 不可用，无法安装 $pkg_name"
      failed=1
    fi
  done
  return "$failed"
}

# --- JSON 辅助 ----------------------------------------------------------------
json_str() {
  # 转义为 JSON 字符串
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/\n/\\n/g'
}

json_bool() {
  if [ "$1" = 1 ] || [ "$1" = "true" ]; then printf 'true'; else printf 'false'; fi
}

# --- 子命令: check ------------------------------------------------------------

cmd_check() {
  local termux_ok=0 node_ok=0 npm_ok=0 git_ok=0 modules_ok=0 dist_ok=0

  if [ "$json_mode" -eq 1 ]; then
    is_termux && termux_ok=1
    node_version_ok && node_ok=1
    cmd_exists npm && npm_ok=1
    cmd_exists git && git_ok=1
    [ -d "$node_modules" ] && modules_ok=1
    [ -f "$dist_html" ] && dist_ok=1
    printf '{"termux":%s,"node":%s,"npm":%s,"git":%s,"node_modules":%s,"dist":%s}\n' \
      "$(json_bool "$termux_ok")" "$(json_bool "$node_ok")" \
      "$(json_bool "$npm_ok")" "$(json_bool "$git_ok")" \
      "$(json_bool "$modules_ok")" "$(json_bool "$dist_ok")"
    return 0
  fi

  echo "=== Termux 环境快速探测 ==="
  if is_termux; then
    ok "运行在 Termux (TERMUX_PREFIX=${TERMUX_PREFIX:-未知})"
  else
    warn "未检测到 Termux（此脚本针对 Termux 优化，在其它 Linux 上仍可运行）"
  fi

  if node_version_ok; then
    ok "Node.js $(node --version) 满足 >=22 要求"
  else
    if cmd_exists node; then
      err "Node.js $(node --version 2>/dev/null) 低于要求的 >=22"
    else
      err "未找到 node，请先：pkg install -y nodejs"
    fi
  fi

  if cmd_exists npm; then
    ok "npm $(npm --version) 可用"
  else
    err "未找到 npm，请先：pkg install -y nodejs"
  fi

  if cmd_exists git; then
    ok "git $(git --version | head -n1 | sed 's/git version //') 可用"
  else
    warn "未找到 git，建议：pkg install -y git"
  fi

  if [ -d "$node_modules" ]; then
    ok "node_modules 已存在"
  else
    warn "node_modules 不存在，需运行 npm ci"
  fi

  if [ -f "$dist_html" ]; then
    ok "构建产物已存在: dist/index.html"
  else
    warn "尚未构建，运行 npm run build 后可启动"
  fi
  echo "==========================="
}

# --- 子命令: doctor -----------------------------------------------------------

read_storage_free() {
  # 返回可用空间（KB），失败返回空
  if cmd_exists df; then
    df -k "$repo_root" 2>/dev/null | awk 'NR==2 {print $4}'
  fi
}

read_mem_total() {
  if [ -r /proc/meminfo ]; then
    awk '/^MemTotal:/ {print $2}' /proc/meminfo
  fi
}

read_mem_avail() {
  if [ -r /proc/meminfo ]; then
    awk '/^MemAvailable:/ {print $2}' /proc/meminfo
  fi
}

read_battery() {
  if is_termux && cmd_exists termux-battery; then
    termux-battery 2>/dev/null | sed -n 's/.*"percentage": \([0-9]*\).*/\1/p'
  fi
}

is_wake_lock_held() {
  is_termux && cmd_exists termux-wake-lock && \
    termux-wake-lock 2>/dev/null | grep -q 'acquire\|partial' 2>/dev/null
}

cmd_doctor() {
  local termux_ok=0 node_ok=0 npm_ok=0 git_ok=0 modules_ok=0 dist_ok=0
  local storage_ok=1 mem_ok=1

  if [ "$json_mode" -eq 1 ]; then
    is_termux && termux_ok=1
    node_version_ok && node_ok=1
    cmd_exists npm && npm_ok=1
    cmd_exists git && git_ok=1
    [ -d "$node_modules" ] && modules_ok=1
    [ -f "$dist_html" ] && dist_ok=1
    local storage_free mem_total mem_avail bat_pct
    storage_free=$(read_storage_free)
    mem_total=$(read_mem_total)
    mem_avail=$(read_mem_avail)
    bat_pct=$(read_battery)
    printf '{"termux":%s,"node":%s,"npm":%s,"git":%s,"node_modules":%s,"dist":%s,"storage_free_kb":%s,"mem_total_kb":%s,"mem_avail_kb":%s,"battery_pct":%s}\n' \
      "$(json_bool "$termux_ok")" "$(json_bool "$node_ok")" \
      "$(json_bool "$npm_ok")" "$(json_bool "$git_ok")" \
      "$(json_bool "$modules_ok")" "$(json_bool "$dist_ok")" \
      "${storage_free:-null}" "${mem_total:-null}" "${mem_avail:-null}" "${bat_pct:-null}"
    return 0
  fi

  echo "============================================================="
  echo " Minecraft-Web-Replica · Termux 环境诊断 (doctor)"
  echo " 仓库根: $repo_root"
  echo "============================================================="
  echo

  # 1. Termux 识别
  echo "[1/8] Termux 识别"
  if is_termux; then
    ok "检测到 Termux"
    info "TERMUX_VERSION=${TERMUX_VERSION:-未知}"
    info "TERMUX_PREFIX=${TERMUX_PREFIX:-未知}"
    info "HOME=$HOME"
    termux_ok=1
  else
    err "未检测到 Termux，部分 termux 专属命令（termux-open-url / termux-wake-lock 等）不可用"
  fi
  echo

  # 2. Node.js / npm
  echo "[2/8] Node.js 与 npm"
  if node_version_ok; then
    ok "Node.js $(node --version) >= 22"
    node_ok=1
  else
    if cmd_exists node; then
      err "Node.js $(node --version 2>/dev/null) < 22，本项目 engines.node >=22"
      info "建议：pkg upgrade nodejs  或  在 Termux 里重新安装 nodejs"
    else
      err "未安装 node"
      info "修复：pkg install -y nodejs"
    fi
  fi
  if cmd_exists npm; then
    ok "npm $(npm --version)"
    npm_ok=1
  else
    err "未安装 npm（随 nodejs 一起提供）"
    info "修复：pkg install -y nodejs"
  fi
  echo

  # 3. git
  echo "[3/8] git"
  if cmd_exists git; then
    ok "git 可用"
    git_ok=1
  else
    err "未安装 git"
    info "修复：pkg install -y git"
  fi
  echo

  # 4. 依赖安装状态
  echo "[4/8] node_modules / 依赖"
  if [ -d "$node_modules" ]; then
    ok "node_modules 已存在"
    modules_ok=1
    if npm_ci_needed; then
      warn "package-lock.json 较新，建议重新：npm ci"
    fi
  else
    err "node_modules 不存在"
    info "修复：npm ci"
  fi
  echo

  # 5. 构建产物
  echo "[5/8] 构建产物"
  if [ -f "$dist_html" ]; then
    local size
    size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
    ok "dist/index.html 已存在 (${size:-?} 字节)"
    dist_ok=1
  else
    err "dist/index.html 不存在"
    info "修复：npm run build"
  fi
  echo

  # 6. 存储空间
  echo "[6/8] 存储空间"
  local storage_free
  storage_free=$(read_storage_free)
  if [ -n "$storage_free" ]; then
    local storage_mb=$((storage_free / 1024))
    if [ "$storage_mb" -gt 500 ] 2>/dev/null; then
      ok "可用存储空间约 ${storage_mb} MB"
    else
      warn "可用存储空间仅约 ${storage_mb} MB，构建可能失败"
      storage_ok=0
    fi
  else
    warn "无法读取存储空间"
    storage_ok=0
  fi
  echo

  # 7. 内存
  echo "[7/8] 内存"
  local mem_total mem_avail
  mem_total=$(read_mem_total)
  mem_avail=$(read_mem_avail)
  if [ -n "$mem_total" ] && [ -n "$mem_avail" ]; then
    local total_mb=$((mem_total / 1024))
    local avail_mb=$((mem_avail / 1024))
    if [ "$avail_mb" -gt 512 ] 2>/dev/null; then
      ok "内存可用约 ${avail_mb} MB / 总计 ${total_mb} MB"
    else
      warn "可用内存仅约 ${avail_mb} MB，建议关闭其它应用后再构建"
      mem_ok=0
    fi
  else
    warn "无法读取内存信息"
  fi
  echo

  # 8. 启动手段与电源
  echo "[8/8] 启动手段与电源"
  if cmd_exists termux-open-url; then
    ok "termux-open-url 可用（可直接打开 file:// 或 http://）"
  elif cmd_exists xdg-open; then
    ok "xdg-open 可用"
  else
    warn "未找到 termux-open-url / xdg-open，启动时只能输出 URL 手动打开"
    info "建议：pkg install -y termux-tools"
  fi
  if cmd_exists python3; then
    ok "python3 可用（可作后备静态服务器：python3 -m http.server）"
  else
    warn "未找到 python3，作为 HTTP 服务器的后备受限"
  fi
  if is_termux && cmd_exists termux-wake-lock; then
    ok "termux-wake-lock 可用（可在游戏时保持屏幕常亮）"
  else
    info "未检测到 termux-wake-lock，如需游戏时屏幕常亮，可：pkg install -y termux-api"
  fi
  local bat_pct
  bat_pct=$(read_battery)
  if [ -n "$bat_pct" ]; then
    info "当前电池电量：${bat_pct}%"
    if [ "$bat_pct" -lt 20 ] 2>/dev/null; then
      warn "电量偏低，建议连接电源后再进行构建/运行"
    fi
  fi
  echo

  echo "============================================================="
  ok "诊断完成。如发现缺失项，请运行：$0 setup"
  echo "============================================================="
}

# --- 子命令: setup ------------------------------------------------------------

cmd_setup() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · Termux 环境准备 (setup)"
  echo "============================================================="
  echo

  if ! is_termux; then
    warn "当前不在 Termux 中，setup 的 termux 专属步骤将跳过"
  fi

  # 1. 存储权限
  echo "[1/5] Termux 存储权限"
  if is_termux && cmd_exists termux-setup-storage; then
    if [ -d "$HOME/storage" ]; then
      ok "已授予存储权限 ($HOME/storage)"
    else
      info "正在请求存储权限（termux-setup-storage，可能弹出系统对话框）..."
      termux-setup-storage >/dev/null 2>&1 || true
      sleep 1
      if [ -d "$HOME/storage" ]; then
        ok "存储权限已授予"
      else
        warn "存储权限尚未生效，请手动运行：termux-setup-storage"
      fi
    fi
  else
    info "跳过（非 Termux 或 termux-tools 未安装）"
  fi
  echo

  # 2. 安装系统依赖
  echo "[2/5] 安装系统依赖 (pkg)"
  pkg_install_if_missing nodejs node
  pkg_install_if_missing git git
  if [ "$with_browser" -eq 1 ]; then
    pkg_install_if_missing chromium chromium-browser
  fi
  if [ "$with_api" -eq 1 ]; then
    pkg_install_if_missing termux-api termux-api
  fi
  echo

  # 3. Node 版本再确认
  echo "[3/5] 确认 Node.js >= 22"
  if node_version_ok; then
    ok "Node.js $(node --version) 满足要求"
  else
    err "Node.js 未达标，无法继续"
    info "请在 Termux 里：pkg upgrade nodejs，或重新安装 nodejs"
    exit 1
  fi
  echo

  # 4. npm ci 安装前端依赖
  echo "[4/5] 安装前端依赖 (npm ci)"
  if [ ! -f "$pkg_json" ]; then
    err "未找到 package.json ($pkg_json)，请在仓库根运行此脚本"
    exit 1
  fi
  if npm_ci_needed; then
    info "正在执行 npm ci（首次可能较长，请耐心等待）..."
    if (cd "$repo_root" && npm ci) >/dev/null 2>&1; then
      ok "npm ci 完成"
    else
      err "npm ci 失败，请查看上方错误并手动：cd $repo_root && npm ci"
      exit 1
    fi
  else
    ok "node_modules 已是最新，跳过 npm ci"
  fi
  echo

  # 5. 构建（可选，setup 默认不构建，由 launch 负责）
  echo "[5/5] 构建产物"
  if [ -f "$dist_html" ]; then
    ok "dist/index.html 已存在，跳过构建"
  else
    info "未发现 dist/index.html，如需立即构建请运行：npm run build"
  fi
  echo

  echo "============================================================="
  ok "环境准备完成。接下来可运行：$0 launch  或  npm run termux:launch"
  echo "============================================================="
}

# --- 子命令: env --------------------------------------------------------------

cmd_env() {
  # 输出可被 eval source 的环境变量，方便在当前 shell 中使用
  cat <<EOF
export MINECRAFT_WEB_REPLICA_ROOT="$repo_root"
export MINECRAFT_WEB_REPLICA_DIST="$dist_html"
export MINECRAFT_WEB_REPLICA_NODE_MODULES="$node_modules"
export MINECRAFT_WEB_REPLICA_NODE_VERSION="$(node --version 2>/dev/null || echo unknown)"
EOF
}

# --- 子命令: info -------------------------------------------------------------

cmd_info() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 运行时信息 (info)"
  echo "============================================================="
  echo "仓库根:       $repo_root"
  echo "脚本目录:     $script_dir"
  echo "构建产物:     $dist_html"
  echo "多文件产物:   $dist_web"
  echo "依赖目录:     $node_modules"
  echo "package.json: $pkg_json"
  echo
  echo "--- 设备/运行时 ---"
  if is_termux; then
    echo "Termux 版本:   ${TERMUX_VERSION:-未知}"
    echo "Termux 前缀:   ${TERMUX_PREFIX:-未知}"
  else
    echo "环境:          非 Termux"
  fi
  if cmd_exists node; then echo "Node.js:       $(node --version)"; fi
  if cmd_exists npm;  then echo "npm:           $(npm --version)"; fi
  if cmd_exists git;  then echo "git:           $(git --version | head -n1 | sed 's/git version //')"; fi
  if cmd_exists python3; then echo "python3:       $(python3 --version 2>/dev/null | head -n1)"; fi
  if [ -r /proc/meminfo ]; then
    echo "内存总计:      $(awk '/^MemTotal:/ {print $2}' /proc/meminfo) kB"
    echo "内存可用:      $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) kB"
  fi
  local sf
  sf=$(read_storage_free)
  if [ -n "$sf" ]; then echo "可用存储:      $((sf / 1024)) MB"; fi
  echo "============================================================="
}

# --- 子命令: pkg-install ------------------------------------------------------

cmd_pkg_install() {
  if [ "$#" -eq 0 ]; then
    err "请指定要安装的包名，例如：$0 pkg-install nodejs git python3"
    exit 2
  fi
  if ! is_termux || ! cmd_exists pkg; then
    err "pkg-install 仅在 Termux 且 pkg 可用时可用"
    exit 1
  fi
  pkg_install_list "$@"
}

# --- 子命令: clean ------------------------------------------------------------

cmd_clean() {
  local removed=0
  echo "============================================================="
  echo " Minecraft-Web-Replica · 清理构建产物 (clean)"
  echo "============================================================="
  echo
  for target in "$dist_html" "$dist_web"; do
    if [ -e "$target" ]; then
      if rm -rf "$target" >/dev/null 2>&1; then
        ok "已清理: $target"
        removed=1
      else
        err "清理失败: $target"
      fi
    fi
  done
  if [ -d "$repo_root/test/artifacts" ] && [ -w "$repo_root/test/artifacts" ]; then
    rm -rf "$repo_root/test/artifacts" >/dev/null 2>&1 && \
      ok "已清理: test/artifacts" && removed=1
  fi
  if [ "$removed" -eq 0 ]; then
    info "没有发现需要清理的产物"
  fi
  echo "============================================================="
}

# --- 子命令: reset ------------------------------------------------------------

cmd_reset() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 环境重置 (reset)"
  echo "============================================================="
  echo "此操作将删除 node_modules 与所有构建产物，再执行 npm ci + npm run build。"
  echo "在受限设备（Termux）上此过程可能较长，请耐心等待。"
  echo
  # 清理依赖与产物
  if [ -d "$node_modules" ]; then
    info "正在删除 node_modules ..."
    rm -rf "$node_modules" >/dev/null 2>&1 && ok "node_modules 已删除" || \
      { err "删除 node_modules 失败"; exit 1; }
  fi
  for target in "$dist_html" "$dist_web"; do
    [ -e "$target" ] && rm -rf "$target" >/dev/null 2>&1
  done
  ok "构建产物已清理"
  echo
  # 重装依赖
  echo "正在执行 npm ci ..."
  if (cd "$repo_root" && npm ci) >/dev/null 2>&1; then
    ok "npm ci 完成"
  else
    err "npm ci 失败，请手动：cd $repo_root && npm ci"
    exit 1
  fi
  echo
  # 重新构建
  echo "正在执行 npm run build ..."
  if (cd "$repo_root" && npm run build) >/dev/null 2>&1; then
    ok "构建完成: dist/index.html"
  else
    err "构建失败，请手动：cd $repo_root && npm run build"
    exit 1
  fi
  echo
  echo "============================================================="
  ok "环境重置完成。可运行：$0 launch"
  echo "============================================================="
}

# --- 入口 ---------------------------------------------------------------------

main() {
  # 处理全局选项（仅在子命令之前），其余作为子命令及其参数保留在 "$@"
  while [ $# -gt 0 ]; do
    case "$1" in
      --no-color) have_color=0; json_mode=1; shift ;;
      --json)     json_mode=1; shift ;;
      --with-browser) with_browser=1; shift ;;
      --with-api)     with_api=1; shift ;;
      --)         shift; break ;;
      -h|--help|help) usage; exit 0 ;;
      *)          break ;;
    esac
  done

  if [ $# -eq 0 ]; then
    usage
    exit 0
  fi

  local subcmd="$1"
  shift  # 剩下的 "$@" 即为子命令的参数

  case "$subcmd" in
    doctor)  cmd_doctor "$@" ;;
    setup)   cmd_setup "$@" ;;
    check)   cmd_check "$@" ;;
    env)     cmd_env ;;
    info)    cmd_info ;;
    pkg-install) cmd_pkg_install "$@" ;;
    clean)   cmd_clean ;;
    reset)   cmd_reset ;;
    *)
      err "未知子命令: $subcmd"
      usage
      exit 2
      ;;
  esac
}

main "$@"
