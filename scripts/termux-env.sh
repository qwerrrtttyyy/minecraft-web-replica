#!/usr/bin/env sh
# =============================================================================
# termux-env.sh — Minecraft-Web-Replica · Termux 环境与构建工具
#
# 用途：在 Termux (Android) 上检查 / 安装 / 诊断 / 构建 / 发布本项目。
# 针对 Minecraft-Web-Replica 项目特性优化：
#   - 构建产物为单文件自包含 dist/index.html（three.js 已内联）
#   - 另有多文件产物 dist-web/（npm run build:web，GitHub Pages 部署）
#   - 支持 npm run dev 开发服务器、npm run verify:node 无 GPU 验证
#
# 设计原则：POSIX sh 兼容、无外部依赖、幂等、失败时给出可操作修复指令。
#
# 子命令：
#   doctor   诊断环境（termux / node / npm / git / node_modules / 构建产物 /
#            存储空间 / 内存 / 电池 / 唤醒锁 / git 状态）
#   setup    安装缺失依赖并执行 npm ci（--with-browser / --with-api）
#   check    快速探测可用性（--json 机器可读输出）
#   env      输出可被 source 的环境变量
#   info     打印详细运行时与设备信息
#   pkg-install 批量安装 termux 软件包
#   build    执行 npm run build；失败时自动运行 typecheck/lint 诊断
#   build-web 执行 npm run build:web（多文件 dist-web/）
#   verify   运行 npm run verify:node（适合无 GPU 的 Termux 环境）
#   dev      启动 npm run dev 开发服务器，并打开浏览器（--port）
#   clean    清理构建产物（dist/、dist-web/、test/artifacts/）
#   reset    清理 node_modules + 产物，再 npm ci + npm run build
#   publish  将 dist/index.html 复制到 Termux 共享存储（Download 目录）
#   size     显示构建产物体积
#
# 选项：
#   --no-color   关闭 ANSI 颜色输出
#   --json       doctor/check 输出机器可读的 JSON（单行）
#   --with-browser / --with-api  setup 时额外安装 chromium / termux-api
#   -h, --help   显示帮助
#
# 路径约定：所有路径基于脚本所在目录的上一级（仓库根），与 CWD 无关。
# =============================================================================

set -u

# --- 颜色输出 ----------------------------------------------------------------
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

# --- 路径 --------------------------------------------------------------------
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/.." && pwd)
pkg_json="$repo_root/package.json"
node_modules="$repo_root/node_modules"
dist_html="$repo_root/dist/index.html"
dist_web="$repo_root/dist-web"
downloads_dir="$HOME/storage/downloads"
log_dir="$HOME/.minecraft-web-replica/logs"

# --- 全局选项 ----------------------------------------------------------------
with_browser=0
with_api=0

# --- 工具函数 ----------------------------------------------------------------
is_termux() {
  [ -n "${TERMUX_VERSION:-}" ] || [ -n "${TERMUX_PREFIX:-}" ] || \
    [ -d "/data/data/com.termux" ] 2>/dev/null
}

cmd_exists() {
  command -v "$1" >/dev/null 2>&1
}

