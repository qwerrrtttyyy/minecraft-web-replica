#!/usr/bin/env sh
# =============================================================================
# termux-launch.sh — Minecraft-Web-Replica · Termux 启动脚本
#
# 用途：在 Termux (Android) 上一键构建并启动本项目。
# 构建产物 dist/index.html 是**单文件自包含 HTML**（three.js 已内联），支持：
#   1. file:// 直接打开（termux-open-url，无需联网）
#   2. 本地 HTTP 服务（--serve / --daemon），更稳妥，部分浏览器对 file:// 会限制功能
#   3. Vite 开发服务器（--dev），适合源码修改后即时预览
#
# 选项：
#   (无参数)   检查环境 → 需要时构建 → termux-open-url 打开 dist/index.html (file://)
#   --serve    前台启动本地 HTTP 服务并打开 http://127.0.0.1:PORT/，Ctrl+C 停止
#   --daemon   后台启动 HTTP 服务（常驻，写 pid 文件），并打开浏览器
#   --bg       与 --daemon 同义
#   --dev      启动 npm run dev 开发服务器（Vite），并打开浏览器
#   --stop     停止后台运行的 HTTP 服务
#   --status   查看后台 HTTP 服务状态
#   --restart  重启后台 HTTP 服务
#   --no-build 跳过构建，直接打开/服务已有产物（要求 dist/index.html 已存在）
#   --build-web 使用 npm run build:web（多文件产物 dist-web/）而非单文件 build
#   --port N   HTTP/开发服务器端口（默认 8080；dev 默认 5173）
#   --headless 仅打印 URL，不自动打开浏览器（适合 SSH / 远程）
#   --wake-lock 游戏时保持屏幕常亮（需 termux-api，--serve/--daemon 时有效）
#   --copy-downloads 构建后将产物复制到 Termux 共享下载目录
#   --qr       尝试显示本地访问二维码（需 qrencode，Termux 可用 termux-api 替代）
#   -h, --help 显示帮助
#
# pid 文件与日志保存在：$HOME/.minecraft-web-replica/
#
# 依赖：node >=22、npm、node_modules、dist/index.html（构建后生成）。
# 环境准备可先运行：scripts/termux-env.sh setup
# =============================================================================

set -u

# --- 颜色输出 -----------------------------------------------------------------
COLOR_RESET='\033[0m'
COLOR_GREEN='\033[32m'
COLOR_YELLOW='\033[33m'
COLOR_BLUE='\033[34m'
COLOR_CYAN='\033[36m'
COLOR_RED='\033[31m'

have_color=1
if [ -t 1 ] 2>/dev/null; then :; else have_color=0; fi

info()  { [ "$have_color" = 1 ] && printf '%b' "${COLOR_BLUE}>>${COLOR_RESET} "; printf '%s\n' "$*"; }
ok()    { [ "$have_color" = 1 ] && printf '%b' "${COLOR_GREEN}✔${COLOR_RESET} "; printf '%s\n' "$*"; }
warn()  { [ "$have_color" = 1 ] && printf '%b' "${COLOR_YELLOW}⚠${COLOR_RESET} "; printf '%s\n' "$*"; }
err()   { [ "$have_color" = 1 ] && printf '%b' "${COLOR_RED}✘${COLOR_RESET} "; printf '%s\n' "$*"; }

# --- 路径 ---------------------------------------------------------------------
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/.." && pwd)
pkg_json="$repo_root/package.json"
node_modules="$repo_root/node_modules"
dist_html="$repo_root/dist/index.html"
dist_web="$repo_root/dist-web"
state_dir="$HOME/.minecraft-web-replica"
pid_file="$state_dir/httpd.pid"
log_file="$state_dir/httpd.log"
log_dir="$state_dir/logs"
env_script="$script_dir/termux-env.sh"

