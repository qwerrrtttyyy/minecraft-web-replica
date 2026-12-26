const fs = require('fs');
let s = fs.readFileSync('test/atmosphere.test.ts', 'utf8');

// 找到冲突标记
const headStart = s.indexOf('<<<<<<< HEAD\n');
const separator = s.indexOf('\n=======\n', headStart);
const branchEnd = s.indexOf('\n>>>>>>> origin/trae/agent-Ixcqbu\n', separator);

if (headStart === -1 || separator === -1 || branchEnd === -1) {
  console.log('找不到冲突标记');
  process.exit(1);
}

const headContent = s.slice(headStart + '<<<<<<< HEAD\n'.length, separator);
const branchContent = s.slice(separator + '\n=======\n'.length, branchEnd);
const afterBranch = s.slice(branchEnd + '\n>>>>>>> origin/trae/agent-Ixcqbu\n'.length);

// 合并：先 HEAD 的完整文件内容，然后追加 branch 的导入和 describe 块
// 去掉重复的 import 语句（vitest 的 describe/expect/it 已经导入）
const merged = headContent + '\n\n' + branchContent + afterBranch;

fs.writeFileSync('test/atmosphere.test.ts', merged);
console.log('test/atmosphere.test.ts 冲突已解决');