version_major() {
  local v="$1"
  v=${v#v}
  v=${v%%.*}
  printf '%s' "$v"
}

node_version_ok() {
  if ! cmd_exists node; then return 1; fi
  local ver major
  ver=$(node --version 2>/dev/null | sed 's/^v//')
  [ -n "$ver" ] || return 1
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

require_node() {
  if ! cmd_exists node; then
    err "未找到 node，请先运行：$0 setup （或 pkg install -y nodejs）"
    exit 1
  fi
  local ver major
  ver=$(node --version 2>/dev/null | sed 's/^v//')
  major=$(version_major "$ver")
  if [ -z "$ver" ] || [ "$major" -lt 22 ] 2>/dev/null; then
    err "Node.js ${ver:-未知} 低于要求的 >=22，请：pkg upgrade nodejs"
    exit 1
  fi
  ok "Node.js $(node --version)"
}

require_npm() {
  if ! cmd_exists npm; then
    err "未找到 npm，请先运行：$0 setup"; exit 1
  fi
  ok "npm $(npm --version)"
}

require_node_modules() {
  if [ ! -d "$node_modules" ]; then
    warn "node_modules 不存在，正在执行 npm ci..."
    if (cd "$repo_root" && npm ci --prefer-offline --no-audit --no-fund) >/dev/null 2>&1; then ok "npm ci 完成"
    else err "npm ci 失败，请手动：cd $repo_root && npm ci"; exit 1; fi
  else ok "node_modules 已就绪"; fi
}

# 检测 tsgo 是否可用（Termux/Android 上 @typescript/native-preview 可能缺少平台二进制）
tsgo_ok() {
  cmd_exists npx || return 1
  if (cd "$repo_root" && npx tsgo --version) >/dev/null 2>&1; then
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

# --- JSON 辅助 ---------------------------------------------------------------
json_str() {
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

  echo "[1/9] Termux 识别"
  if is_termux; then
    ok "检测到 Termux"
    info "TERMUX_VERSION=${TERMUX_VERSION:-未知}"
    info "TERMUX_PREFIX=${TERMUX_PREFIX:-未知}"
    info "HOME=$HOME"
    termux_ok=1
  else
    err "未检测到 Termux，部分 termux 专属命令不可用"
  fi
  echo

  echo "[2/9] Node.js 与 npm"
  if node_version_ok; then
    ok "Node.js $(node --version) >= 22"; node_ok=1
  else
    if cmd_exists node; then
      err "Node.js $(node --version 2>/dev/null) < 22（要求 >=22）"
      info "建议：pkg upgrade nodejs"
    else
      err "未安装 node"
      info "修复：pkg install -y nodejs"
    fi
  fi
  if cmd_exists npm; then ok "npm $(npm --version)"; npm_ok=1
  else err "未安装 npm"; info "修复：pkg install -y nodejs"; fi
  echo

  echo "[3/9] git"
  if cmd_exists git; then ok "git 可用"; git_ok=1
  else err "未安装 git"; info "修复：pkg install -y git"; fi
  echo

  echo "[4/9] node_modules / 依赖"
  if [ -d "$node_modules" ]; then
    ok "node_modules 已存在"; modules_ok=1
    if npm_ci_needed; then
      warn "package-lock.json 较新，建议重新：npm ci"
    fi
  else
    err "node_modules 不存在"; info "修复：npm ci"
  fi
  echo

  echo "[5/9] 构建产物 (单文件 dist/index.html)"
  if [ -f "$dist_html" ]; then
    local size
    size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
    ok "dist/index.html 已存在 (${size:-?} 字节)"; dist_ok=1
  else
    err "dist/index.html 不存在"; info "修复：npm run build"
  fi
  echo

  echo "[6/9] 多文件产物 (dist-web/，GitHub Pages)"
  if [ -d "$dist_web" ]; then
    ok "dist-web/ 已存在"
  else
    info "dist-web/ 不存在（非必须，如需 Pages 部署运行 npm run build:web）"
  fi
  echo

  echo "[7/9] 存储空间"
  local storage_free
  storage_free=$(read_storage_free)
  if [ -n "$storage_free" ]; then
    local storage_mb=$((storage_free / 1024))
    if [ "$storage_mb" -gt 500 ] 2>/dev/null; then
      ok "可用存储空间约 ${storage_mb} MB"
    else
      warn "可用存储空间仅约 ${storage_mb} MB，构建可能失败"; storage_ok=0
    fi
  else
    warn "无法读取存储空间"; storage_ok=0
  fi
  echo

  echo "[8/9] 内存"
  local mem_total mem_avail
  mem_total=$(read_mem_total)
  mem_avail=$(read_mem_avail)
  if [ -n "$mem_total" ] && [ -n "$mem_avail" ]; then
    local total_mb=$((mem_total / 1024))
    local avail_mb=$((mem_avail / 1024))
    if [ "$avail_mb" -gt 512 ] 2>/dev/null; then
      ok "内存可用约 ${avail_mb} MB / 总计 ${total_mb} MB"
    else
      warn "可用内存仅约 ${avail_mb} MB，建议关闭其它应用"; mem_ok=0
    fi
  else
    warn "无法读取内存信息"
  fi
  echo

  echo "[9/9] 启动手段、电源与 git 状态"
  if cmd_exists termux-open-url; then ok "termux-open-url 可用"
  elif cmd_exists xdg-open; then ok "xdg-open 可用"
  else warn "未找到 termux-open-url / xdg-open"; info "建议：pkg install -y termux-tools"; fi
  if cmd_exists python3; then ok "python3 可用（后备静态服务器）"
  else warn "未找到 python3"; fi
  if is_termux && cmd_exists termux-wake-lock; then ok "termux-wake-lock 可用（屏幕常亮）"
  else info "如需游戏时屏幕常亮：pkg install -y termux-api"; fi
  local bat_pct
  bat_pct=$(read_battery)
  if [ -n "$bat_pct" ]; then
    info "当前电池电量：${bat_pct}%"
    if [ "$bat_pct" -lt 20 ] 2>/dev/null; then warn "电量偏低，建议连接电源"; fi
  fi
  echo "--- git ---"
  if cmd_exists git && [ -d "$repo_root/.git" ]; then
    local branch dirty
    branch=$(cd "$repo_root" && git branch --show-current 2>/dev/null)
    info "当前分支：${branch:-未知}"
    if [ -n "$(cd "$repo_root" && git status --porcelain 2>/dev/null)" ]; then
      warn "工作树有未提交更改（git status --porcelain 非空）"
    else
      ok "工作树干净"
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
    warn "当前不在 Termux 中，termux 专属步骤将跳过"
  fi

  echo "[1/5] Termux 存储权限"
  if is_termux && cmd_exists termux-setup-storage; then
    if [ -d "$HOME/storage" ]; then
      ok "已授予存储权限 ($HOME/storage)"
    else
      info "正在请求存储权限（termux-setup-storage，可能弹出系统对话框）..."
      termux-setup-storage >/dev/null 2>&1 || true
      sleep 1
      if [ -d "$HOME/storage" ]; then ok "存储权限已授予"
      else warn "存储权限尚未生效，请手动：termux-setup-storage"; fi
    fi
  else
    info "跳过（非 Termux 或 termux-tools 未安装）"
  fi
  echo

  echo "[2/5] 安装系统依赖 (pkg)"
  pkg_install_if_missing nodejs node
  pkg_install_if_missing git git
  if [ "$with_browser" -eq 1 ]; then pkg_install_if_missing chromium chromium-browser; fi
  if [ "$with_api" -eq 1 ]; then pkg_install_if_missing termux-api termux-api; fi
  echo

  echo "[3/5] 确认 Node.js >= 22"
  if node_version_ok; then ok "Node.js $(node --version) 满足要求"
  else err "Node.js 未达标，无法继续"; info "请：pkg upgrade nodejs"; exit 1; fi
  echo

  echo "[4/5] 安装前端依赖 (npm ci)"
  if [ ! -f "$pkg_json" ]; then
    err "未找到 package.json ($pkg_json)"; exit 1
  fi
  if npm_ci_needed; then
    info "正在执行 npm ci（首次可能较长）..."
    if (cd "$repo_root" && npm ci --prefer-offline --no-audit --no-fund) >/dev/null 2>&1; then ok "npm ci 完成"
    else err "npm ci 失败"; info "手动：cd $repo_root && npm ci"; exit 1; fi
  else ok "node_modules 已是最新，跳过 npm ci"; fi
  echo

  echo "[5/5] 构建产物"
  if [ -f "$dist_html" ]; then ok "dist/index.html 已存在，跳过构建"
  else info "未发现 dist/index.html，如需立即构建请运行：npm run build"; fi
  echo

  echo "============================================================="
  ok "环境准备完成。接下来可运行：$0 launch 或 npm run termux:launch"
  echo "============================================================="
}

# --- 子命令: env --------------------------------------------------------------
cmd_env() {
  cat <<EOF
export MINECRAFT_WEB_REPLICA_ROOT="$repo_root"
export MINECRAFT_WEB_REPLICA_DIST="$dist_html"
export MINECRAFT_WEB_REPLICA_DIST_WEB="$dist_web"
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
  echo "单文件产物:   $dist_html"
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
  if [ $# -eq 0 ]; then
    err "请指定要安装的包名，例如：$0 pkg-install nodejs git python3"
    exit 2
  fi
  if ! is_termux || ! cmd_exists pkg; then
    err "pkg-install 仅在 Termux 且 pkg 可用时可用"; exit 1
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
      if rm -rf "$target" >/dev/null 2>&1; then ok "已清理: $target"; removed=1
      else err "清理失败: $target"; fi
    fi
  done
  if [ -d "$repo_root/test/artifacts" ] && [ -w "$repo_root/test/artifacts" ]; then
    rm -rf "$repo_root/test/artifacts" >/dev/null 2>&1 && ok "已清理: test/artifacts" && removed=1
  fi
  if [ "$removed" -eq 0 ]; then info "没有发现需要清理的产物"; fi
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
  if [ -d "$node_modules" ]; then
    info "正在删除 node_modules ..."
    rm -rf "$node_modules" >/dev/null 2>&1 && ok "node_modules 已删除" || { err "删除 node_modules 失败"; exit 1; }
  fi
  for target in "$dist_html" "$dist_web"; do [ -e "$target" ] && rm -rf "$target" >/dev/null 2>&1; done
  ok "构建产物已清理"
  echo
  echo "正在执行 npm ci ..."
  if (cd "$repo_root" && npm ci --prefer-offline --no-audit --no-fund) >/dev/null 2>&1; then ok "npm ci 完成"
  else err "npm ci 失败"; info "手动：cd $repo_root && npm ci"; exit 1; fi
  echo
  echo "正在执行 npm run build ..."
  if (cd "$repo_root" && npm run build) >/dev/null 2>&1; then ok "构建完成: dist/index.html"
  else err "构建失败"; info "手动：cd $repo_root && npm run build"; exit 1; fi
  echo
  echo "============================================================="
  ok "环境重置完成。可运行：$0 launch"
  echo "============================================================="
}

# --- 子命令: build (项目特定：构建失败自动诊断) -------------------------------
run_diagnose_build_failure() {
  info "构建失败，开始自动诊断..."
  echo "--- 运行 typecheck ---"
  if (cd "$repo_root" && npm run typecheck) >"$log_dir/mcwr-typecheck.log" 2>&1; then
    ok "typecheck 通过，问题可能在 Vite 打包阶段"
  else
    err "typecheck 失败，详情见 $log_dir/mcwr-typecheck.log（尾部）："
    tail -n 20 "$log_dir/mcwr-typecheck.log" 2>/dev/null
  fi
  echo
  echo "--- 运行 lint ---"
  if (cd "$repo_root" && npm run lint) >"$log_dir/mcwr-lint.log" 2>&1; then
    ok "lint 通过"
  else
    err "lint 失败，详情见 $log_dir/mcwr-lint.log（尾部）："
    tail -n 20 "$log_dir/mcwr-lint.log" 2>/dev/null
  fi
}

cmd_build() {
  local fast=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --fast) fast=1 ;;
      *) err "未知选项: $1"; exit 2 ;;
    esac
    shift
  done

  echo "============================================================="
  echo " Minecraft-Web-Replica · 构建 (npm run build)"
  echo "============================================================="
  echo
  require_node
  require_npm
  require_node_modules
  mkdir -p "$log_dir"
  echo

  # --- 缓存命中判断：产物比全部源码都新，则跳过构建 -------------------------
  if [ -f "$dist_html" ]; then
    local src_newer
    src_newer=$(find "$repo_root/src" "$repo_root/vite.config.ts" "$repo_root/package.json" -newer "$dist_html" 2>/dev/null | head -n1)
    if [ -z "$src_newer" ]; then
      ok "构建产物已是最新，跳过构建: dist/index.html"
      local size
      size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
      info "产物体积：${size:-?} 字节"
      echo "============================================================="
      return 0
    fi
  fi

  if [ "$fast" -eq 1 ]; then
    info "快速模式（--fast）：跳过类型检查，仅执行 Vite 打包..."
    if (cd "$repo_root" && npx vite build) >"$log_dir/mcwr-vite-fast.log" 2>&1; then
      ok "构建完成: dist/index.html"
      local size
      size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
      info "产物体积：${size:-?} 字节"
      echo "============================================================="
      return 0
    else
      err "Vite 打包失败，详情见 $log_dir/mcwr-vite-fast.log"
      exit 1
    fi
  fi

  info "正在执行 npm run build（类型检查 + Vite 打包，可能较长）..."
  if (cd "$repo_root" && npm run build) >"$log_dir/mcwr-build.log" 2>&1; then
    ok "构建完成: dist/index.html"
    local size
    size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
    info "产物体积：${size:-?} 字节"
    echo "============================================================="
    return 0
  fi

  # 构建失败：先尝试 tsgo 回退（Termux/Android 上 @typescript/native-preview 可能缺少平台二进制）
  if ! tsgo_ok; then
    warn "检测到 tsgo 不可用（当前平台缺少 @typescript/native-preview 二进制），"
    info "尝试回退到 npx tsc --noEmit（项目 devDependencies 中有 typescript）..."
    if (cd "$repo_root" && npx tsc --noEmit -p tsconfig.json) >"$log_dir/mcwr-tsc.log" 2>&1; then
      ok "tsc 类型检查通过，继续 Vite 打包..."
      if (cd "$repo_root" && npx vite build) >"$log_dir/mcwr-vite.log" 2>&1; then
        ok "构建完成: dist/index.html"
        local size2
        size2=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
        info "产物体积：${size2:-?} 字节"
        echo "============================================================="
        return 0
      else
        err "Vite 打包失败，详情见 $log_dir/mcwr-vite.log"
        exit 1
      fi
    else
      err "tsc 类型检查也失败，详情见 $log_dir/mcwr-tsc.log（尾部）："
      tail -n 20 "$log_dir/mcwr-tsc.log" 2>/dev/null
    fi
  fi

  err "构建失败，详情见 $log_dir/mcwr-build.log"
  run_diagnose_build_failure
  exit 1
}

# --- 子命令: build-web --------------------------------------------------------
cmd_build_web() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 构建多文件产物 (npm run build:web)"
  echo "============================================================="
  echo
  require_node
  require_npm
  require_node_modules
  mkdir -p "$log_dir"
  echo

  # --- 缓存命中判断 -----------------------------------------------------------
  if [ -d "$dist_web" ] && [ -f "$dist_web/index.html" ]; then
    local src_newer
    src_newer=$(find "$repo_root/src" "$repo_root/vite.config.ts" "$repo_root/package.json" -newer "$dist_web/index.html" 2>/dev/null | head -n1)
    if [ -z "$src_newer" ]; then
      ok "多文件产物已是最新，跳过构建: dist-web/"
      echo "============================================================="
      return 0
    fi
  fi

  info "正在执行 npm run build:web（产物：dist-web/，适合 GitHub Pages）..."
  if (cd "$repo_root" && npm run build:web) >"$log_dir/mcwr-build-web.log" 2>&1; then
    ok "构建完成: dist-web/"
  else
    err "构建失败，详情见 $log_dir/mcwr-build-web.log"
    exit 1
  fi
  echo "============================================================="
}

# --- 子命令: verify (项目特定：无 GPU 验证) ----------------------------------
cmd_verify() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 验证 (npm run verify:node)"
  echo "============================================================="
  echo "跳过浏览器实景，适合无 GPU 的 Termux 环境。"
  echo
  require_node
  require_npm
  require_node_modules
  echo
  info "正在执行 npm run verify:node（可能较长）..."
  if (cd "$repo_root" && npm run verify:node) >"$log_dir/mcwr-verify.log" 2>&1; then
    ok "verify:node 全绿"
  else
    err "verify:node 失败，详情见 /tmp/mcwr-verify.log"
    exit 1
  fi
  echo "============================================================="
}

