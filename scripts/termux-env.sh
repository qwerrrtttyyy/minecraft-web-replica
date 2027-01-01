#!/usr/bin/env sh
# =============================================================================
# termux-env.sh — Minecraft-Web-Replica · Termux 环境工具
#
# 用途：在 Termux (Android) 上检查 / 安装 / 诊断本项目的运行环境。
# 设计原则：POSIX sh 兼容、无外部依赖（仅使用 termux 自带工具与系统包）、
#         幂等（重复运行安全）、失败时给出可操作的修复指令。
#
# 子命令：
#   doctor  检查环境（termux / node / npm / git / node_modules / 构建产物）
#   setup   安装缺失依赖（pkg install nodejs git、termux-setup-storage、npm ci）
#   check   仅做快速版本/可用性探测（适合在启动脚本前置调用）
#
# 写法约定：所有路径基于脚本所在目录的上一级（仓库根），避免依赖 CWD。
# =============================================================================

set -u

# --- 颜色输出（Termux / Android termux-terminal 多支持 ANSI） ----------------
COLOR_RESET='\033[0m'
COLOR_RED='\033[31m'
COLOR_GREEN='\033[32m'
COLOR_YELLOW='\033[33m'
COLOR_BLUE='\033[34m'
COLOR_CYAN='\033[36m'

have_color=1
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

# --- 帮助 ---------------------------------------------------------------------
usage() {
  cat <<EOF
用法: $0 <子命令> [选项]

子命令:
  doctor   检查 Termux 环境是否满足本项目构建/运行要求，并给出修复建议
  setup    安装缺失依赖（nodejs、git、存储权限）并执行 npm ci
  check    快速探测 node/npm/termux 可用性，适合作为启动前置检查

选项:
  --no-color   关闭 ANSI 颜色输出
  -h, --help   显示此帮助

示例:
  $0 doctor          # 诊断当前环境
  $0 setup           # 首次在 Termux 上准备环境
  $0 check           # 仅探测，适合脚本前置

更多: README.md「快速开始」、docs/agent/RUNBOOK.md「基线命令」
EOF
}

# --- 工具函数 -----------------------------------------------------------------

is_termux() {
  # Termux 会设置 $TERMUX_VERSION 与 $TERMUX_PREFIX
  [ -n "${TERMUX_VERSION:-}" ] || [ -n "${TERMUX_PREFIX:-}" ] || \
    [ -d "/data/data/com.termux" ] 2>/dev/null
}

cmd_exists() {
  command -v "$1" >/dev/null 2>&1
}

node_version_ok() {
  # 需要 Node >= 22（package.json engines.node）
  if ! cmd_exists node; then
    return 1
  fi
  local ver
  ver=$(node --version 2>/dev/null | sed 's/^v//')
  [ -n "$ver" ] || return 1
  local major
  major=${ver%%.*}
  [ "$major" -ge 22 ] 2>/dev/null
}

npm_ci_needed() {
  [ ! -d "$node_modules" ] && return 0
  # package-lock 比 node_modules 新，则建议重装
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

# --- 子命令: check ------------------------------------------------------------

cmd_check() {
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
    ok "构建产物已存在: $dist_html"
  else
    warn "尚未构建，运行 npm run build 后可启动"
  fi
  echo "==========================="
}

# --- 子命令: doctor -----------------------------------------------------------

cmd_doctor() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · Termux 环境诊断 (doctor)"
  echo " 仓库根: $repo_root"
  echo "============================================================="
  echo

  # 1. Termux 识别
  echo "[1/6] Termux 识别"
  if is_termux; then
    ok "检测到 Termux"
    info "TERMUX_VERSION=${TERMUX_VERSION:-未知}"
    info "TERMUX_PREFIX=${TERMUX_PREFIX:-未知}"
    info "HOME=$HOME"
  else
    err "未检测到 Termux，部分 termux 专属命令（termux-open-url 等）不可用"
  fi
  echo

  # 2. Node.js / npm
  echo "[2/6] Node.js 与 npm"
  if node_version_ok; then
    ok "Node.js $(node --version) >= 22"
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
  else
    err "未安装 npm（随 nodejs 一起提供）"
    info "修复：pkg install -y nodejs"
  fi
  echo

  # 3. git
  echo "[3/6] git"
  if cmd_exists git; then
    ok "git 可用"
  else
    err "未安装 git"
    info "修复：pkg install -y git"
  fi
  echo

  # 4. 依赖安装状态
  echo "[4/6] node_modules / 依赖"
  if [ -d "$node_modules" ]; then
    ok "node_modules 已存在"
    if npm_ci_needed; then
      warn "package-lock.json 较新，建议重新：npm ci"
    fi
  else
    err "node_modules 不存在"
    info "修复：npm ci"
  fi
  echo

  # 5. 构建产物
  echo "[5/6] 构建产物"
  if [ -f "$dist_html" ]; then
    size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
    ok "dist/index.html 已存在 (${size:-?} 字节)"
  else
    err "dist/index.html 不存在"
    info "修复：npm run build"
  fi
  echo

  # 6. 启动手段（浏览器 / HTTP 服务）
  echo "[6/6] 启动手段"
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

  # 1. 存储权限（访问共享存储 / 下载目录）
  echo "[1/4] Termux 存储权限"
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

  # 2. 安装 nodejs / git
  echo "[2/4] 安装系统依赖 (pkg)"
  pkg_install_if_missing nodejs node
  pkg_install_if_missing git git
  echo

  # 3. Node 版本再确认
  echo "[3/4] 确认 Node.js >= 22"
  if node_version_ok; then
    ok "Node.js $(node --version) 满足要求"
  else
    err "Node.js 未达标（版本不可用或未安装），无法继续"
    info "请在 Termux 里：pkg upgrade nodejs，或重新安装 nodejs"
    exit 1
  fi
  echo

  # 4. npm ci 安装前端依赖
  echo "[4/4] 安装前端依赖 (npm ci)"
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

  echo "============================================================="
  ok "环境准备完成。接下来可运行：$0 launch  或  npm run termux:launch"
  echo "============================================================="
}

# --- 入口 ---------------------------------------------------------------------

main() {
  if [ "$#" -eq 0 ]; then
    usage
    exit 0
  fi

  subcmd="$1"
  shift || true

  case "$subcmd" in
    doctor) cmd_doctor "$@" ;;
    setup)  cmd_setup "$@" ;;
    check)  cmd_check "$@" ;;
    -h|--help|help) usage ;;
    *)
      err "未知子命令: $subcmd"
      usage
      exit 2
      ;;
  esac
}

main "$@"