# --- 默认配置 -----------------------------------------------------------------
mode="open"          # open | serve | daemon | dev | stop | status | restart
no_build=0
build_web=0
headless=0
wake_lock=0
copy_downloads=0
show_qr=0
port=8080            # HTTP 服务默认端口
dev_port=5173        # Vite 开发服务器默认端口
fast_build=0         # --fast：跳过类型检查，仅 vite build

# --- 参数解析 -----------------------------------------------------------------
usage() {
  cat <<EOF
用法: $0 [选项]

选项:
  (无参数)   检查环境 → 构建（如需） → termux-open-url 打开 dist/index.html (file://)
  --serve    前台启动本地 HTTP 服务并打开 http://127.0.0.1:PORT/，Ctrl+C 停止
  --daemon   后台启动 HTTP 服务（常驻，写 pid 文件），并打开浏览器
  --bg       与 --daemon 同义
  --dev      启动 npm run dev 开发服务器（Vite），并打开浏览器（--port N）
  --stop     停止后台运行的 HTTP 服务
  --status   查看后台 HTTP 服务状态
  --restart  重启后台 HTTP 服务
  --no-build 跳过构建，直接打开/服务已有产物（要求 dist/index.html 已存在）
  --build-web 使用 npm run build:web（多文件产物 dist-web/）而非单文件 build
  --port N   HTTP/开发服务器端口（默认 8080；dev 默认 5173）
  --headless 仅打印 URL，不自动打开浏览器（适合 SSH / 远程）
  --wake-lock 游戏时保持屏幕常亮（需 termux-api，--serve/--daemon 时有效）
  --copy-downloads 构建后将产物复制到 Termux 共享下载目录
  --qr       尝试显示本地访问二维码（需 qrencode）
  -h, --help 显示此帮助

示例:
  $0                      # 构建并用系统浏览器打开 file://
  $0 --serve              # 构建并本地服务，适合 file:// 受限的浏览器
  $0 --daemon --port 9000 # 后台常驻服务于 9000 端口
  $0 --dev                # 启动 Vite 开发服务器（源码修改即时生效）
  $0 --status             # 查看后台服务是否运行
  $0 --stop               # 停止后台服务
  $0 --copy-downloads     # 构建后复制产物到共享下载目录
  $0 --qr --serve         # 启动服务并显示访问二维码
  $0 --fast               # 跳过类型检查，仅 vite build（更快）

配合:
  scripts/termux-env.sh setup   # 首次准备 Termux 环境
  npm run termux:launch         # 等价于本脚本（已注册到 package.json）
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --serve)      mode="serve" ;;
    --daemon|--bg) mode="daemon" ;;
    --dev)        mode="dev" ;;
    --stop)       mode="stop" ;;
    --status)     mode="status" ;;
    --restart)    mode="restart" ;;
    --no-build)   no_build=1 ;;
    --build-web)  build_web=1 ;;
    --port)       shift; port=${1:-8080}; dev_port="$port" ;;
    --headless)   headless=1 ;;
    --wake-lock)  wake_lock=1 ;;
    --copy-downloads) copy_downloads=1 ;;
    --qr)         show_qr=1 ;;
    --fast)       fast_build=1 ;;
    -h|--help)    usage; exit 0 ;;
    *)            err "未知选项: $1"; usage; exit 2 ;;
  esac
  shift
done

# --- 状态目录 -----------------------------------------------------------------
ensure_state_dir() {
  mkdir -p "$state_dir" >/dev/null 2>&1 || true
}

# --- 基础工具 -----------------------------------------------------------------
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

