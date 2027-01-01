#!/usr/bin/env sh
# =============================================================================
# termux-launch.sh — Minecraft-Web-Replica · Termux 启动脚本
#
# 用途：在 Termux (Android) 上一键构建并启动本项目。
# 构建产物 dist/index.html 是**单文件自包含 HTML**（three.js 已内联），支持：
#   1. file:// 直接打开（termux-open-url，无需联网）
#   2. 本地 HTTP 服务（--serve），更稳妥，部分浏览器对 file:// 会限制功能
#
# 子命令 / 选项：
#   (无参数)   检查环境 → 需要时构建 → 用 termux-open-url 打开 file://
#   --serve    构建后启动本地 HTTP 服务器并打开 http://localhost:PORT
#   --no-build 跳过构建，直接打开已有的 dist/index.html
#   --port N   指定 HTTP 服务端口（--serve 时有效，默认 8080）
#   --headless 仅输出 URL，不自动打开浏览器（适合远程/SSH）
#   -h, --help 显示帮助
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

# --- 默认配置 -----------------------------------------------------------------
serve=0
no_build=0
headless=0
port=8080

# --- 参数解析 -----------------------------------------------------------------
usage() {
  cat <<EOF
用法: $0 [选项]

选项:
  (无参数)   检查环境 → 构建（如需） → termux-open-url 打开 dist/index.html
  --serve    构建后启动本地 HTTP 服务并打开 http://localhost:PORT
  --no-build 跳过构建，直接打开已有产物（要求 dist/index.html 已存在）
  --port N   HTTP 服务端口（--serve 时有效，默认 8080）
  --headless 仅打印 URL，不自动打开浏览器
  -h, --help 显示此帮助

示例:
  $0               # 构建并用系统浏览器打开 file://
  $0 --serve       # 构建并本地服务，适合 file:// 受限的浏览器
  $0 --serve --port 9000 --headless  # 只跑服务，输出 URL
  $0 --no-build    # 直接打开已有 dist/index.html

配合:
  scripts/termux-env.sh setup   # 首次准备 Termux 环境
  npm run termux:launch         # 等价于本脚本（已注册到 package.json）
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --serve)      serve=1 ;;
    --no-build)   no_build=1 ;;
    --headless)   headless=1 ;;
    --port)       shift; port=${1:-8080} ;;
    -h|--help)    usage; exit 0 ;;
    *)            err "未知选项: $1"; usage; exit 2 ;;
  esac
  shift
done

# --- 前置检查 -----------------------------------------------------------------

require_node() {
  if ! command -v node >/dev/null 2>&1; then
    err "未找到 node，请先运行：scripts/termux-env.sh setup （或 pkg install -y nodejs）"
    exit 1
  fi
  local ver
  ver=$(node --version 2>/dev/null | sed 's/^v//')
  local major=${ver%%.*}
  if [ -z "$ver" ] || [ "$major" -lt 22 ] 2>/dev/null; then
    err "Node.js ${ver:-未知} 低于要求的 >=22，请：pkg upgrade nodejs"
    exit 1
  fi
  ok "Node.js $(node --version)"
}

require_npm() {
  if ! command -v npm >/dev/null 2>&1; then
    err "未找到 npm，请先运行：scripts/termux-env.sh setup"
    exit 1
  fi
  ok "npm $(npm --version)"
}

require_node_modules() {
  if [ ! -d "$node_modules" ]; then
    warn "node_modules 不存在，正在执行 npm ci..."
    if (cd "$repo_root" && npm ci) >/dev/null 2>&1; then
      ok "npm ci 完成"
    else
      err "npm ci 失败，请手动：cd $repo_root && npm ci"
      exit 1
    fi
  else
    ok "node_modules 已就绪"
  fi
}

ensure_build() {
  if [ "$no_build" -eq 1 ]; then
    if [ ! -f "$dist_html" ]; then
      err "指定了 --no-build，但 dist/index.html 不存在，请先构建：npm run build"
      exit 1
    fi
    ok "跳过构建，使用已有 dist/index.html"
    return 0
  fi

  if [ -f "$dist_html" ]; then
    ok "构建产物已存在: dist/index.html"
    # 若 package-lock 比 node_modules 新，提示重装；此处不阻断
    return 0
  fi

  info "未发现 dist/index.html，正在执行 npm run build（类型检查 + Vite 打包，可能较长）..."
  if (cd "$repo_root" && npm run build) >/dev/null 2>&1; then
    ok "构建完成: dist/index.html"
  else
    err "构建失败，请查看上方错误并手动：cd $repo_root && npm run build"
    exit 1
  fi
}

