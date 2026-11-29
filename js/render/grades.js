// 调色预设（2026-11-29 按“古风乙游：明亮、通透、干净、柔光”重做）。
// 调色分两路：
//   背景层：轻微色温倾向 + 自动曝光/白平衡中和（见 stage.js）+ 夜景只在这里偏蓝；
//   人物层：基本不动——保留原图白平衡，只做“提亮美化”（略提亮、暗部略抬），环境色补光 ≤ 5%。
// 任何预设下，白色经过后仍是白色（色温倾向 ≤ ±3%），暗部保留细节（只抬不压）。
//
// 字段：
//   bgTemp [r,g,b]   背景色温倾向（乘性，偏离 1 不超过 3%）
//   bgExposure       背景曝光（在自动曝光之后再乘）
//   bgTarget         背景自动曝光的目标平均亮度（夜景低一些）
//   bgSat, bgContrast, bgLift   背景饱和度、对比度、暗部抬升
//   night            0..1 夜景程度：背景暗部偏深蓝（只作用于背景层）
//   charAmbient [r,g,b], charAmbientAmt (≤0.05)   人物的环境色补光
//   charExposure, charLift      人物提亮、暗部略抬
//   rimColor [r,g,b], rim       边缘光：白或极浅暖白，细而柔
//   bloom, threshold            高调柔光：阈值略高、半径大、强度克制
//   vignette                    暗角（0–0.1）

const BASE = {
  bgTemp: [1, 1, 1], bgExposure: 1, bgTarget: 0.42, bgSat: 1.0, bgContrast: 1.0, bgLift: 0.02, night: 0,
  charAmbient: [1, 1, 1], charAmbientAmt: 0, charExposure: 1.05, charLift: 0.06,
  rimColor: [1, 0.98, 0.95], rim: 0.35, bloom: 0.24, threshold: 0.83, vignette: 0.05,
};
const P = o => Object.assign(JSON.parse(JSON.stringify(BASE)), o);

export const GRADES = {
  neutral: P({}),
  // —— story.json 用到的 13 个预设
  warm_day: P({ bgTemp: [1.02, 1.0, 0.98], charAmbient: [1.02, 1.0, 0.97], charAmbientAmt: 0.03 }),          // 日间室内暖金
  gold_dusk: P({ bgTemp: [1.03, 1.0, 0.97], bgExposure: 1.02, charAmbient: [1.03, 1.0, 0.96], charAmbientAmt: 0.04, rimColor: [1, 0.96, 0.9], rim: 0.45, bloom: 0.29 }),  // 日落逆光
  cool_day: P({ bgTemp: [0.99, 1.0, 1.02], bgSat: 0.96, charAmbient: [0.98, 1.0, 1.02], charAmbientAmt: 0.03 }), // 正堂审问：略冷
  night_candle: P({ bgTemp: [0.98, 0.99, 1.03], bgTarget: 0.24, bgSat: 0.95, night: 0.55, charAmbient: [1.0, 0.99, 0.99], charAmbientAmt: 0.02, rimColor: [0.96, 0.98, 1], rim: 0.45, bloom: 0.29, threshold: 0.8 }),  // 夜里：青窗 + 暖灯，只在背景
  night_courtyard: P({ bgTemp: [0.97, 0.99, 1.03], bgTarget: 0.22, bgSat: 0.92, night: 0.7, charAmbient: [0.98, 0.99, 1.02], charAmbientAmt: 0.03, rimColor: [0.94, 0.97, 1], rim: 0.5, bloom: 0.3, threshold: 0.8 }),   // 月光青蓝
  morning_soft: P({ bgExposure: 1.03, bgContrast: 0.95, bgLift: 0.04, bloom: 0.29 }),                        // 清晨柔光
  afternoon_warm: P({ bgTemp: [1.02, 1.0, 0.98], charAmbient: [1.02, 1.0, 0.98], charAmbientAmt: 0.03 }),       // 午后暖光
  dusk_street: P({ bgTemp: [1.02, 0.99, 1.0], bgTarget: 0.34, night: 0.2, charAmbient: [1.01, 1.0, 0.99], charAmbientAmt: 0.03, rim: 0.42 }),  // 暮色街巷
  autumn_day: P({ bgTemp: [1.02, 1.0, 0.98], bgSat: 1.04, charAmbient: [1.02, 1.0, 0.98], charAmbientAmt: 0.03 }),  // 秋日外景
  lake_day: P({ bgTemp: [0.99, 1.0, 1.01], bgExposure: 1.03, charAmbient: [0.99, 1.0, 1.01], charAmbientAmt: 0.02, bloom: 0.27 }),  // 湖边清亮
  evening_bridge: P({ bgTemp: [1.02, 0.99, 1.0], bgTarget: 0.34, night: 0.2, charAmbient: [1.02, 1.0, 0.98], charAmbientAmt: 0.03, rimColor: [1, 0.96, 0.9], rim: 0.48, bloom: 0.29 }),  // 傍晚湖面
  dawn_grey: P({ bgTemp: [0.99, 1.0, 1.02], bgSat: 0.9, bgContrast: 0.95, bgLift: 0.05, charAmbient: [0.99, 1.0, 1.01], charAmbientAmt: 0.02 }),  // 天将亮
  shut_candle: P({ bgTemp: [1.01, 1.0, 0.99], bgTarget: 0.36, bgSat: 0.95, bgContrast: 0.97, bgLift: 0.04, charAmbient: [1.01, 1.0, 0.99], charAmbientAmt: 0.02 }),  // 闭窗第三日：新底图是闭窗的漫射日光，略闷但不暗
};
// 旧名字与样例用到的名字
Object.assign(GRADES, {
  warm: GRADES.warm_day, day: GRADES.neutral, candle: GRADES.night_candle, dusk: GRADES.gold_dusk, sunset: GRADES.gold_dusk,
  night: GRADES.night_courtyard, moon: GRADES.night_courtyard, cool: GRADES.cool_day, cold_day: GRADES.cool_day,
  dread: GRADES.cool_day, memory: GRADES.morning_soft, rain: GRADES.dawn_grey,
});

export function getGrade(name) {
  if (name && GRADES[name]) return GRADES[name];
  if (name) console.info('[云绮传] 未知调色预设，改用 neutral：', name);
  return GRADES.neutral;
}

/** 把 cur 向 target 逼近（每帧调用，k 为插值系数） */
export function approachGrade(cur, target, k) {
  for (const key in target) {
    const t = target[key];
    if (Array.isArray(t)) {
      if (!cur[key]) cur[key] = t.slice();
      for (let i = 0; i < t.length; i++) cur[key][i] += (t[i] - cur[key][i]) * k;
    } else cur[key] = (cur[key] ?? t) + (t - (cur[key] ?? t)) * k;
  }
  return cur;
}

export function cloneGrade(g) { return JSON.parse(JSON.stringify(g)); }
