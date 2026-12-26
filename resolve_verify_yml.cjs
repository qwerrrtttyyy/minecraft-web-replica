const fs = require('fs');
let s = fs.readFileSync('.github/workflows/verify.yml', 'utf8');

const headStart = s.indexOf('<<<<<<< HEAD\n        run: npm run test:logic');
const separator = s.indexOf('\n=======\n', headStart);
const branchEnd = s.indexOf('\n>>>>>>> origin/trae/agent-Ixcqbu\n', separator);

if (headStart === -1 || separator === -1 || branchEnd === -1) {
  console.log('找不到 verify.yml 冲突标记');
  process.exit(1);
}

const headContent = s.slice(headStart + '<<<<<<< HEAD\n'.length, separator);
const branchContent = s.slice(separator + '\n=======\n'.length, branchEnd);
const afterBranch = s.slice(branchEnd + '\n>>>>>>> origin/trae/agent-Ixcqbu\n'.length);

// 合并：包含所有测试命令，去重
// HEAD: ...test:post-fx-logic && test:atmosphere && test:sun-shadows && test:structure...
// branch: ...test:post-fx-logic && test:atmosphere && test:cold-wave...
const merged = `        run: npm run test:logic && npm run test:logic:vitest && npm run test:coverage && npm run test:light && npm run test:mesher && npm run test:mesher-hotspot && npm run test:section && npm run test:services && npm run test:diagnostics && npm run test:perf-services && npm run test:weather && npm run test:atmosphere && npm run test:sun-shadows && npm run test:cold-wave && npm run test:worker-pool && npm run test:unstuck && npm run test:edits && npm run test:save-v3 && npm run test:save-migration && npm run test:mods && npm run test:storage-access && npm run test:atlas-equivalence && npm run test:mesher-16bit && npm run test:id-range && npm run test:registry-namespace && npm run test:content-registries && npm run test:texture-spec && npm run test:retention && npm run test:terrain-system && npm run test:generator-version && npm run test:terrain-cache-key && npm run test:planet && npm run test:experiments3d && npm run test:post-fx-logic && npm run test:structure && npm run test:photo`;

s = s.slice(0, headStart) + merged + afterBranch;
fs.writeFileSync('.github/workflows/verify.yml', s);
console.log('verify.yml 冲突已解决');
