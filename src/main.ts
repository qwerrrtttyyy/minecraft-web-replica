/**
 * 入口：只加载样式并启动装配根。
 *
 * 组装逻辑全部在 `src/bootstrap/`：base（渲染 / 服务）→ launch（存档 / 设置）→
 * world → survival → entities → systems → hud / panels → session → frame。
 */
import './ui/styles.css';
import './ui/vanilla-ui.css';
import './ui/ui-polish.css';
import './ui/ux-flow.css';
import { boot } from './bootstrap/boot';

void boot();