# 检测 tsgo 是否可用（Termux/Android 上 @typescript/native-preview 可能缺少平台二进制）
tsgo_ok() {
  cmd_exists npx || return 1
  if (cd "$repo_root" && npx tsgo --version) >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

require_node() {
  if ! cmd_exists node; then
    err "未找到 node，请先运行：scripts/termux-env.sh setup （或 pkg install -y nodejs）"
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
    err "未找到 npm，请先运行：scripts/termux-env.sh setup"; exit 1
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

# --- 打开 URL -----------------------------------------------------------------
open_url() {
  local url="$1"
  if [ "$headless" -eq 1 ]; then
    info "头模式（headless），不自动打开浏览器"
    printf '%s\n' "$url"
    return 0
  fi
  info "正在打开：$url"
  if cmd_exists termux-open-url; then
    termux-open-url "$url" >/dev/null 2>&1 && \
      ok "已通过 termux-open-url 打开" || \
      warn "termux-open-url 返回非零，请手动在浏览器打开：$url"
  elif cmd_exists xdg-open; then
    xdg-open "$url" >/dev/null 2>&1 && \
      ok "已通过 xdg-open 打开" || \
      warn "xdg-open 返回非零，请手动在浏览器打开：$url"
  else
    warn "未找到 termux-open-url / xdg-open，请手动在浏览器打开：$url"
  fi
}

# --- 二维码 -------------------------------------------------------------------
show_qr_code() {
  local text="$1"
  if [ "$show_qr" -eq 0 ]; then return 0; fi
  if cmd_exists qrencode; then
    info "本地访问二维码："
    qrencode -t utf8 "$text" 2>/dev/null || warn "qrencode 无法生成二维码"
  elif is_termux && cmd_exists termux-toast; then
    info "二维码工具未安装，如需二维码：pkg install -y qrencode"
    info "访问地址：$text"
  else
    info "访问地址：$text（如需二维码：pkg install -y qrencode）"
  fi
}

# --- 唤醒锁 -------------------------------------------------------------------
apply_wake_lock() {
  if [ "$wake_lock" -eq 1 ]; then
    if is_termux && cmd_exists termux-wake-lock; then
      termux-wake-lock acquire partial >/dev/null 2>&1 && \
        ok "已获取唤醒锁（屏幕将保持常亮）" || \
        warn "获取唤醒锁失败，屏幕可能会自动锁屏"
    else
      warn "--wake-lock 需要 termux-api：pkg install -y termux-api"
    fi
  fi
}

release_wake_lock() {
  if [ "$wake_lock" -eq 1 ] && is_termux && cmd_exists termux-wake-lock; then
    termux-wake-lock release >/dev/null 2>&1 && ok "已释放唤醒锁" || true
  fi
}

# --- 构建（复用 termux-env.sh 的 build 逻辑，保持一致）---------------------
do_build() {
  local build_cmd dist_target
  if [ "$build_web" -eq 1 ]; then
    build_cmd="build:web"; dist_target="$dist_web"
  else
    build_cmd="build"; dist_target="$dist_html"
  fi

  if [ "$no_build" -eq 1 ]; then
    if [ ! -e "$dist_target" ]; then
      err "指定了 --no-build，但产物不存在：$dist_target，请先构建：npm run $build_cmd"
      exit 1
    fi
    ok "跳过构建，使用已有产物: $dist_target"
    return 0
  fi

  # --- 缓存命中判断：产物比全部源码都新，则跳过构建 -------------------------
  local dist_marker="$dist_target"
  if [ "$build_web" -eq 1 ]; then
    dist_marker="$dist_web/index.html"
  fi
  if [ -e "$dist_marker" ]; then
    local src_newer
    src_newer=$(find "$repo_root/src" "$repo_root/vite.config.ts" "$repo_root/package.json" -newer "$dist_marker" 2>/dev/null | head -n1)
    if [ -z "$src_newer" ]; then
      ok "构建产物已是最新，跳过构建: $dist_target"
      return 0
    fi
  fi

  mkdir -p "$log_dir"

  if [ "$fast_build" -eq 1 ]; then
    info "快速模式（--fast）：跳过类型检查，仅执行 Vite 打包..."
    if (cd "$repo_root" && npx vite build) >"$log_dir/mcwr-vite-fast.log" 2>&1; then
      ok "构建完成: $dist_target"
      local size
      size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
      [ -n "$size" ] && info "单文件产物体积：${size} 字节"
      return 0
    else
      err "Vite 打包失败，详情见 $log_dir/mcwr-vite-fast.log"
      exit 1
    fi
  fi

  info "正在执行 npm run $build_cmd（类型检查 + Vite 打包，可能较长）..."
  if (cd "$repo_root" && npm run "$build_cmd") >"$log_dir/mcwr-build.log" 2>&1; then
    ok "构建完成: $dist_target"
    local size
    size=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
    [ -n "$size" ] && info "单文件产物体积：${size} 字节"
    return 0
  fi

  # 构建失败：先尝试 tsgo 回退（Termux/Android 上 @typescript/native-preview 可能缺少平台二进制）
  if ! tsgo_ok 2>/dev/null; then
    warn "检测到 tsgo 不可用（当前平台缺少 @typescript/native-preview 二进制），"
    info "尝试回退到 npx tsc --noEmit（项目 devDependencies 中有 typescript）..."
    if (cd "$repo_root" && npx tsc --noEmit -p tsconfig.json) >"$log_dir/mcwr-tsc.log" 2>&1; then
      ok "tsc 类型检查通过，继续 Vite 打包..."
      if (cd "$repo_root" && npx vite build) >"$log_dir/mcwr-vite.log" 2>&1; then
        ok "构建完成: $dist_target"
        local size2
        size2=$(ls -l "$dist_html" 2>/dev/null | awk '{print $5}')
        [ -n "$size2" ] && info "单文件产物体积：${size2} 字节"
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
  # 自动诊断：运行 typecheck / lint 定位问题
  info "开始自动诊断构建失败原因..."
  echo "--- typecheck ---"
  if (cd "$repo_root" && npm run typecheck) >"$log_dir/mcwr-typecheck.log" 2>&1; then
    ok "typecheck 通过，问题可能在 Vite 打包阶段"
  else
    err "typecheck 失败，详情见 $log_dir/mcwr-typecheck.log（尾部）："
    tail -n 20 "$log_dir/mcwr-typecheck.log" 2>/dev/null
  fi
  echo
  echo "--- lint ---"
  if (cd "$repo_root" && npm run lint) >"$log_dir/mcwr-lint.log" 2>&1; then
    ok "lint 通过"
  else
    err "lint 失败，详情见 $log_dir/mcwr-lint.log（尾部）："
    tail -n 20 "$log_dir/mcwr-lint.log" 2>/dev/null
  fi
  exit 1
}

# --- 发布到共享下载目录 -------------------------------------------------------
do_publish() {
  if [ "$copy_downloads" -eq 0 ]; then return 0; fi
  if ! is_termux; then
    warn "--copy-downloads 仅在 Termux 下可用，已跳过"; return 0
  fi
  if [ ! -d "$HOME/storage" ]; then
    warn "共享存储未就绪，已跳过 --copy-downloads（先运行 termux-setup-storage）"; return 0
  fi
  local target_dir="$HOME/storage/downloads"
  if [ ! -d "$target_dir" ]; then
    warn "下载目录不存在，已跳过 --copy-downloads"; return 0
  fi
  local src target
  if [ "$build_web" -eq 1 ]; then
    # 多文件产物：打包成 tar 复制（简化：只复制 index.html 入口）
    src="$dist_web/index.html"
    [ -f "$src" ] || src="$dist_html"
  else
    src="$dist_html"
  fi
  if [ ! -f "$src" ]; then
    warn "产物不存在，已跳过 --copy-downloads"; return 0
  fi
  target="$target_dir/minecraft-web-replica-$(date +%Y%m%d-%H%M%S).html"
  if cp "$src" "$target" >/dev/null 2>&1; then
    ok "已复制产物到共享下载目录：$target"
  else
    warn "复制到共享下载目录失败（权限或空间不足）"
  fi
}

# --- HTTP 服务器 --------------------------------------------------------------
is_port_free() {
  local p="$1"
  node -e "
    const net = require('net');
    const s = net.createServer();
    s.once('error', () => process.exit(1));
    s.listen($p, '127.0.0.1', () => { s.close(); process.exit(0); });
  " >/dev/null 2>&1
}

start_http_server() {
  local target_port="$1"
  local port="$target_port"
  local max_try=10
  local tried=0

  while [ "$tried" -lt "$max_try" ]; do
    if ! is_port_free "$port"; then
      port=$((port + 1)); tried=$((tried + 1)); continue
    fi

    if cmd_exists python3; then
      (cd "$repo_root" && python3 -m http.server "$port" --bind 127.0.0.1) \
        >>"$log_file" 2>&1 &
      local server_pid=$!
      sleep 1
      if kill -0 "$server_pid" 2>/dev/null; then
        printf '%s %s\n' "$server_pid" "$port"; return 0
      fi
      port=$((port + 1)); tried=$((tried + 1)); continue
    fi

    if cmd_exists node; then
      (cd "$repo_root" && node -e "
        const http = require('http'), fs = require('fs'), path = require('path');
        const root = process.cwd() + '/dist';
        const server = http.createServer((req, res) => {
          let file = path.join(root, req.url === '/' ? 'index.html' : '.' + req.url);
          fs.readFile(file, (err, data) => {
            if (err) { res.writeHead(404); res.end('not found'); return; }
            const ext = path.extname(file).toLowerCase();
            const ct = {'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.wasm':'application/wasm'}[ext] || 'application/octet-stream';
            res.writeHead(200, {'Content-Type': ct});
            res.end(data);
          });
        });
        server.listen($port, '127.0.0.1', () => process.stdout.write(String($port)));
      ") >>"$log_file" 2>&1 &
      local server_pid=$!
      sleep 1
      if kill -0 "$server_pid" 2>/dev/null; then
        printf '%s %s\n' "$server_pid" "$port"; return 0
      fi
      port=$((port + 1)); tried=$((tried + 1)); continue
    fi

    err "未找到 python3 或 node，无法启动 HTTP 服务器"; return 1
  done

  err "无法找到可用端口（已尝试 $target_port~$((target_port + tried - 1))）"; return 1
}

stop_http_server() {
  ensure_state_dir
  if [ ! -f "$pid_file" ]; then
    warn "未找到 pid 文件 ($pid_file)，后台服务可能未运行"; return 0
  fi
  local pid
  pid=$(cat "$pid_file" 2>/dev/null | awk '{print $1}')
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" 2>/dev/null || true
    ok "HTTP 服务器已停止 (pid $pid)"
  else
    warn "pid $pid 不存在，服务可能已停止"
  fi
  release_wake_lock
  rm -f "$pid_file"
}

status_http_server() {
  ensure_state_dir
  if [ ! -f "$pid_file" ]; then
    warn "未找到 pid 文件 ($pid_file)，后台服务未运行"; return 1
  fi
  local pid port
  pid=$(cat "$pid_file" 2>/dev/null | awk '{print $1}')
  port=$(cat "$pid_file" 2>/dev/null | awk '{print $2}')
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    ok "HTTP 服务器运行中 (pid $pid, 端口 $port)"
    if [ -n "$port" ]; then info "访问地址：http://127.0.0.1:$port/"; fi
    return 0
  else
    warn "pid $pid 不存在，服务已停止，清理 pid 文件"; rm -f "$pid_file"; return 1
  fi
}

daemonize_http_server() {
  local target_port="$1"
  ensure_state_dir

  if [ -f "$pid_file" ]; then
    local old_pid
    old_pid=$(cat "$pid_file" 2>/dev/null | awk '{print $1}')
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      warn "检测到已有后台服务 (pid $old_pid)，先行停止"
      kill "$old_pid" >/dev/null 2>&1 || true
      wait "$old_pid" 2>/dev/null || true
    fi
    rm -f "$pid_file"
  fi

  local result
  if ! result=$(start_http_server "$target_port"); then
    err "HTTP 服务启动失败"; return 1
  fi

  local server_pid server_port
  server_pid=$(printf '%s' "$result" | awk '{print $1}')
  server_port=$(printf '%s' "$result" | awk '{print $2}')

  printf '%s %s\n' "$server_pid" "$server_port" > "$pid_file"

  local url="http://127.0.0.1:$server_port/"
  ok "后台 HTTP 服务已启动 (pid $server_pid, 端口 $server_port)"
  info "访问地址：$url"
  info "日志文件：$log_file"
  apply_wake_lock
  open_url "$url"
  show_qr_code "$url"
  info "提示：使用 '$0 --stop' 停止服务，'$0 --status' 查看状态"
}

serve_http_server() {
  local target_port="$1"
  ensure_state_dir

  if [ -f "$pid_file" ]; then
    local old_pid
    old_pid=$(cat "$pid_file" 2>/dev/null | awk '{print $1}')
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      warn "检测到已有后台服务 (pid $old_pid)，先行停止"
      kill "$old_pid" >/dev/null 2>&1 || true
      wait "$old_pid" 2>/dev/null || true
      rm -f "$pid_file"
    fi
  fi

  local result
  if ! result=$(start_http_server "$target_port"); then
    err "HTTP 服务启动失败，回退到 file:// 直开"
    open_url "file://$dist_html"
    show_qr_code "file://$dist_html"
    return 0
  fi

  local server_pid server_port
  server_pid=$(printf '%s' "$result" | awk '{print $1}')
  server_port=$(printf '%s' "$result" | awk '{print $2}')

  local url="http://127.0.0.1:$server_port/"
  ok "HTTP 服务就绪: $url （服务器 pid $server_pid）"
  apply_wake_lock
  open_url "$url"
  show_qr_code "$url"
  info "提示：按 Ctrl+C 停止服务并退出；或在另一终端访问 $url"

  trap 'release_wake_lock; stop_http_server; echo; ok "已退出"; exit 0' INT TERM
  while :; do
    sleep 3600
    wait "$server_pid" 2>/dev/null && break
  done
  release_wake_lock
  stop_http_server
}

# --- 主流程 -------------------------------------------------------------------
main() {
  ensure_state_dir

  case "$mode" in
    stop)
      stop_http_server
      ;;
    status)
      status_http_server
      ;;
    restart)
      stop_http_server >/dev/null 2>&1 || true
      require_node
      require_npm
      require_node_modules
      do_build
      do_publish
      daemonize_http_server "$port"
      ;;
    daemon)
      require_node
      require_npm
      require_node_modules
      do_build
      do_publish
      daemonize_http_server "$port"
      ;;
    serve)
      require_node
      require_npm
      require_node_modules
      do_build
      do_publish
      serve_http_server "$port"
      ;;
    dev)
      echo "============================================================="
      echo " Minecraft-Web-Replica · 开发服务器 (npm run dev)"
      echo "============================================================="
      echo
      require_node
      require_npm
      require_node_modules
      echo
      info "启动 vite 开发服务器于 http://127.0.0.1:${dev_port}/ ..."
      info "按 Ctrl+C 停止开发服务器。"
      echo
      (cd "$repo_root" && npm run dev -- --port "$dev_port" --host 127.0.0.1)
      ;;
    open|*)
      echo "============================================================="
      echo " Minecraft-Web-Replica · Termux 启动"
      echo " 仓库根: $repo_root"
      echo "============================================================="
      require_node
      require_npm
      require_node_modules
      do_build
      do_publish

      local file_url="file://$dist_html"
      open_url "$file_url"
      show_qr_code "$file_url"

      echo "============================================================="
      ok "启动流程结束。"
      info "构建产物: $dist_html"
      info "环境诊断: scripts/termux-env.sh doctor"
      echo "============================================================="
      ;;
  esac
}

main "$@"
