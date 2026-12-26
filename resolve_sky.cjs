const fs = require('fs');
let s = fs.readFileSync('src/gfx/sky.ts', 'utf8');

// 冲突块 1: 第 172-181 行 - encodeSRGB() vs uRainbow uniform
s = s.replace(
  `        <<<<<<< HEAD
        // 天穹是裸 ShaderMaterial，不会自动走 <colorspace_fragment>：
        // 不手动编码时颜色仍是线性值，会明显偏暗偏艳，并和已编码的雾 / 地形出现地平线色差
        vec3 encodeSRGB(vec3 c) {
          c = max(c, vec3(0.0));
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        =======
        uniform float uRainbow;
        >>>>>>> origin/trae/agent-Ixcqbu`,
  `        // 天穹是裸 ShaderMaterial，不会自动走 <colorspace_fragment>：
        // 不手动编码时颜色仍是线性值，会明显偏暗偏艳，并和已编码的雾 / 地形出现地平线色差
        vec3 encodeSRGB(vec3 c) {
          c = max(c, vec3(0.0));
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        uniform float uRainbow;`
);

// 冲突块 2: 第 504-507 行 - uRainbow 设置
s = s.replace(
  `    u.uSub.value = sub * 0.85;
    <<<<<<< HEAD
    =======
    u.uRainbow.value = this.atmosphere ? rainbowAt(this.atmosphere) : 0;
    this.tmpSun.set(0xfff2c0).lerp(this.cSunset, dusk);
    >>>>>>> origin/trae/agent-Ixcqbu`,
  `    u.uSub.value = sub * 0.85;
    u.uRainbow.value = this.atmosphere ? rainbowAt(this.atmosphere) : 0;
    this.tmpSun.set(0xfff2c0).lerp(this.cSunset, dusk);`
);

// 冲突块 3: 第 584-607 行 - fog 范围判断
s = s.replace(
  `    this.fog.color.multiplyScalar(lerp(wf, 1, sub));
    <<<<<<< HEAD
    if (this.refined) {
      // 能见度：降水压短、高海拔拉长；入水切近距蓝雾。雾色仍取地平线色，和天穹衔接
      const mist = this.weather
        ? weatherMist(this.weather.form, this.weather.intensity, this.weather.kind === 'thunder')
        : 0;
      const range = fogRange({
        renderDistance: R,
        altitude: altitudeFactor(cam.y, SEA_LEVEL),
        mist,
        underwater: sub,
      });
      this.fog.near = range.near;
      this.fog.far = range.far;
    } else {
      // 远景更早雾化，海面与天穹之间不再硬切
      this.fog.near = lerp(R * 0.42, 2, sub);
      this.fog.far = lerp(R * 0.92, R * 0.42, sub);
    }
    =======
    // 远景更早雾化，海面与天穹之间不再硬切
    this.fog.near = lerp(baseNear, 2, sub);
    this.fog.far = lerp(baseFar, R * 0.42, sub);
    >>>>>>> origin/trae/agent-Ixcqbu`,
  `    this.fog.color.multiplyScalar(lerp(wf, 1, sub));
    if (this.refined) {
      // 能见度：降水压短、高海拔拉长；入水切近距蓝雾。雾色仍取地平线色，和天穹衔接
      const mist = this.weather
        ? weatherMist(this.weather.form, this.weather.intensity, this.weather.kind === 'thunder')
        : 0;
      const range = fogRange({
        renderDistance: R,
        altitude: altitudeFactor(cam.y, SEA_LEVEL),
        mist,
        underwater: sub,
      });
      this.fog.near = range.near;
      this.fog.far = range.far;
    } else {
      // 远景更早雾化，海面与天穹之间不再硬切
      this.fog.near = lerp(R * 0.42, 2, sub);
      this.fog.far = lerp(R * 0.92, R * 0.42, sub);
    }`
);

fs.writeFileSync('src/gfx/sky.ts', s);
console.log('sky.ts 冲突已解决');