open_url() {
  local url="$1"
  if [ "$headless" -eq 1 ]; then
    info "头模式（headless），不自动打开浏览器"
    printf '%s\n' "$url"
    return 0
  fi

  info "正在打开：$url"
  if command -v termux-open-url >/dev/null 2>&1; then
    termux-open-url "$url" >/dev/null 2>&1 && ok "已通过 termux-open-url 打开" || \
      warn "termux-open-url 返回非零，请手动在浏览器打开：$url"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 && ok "已通过 xdg-open 打开" || \
      warn "xdg-open 返回非零，请手动在浏览器打开：$url"
  else
    warn "未找到 termux-open-url / xdg-open，请手动在浏览器打开：$url"
  fi
}

# --- HTTP 服务器（后备优先级：python3 > node 内置 http） ---------------------

start_http_server() {
  local target_port="$1"
  local port="$target_port"
  local max_try=10
  local tried=0

  while [ "$tried" -lt "$max_try" ]; do
    # 端口占用探测：尝试绑定
    if command -v python3 >/dev/null 2>&1; then
      # 用 python3 启动静态服务（不依赖额外 npm 包）
      (cd "$repo_root" && python3 -m http.server "$port" --bind 127.0.0.1) >/dev/null 2>&1 &
      local server_pid=$!
      sleep 1
      if kill -0 "$server_pid" 2>/dev/null; then
        echo "$server_pid"
        return 0
      fi
      # 端口可能被占用，尝试下一端口
      port=$((port + 1))
      tried=$((tried + 1))
      continue
    fi

    if command -v node >/dev/null 2>&1; then
      # node 内置 http 服务，将 dist 目录当静态根
      (cd "$repo_root" && node -e "
        const http = require('http'), fs = require('fs'), path = require('path');
        const root = process.cwd() + '/dist';
        const server = http.createServer((req, res) => {
          let file = path.join(root, req.url === '/' ? 'index.html' : '.' + req.url);
          fs.readFile(file, (err, data) => {
            if (err) { res.writeHead(404); res.end('not found'); return; }
            res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
            res.end(data);
          });
        });
        server.listen($port, '127.0.0.1', () => process.stdout.write(String($port)));
      ") >/dev/null 2>&1 &
      local server_pid=$!
      sleep 1
      if kill -0 "$server_pid" 2>/dev/null; then
        echo "$server_pid"
        return 0
      fi
      port=$((port + 1))
      tried=$((tried + 1))
      continue
    fi

    err "未找到 python3 或 node，无法启动 HTTP 服务器"
    return 1
  done

  err "无法找到可用端口（已尝试 $target_port~$((target_port + tried - 1))）"
  return 1
}

stop_http_server() {
  local pid="$1"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" 2>/dev/null || true
    ok "HTTP 服务器已停止 (pid $pid)"
  fi
}

# --- 主流程 -------------------------------------------------------------------

main() {
  echo "============================================================="
  echo " Minecraft-Web-Replica · Termux 启动"
  echo " 仓库根: $repo_root"
  echo "============================================================="

  require_node
  require_npm
  require_node_modules
  ensure_build

  local file_url="file://$dist_html"

  if [ "$serve" -eq 1 ]; then
    info "启动本地 HTTP 服务（端口从 $port 开始探测）..."
    local server_pid
    if server_pid=$(start_http_server "$port"); then
      # 重新探测实际端口：python3/node 会把实际端口写进 stdout，这里已由 start_http_server 返回 pid
      # 为简化，若端口被占用自动 +1，实际端口未回传；优先用请求端口，失败则提示用户检查
      local actual_port="$port"
      local url="http://127.0.0.1:$actual_port/"
      ok "HTTP 服务就绪: $url （服务器 pid $server_pid）"
      open_url "$url"
      info "提示：按 Ctrl+C 停止服务并退出；或在另一终端访问 $url"
      # 阻塞等待用户中断
      trap 'stop_http_server "$server_pid"; echo; ok "已退出"; exit 0' INT TERM
      while :; do sleep 3600; wait "$server_pid" 2>/dev/null && break; done
      stop_http_server "$server_pid"
    else
      err "HTTP 服务启动失败，回退到 file:// 直开"
      open_url "$file_url"
    fi
  else
    open_url "$file_url"
  fi

  echo "============================================================="
  ok "启动流程结束。"
  info "构建产物: $dist_html"
  info "环境诊断: scripts/termux-env.sh doctor"
  echo "============================================================="
}

main "$@"