# --- 子命令: dev (项目特定：开发服务器) --------------------------------------
cmd_dev() {
  local dev_port=5173
  while [ $# -gt 0 ]; do
    case "$1" in
      --port) shift; dev_port=${1:-5173} ;;
      *) err "未知选项: $1"; exit 2 ;;
    esac
    shift
  done

  echo "============================================================="
  echo " Minecraft-Web-Replica · 开发服务器 (npm run dev)"
  echo "============================================================="
  echo
  require_node
  require_npm
  require_node_modules
  echo
  info "启动 vite 开发服务器于 http://localhost:${dev_port}/ ..."
  info "按 Ctrl+C 停止开发服务器。"
  echo
  # Vite 默认 5173，若被占用会自动 +1；这里直接交给 vite 处理
  (cd "$repo_root" && npm run dev -- --port "$dev_port" --host 127.0.0.1)
}

# --- 子命令: publish (发布到共享存储) ----------------------------------------
cmd_publish() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 发布构建产物到共享存储 (publish)"
  echo "============================================================="
  echo
  if ! is_termux; then
    err "publish 仅在 Termux 下可用（需要共享存储）"; exit 1
  fi
  if ! cmd_exists termux-setup-storage; then
    err "termux-tools 未安装，无法访问共享存储"; info "修复：pkg install -y termux-tools"; exit 1
  fi
  if [ ! -d "$HOME/storage" ]; then
    info "正在请求存储权限..."; termux-setup-storage >/dev/null 2>&1 || true; sleep 1
  fi
  if [ ! -d "$downloads_dir" ]; then
    err "共享存储 Download 目录不存在，请先运行：termux-setup-storage"; exit 1
  fi
  if [ ! -f "$dist_html" ]; then
    err "dist/index.html 不存在，请先构建：npm run build"; exit 1
  fi
  local target="$downloads_dir/minecraft-web-replica-$(date +%Y%m%d-%H%M%S).html"
  if cp "$dist_html" "$target" >/dev/null 2>&1; then
    ok "已复制到共享存储：$target"
    info "可在 Android 文件管理器或其他设备上打开此文件"
    if cmd_exists termux-open-url; then
      info "如需立即在本设备浏览器打开：termux-open-url file://$target"
    fi
  else
    err "复制失败"; exit 1
  fi
  echo "============================================================="
}

