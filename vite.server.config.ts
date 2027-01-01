/**
 * Headless 服务端构建配置（P0）。
 *
 * 与 `npm run build`（单文件浏览器包）分开：这里打 CLI 产物 `dist-server/cli.js`
 * （Node ESM），three 作为依赖 externalize，运行期不新增任何依赖。
 */
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'src/server/cli.ts',
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      output: {
        entryFileNames: 'cli.js',
        format: 'es',
      },
    },
  },
});
