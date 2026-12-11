/** 让 Node 原生 ESM 解析项目里「不带扩展名的相对 TS import」（仅实验用，不进构建）。 */
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(?:ts|js|mjs|cjs|json)$/i.test(specifier)) {
    try {
      return await nextResolve(`${specifier}.ts`, context);
    } catch {
      /* 回退默认解析 */
    }
  }
  return nextResolve(specifier, context);
}