# --- 子命令: size -------------------------------------------------------------
cmd_size() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · 构建产物体积 (size)"
  echo "============================================================="
  echo
  local total=0
  for target in "$dist_html" "$dist_web"; do
    if [ -e "$target" ]; then
      local sz
      if [ -f "$target" ]; then
        sz=$(ls -l "$target" 2>/dev/null | awk '{print $5}')
        echo "dist/index.html: ${sz:-?} 字节"
      else
        sz=$(du -sb "$target" 2>/dev/null | awk '{print $1}')
        echo "dist-web/: ${sz:-?} 字节"
      fi
      total=$((total + sz))
    fi
  done
  if [ "$total" -gt 0 ] 2>/dev/null; then
    echo "-----------------------------"
    echo "合计: ${total} 字节 ($((total / 1024)) KB)"
  else
    warn "没有发现构建产物"
  fi
  echo "============================================================="
}

# --- 入口 --------------------------------------------------------------------
main() {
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

  if [ $# -eq 0 ]; then usage; exit 0; fi

  local subcmd="$1"; shift

  case "$subcmd" in
    doctor)    cmd_doctor "$@" ;;
    setup)     cmd_setup "$@" ;;
    check)     cmd_check "$@" ;;
    env)       cmd_env ;;
    info)      cmd_info ;;
    pkg-install) cmd_pkg_install "$@" ;;
    clean)     cmd_clean ;;
    reset)     cmd_reset ;;
    build)     cmd_build "$@" ;;
    build-web) cmd_build_web ;;
    verify)    cmd_verify ;;
    dev)       cmd_dev "$@" ;;
    publish)   cmd_publish ;;
    size)      cmd_size ;;
    *)
      err "未知子命令: $subcmd"; usage; exit 2 ;;
  esac
}

