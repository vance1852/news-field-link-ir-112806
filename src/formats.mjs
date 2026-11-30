// 合成声道格式与转换器语义。
// audio(n) 是演练刻度里的声道数；left/right 之外的声道按 ch3、ch4… 编号。
// 转换只由场景声明提供，编译不会凭空创造设备能力。

const AUDIO = /^audio\(([1-9][0-9]*)\)$/u;

export function audioCount(format) {
  const match = AUDIO.exec(format || '');
  return match ? Number(match[1]) : 0;
}

export function isAudioFormat(format) {
  return AUDIO.test(format || '');
}

/** 某个格式可承载的声道名单，用来判断“丢声道”条件是否成立。 */
export function channelsOf(format) {
  const count = audioCount(format);
  if (count === 0) return [];
  const names = ['left', 'right'];
  for (let index = 3; index <= count; index += 1) names.push('ch' + index);
  return names.slice(0, count);
}

export function formatOf(count) {
  return 'audio(' + count + ')';
}

/**
 * 选一个声明过的转换器。精确匹配优先；否则接受 from 相同、输出声道数
 * 不少于目标需求的候选，按延迟与输出声道数排序，保证结果确定。
 */
export function findConversion(conversions, from, to) {
  const exact = conversions.find(conversion => conversion.from === from && conversion.to === to);
  if (exact) return exact;
  return conversions
    .filter(conversion =>
      conversion.from === from && audioCount(conversion.to) >= audioCount(to))
    .sort((a, b) =>
      a.delay - b.delay || audioCount(a.to) - audioCount(b.to) || a.to.localeCompare(b.to))[0] || null;
}

/**
 * 检查一个转换能否把 from 变成目标格式：
 * - 丢声道必须真实存在于源格式（否则是无效的丢声道条件）；
 * - 输出声道数必须达到目标格式（否则会缺声道）。
 * @returns {{ok: boolean, problems: Array<{code: string, message: string}>}}
 */
export function checkConversion(conversion, from, to) {
  const problems = [];
  const sourceChannels = channelsOf(from);
  for (const dropped of conversion.drops || []) {
    if (!sourceChannels.includes(dropped)) {
      problems.push({
        code: 'conversion-drop-unavailable',
        message: '转换 ' + conversion.from + '→' + conversion.to + ' 要丢的声道 ' + dropped +
          ' 不存在于源格式 ' + from,
      });
    }
  }
  if (audioCount(conversion.to) < audioCount(to)) {
    problems.push({
      code: 'channel-shortfall',
      message: '转换 ' + conversion.from + '→' + conversion.to + ' 只给出 ' +
        audioCount(conversion.to) + ' 声道，接收端需要 ' + to,
    });
  }
  return {ok: problems.length === 0, problems};
}