usage() {
  cat <<EOF
用法: $0 [--no-color] [--json] <子命令> [选项]

子命令:
  doctor     诊断 Termux 环境（含 git 状态、存储、内存、电池、唤醒锁）
  setup      安装缺失依赖并执行 npm ci（--with-browser / --with-api）
  check      快速探测可用性（--json 机器可读输出）
  env        输出可被 shell source 的环境变量
  info       打印详细运行时与设备信息
  pkg-install 批量安装 termux 软件包（参数为包名列表）
  build      执行 npm run build；失败时自动运行 typecheck/lint 诊断（--fast 跳过类型检查，仅 vite build）
  build-web  执行 npm run build:web（多文件 dist-web/，适合 GitHub Pages）
  verify     运行 npm run verify:node（适合无 GPU 的 Termux 环境）
  dev        启动 npm run dev 开发服务器，并打开浏览器（--port N）
  clean      清理构建产物（dist/、dist-web/、test/artifacts/）
  reset      清理 node_modules + 产物，再 npm ci + npm run build
  publish    将 dist/index.html 复制到 Termux 共享存储（Download 目录）
  size       显示构建产物体积

选项:
  --no-color   关闭 ANSI 颜色输出
  --json       doctor/check 输出机器可读的 JSON（单行）
  --with-browser  setup 时额外安装 chromium
  --with-api     setup 时额外安装 termux-api
  -h, --help   显示此帮助

示例:
  $0 doctor                  # 诊断当前环境
  $0 setup                   # 首次准备 Termux 环境
  $0 build                   # 构建单文件 dist/index.html
  $0 verify                  # 运行无 GPU 验证
  $0 dev                     # 启动开发服务器
  $0 publish                 # 发布产物到共享下载目录
  $0 size                    # 查看产物体积

更多: README.md「快速开始」、docs/agent/RUNBOOK.md「基线命令」
EOF
}

main "$@"
