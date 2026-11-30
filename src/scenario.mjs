// 场景读取与归一化。fixtures/scenario.json 的字段在这里被校验，
// 非法字段给出可定位到数组下标的错误。

import {TARGETS, CHANNELS} from './layout.mjs';
import {isAudioFormat} from './formats.mjs';

function array(name, value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('scenario.' + name + ' 必须是数组');
  return value;
}

const RECEIPT_KINDS = new Set(['audio', 'video', 'both', 'confirmed', 'audio+video']);

export function normalizeScenario(data) {
  if (!data || typeof data !== 'object') throw new Error('场景必须是 JSON 对象');

  const targets = {};
  for (const [target, config] of Object.entries(data.targets || {})) {
    if (!TARGETS.includes(target)) throw new Error('未知目标 ' + target);
    if (!config || typeof config !== 'object') throw new Error('targets.' + target + ' 必须是对象');
    targets[target] = {...config};
  }

  const targetInputs = {};
  for (const [target, config] of Object.entries(data.targetInputs || {})) {
    if (!TARGETS.includes(target)) throw new Error('未知目标 targetInputs.' + target);
    targetInputs[target] = {};
    for (const [channel, format] of Object.entries(config || {})) {
      if (channel === 'mode') {
        if (!['live', 'monitor'].includes(format)) {
          throw new Error('targetInputs.' + target + '.mode 必须是 live 或 monitor');
        }
        targetInputs[target].mode = format;
        continue;
      }
      if (!CHANNELS.includes(channel)) throw new Error('未知通道 targetInputs.' + target + '.' + channel);
      if (!isAudioFormat(format)) {
        throw new Error('targetInputs.' + target + '.' + channel + ' 必须是 audio(n)');
      }
      targetInputs[target][channel] = format;
    }
  }

  const routes = array('routes', data.routes).map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 3) {
      throw new Error('routes[' + index + '] 必须是 [信号, 信号, 组标识]');
    }
    const [a, b, tag] = entry;
    if (typeof a !== 'string' || typeof b !== 'string' || typeof tag !== 'string') {
      throw new Error('routes[' + index + '] 的信号与组标识必须是字符串');
    }
    if (a === b) throw new Error('routes[' + index + '] 的两个信号不能相同');
    return [a, b, tag];
  });

  const returns = array('returns', data.returns).map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 4) {
      throw new Error('returns[' + index + '] 必须是 [目标, 组, 批次, 类型]');
    }
    const [target, group, batch, kind] = entry;
    if (!TARGETS.includes(target)) throw new Error('returns[' + index + '] 的目标 ' + target + ' 未知');
    if (typeof group !== 'string') throw new Error('returns[' + index + '] 的组标识必须是字符串');
    if (!Number.isInteger(batch) || batch < 1) {
      throw new Error('returns[' + index + '] 的批次必须为正整数');
    }
    if (!RECEIPT_KINDS.has(kind)) {
      throw new Error('returns[' + index + '] 的回执类型不合法：' + kind);
    }
    return [target, group, batch, kind];
  });

  const leases = array('leases', data.leases).map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 3) {
      throw new Error('leases[' + index + '] 必须是 [资源, 目标, 状态]');
    }
    const [resource, target, status] = entry;
    if (typeof resource !== 'string') throw new Error('leases[' + index + '] 的资源必须是字符串');
    if (!TARGETS.includes(target)) throw new Error('leases[' + index + '] 的目标 ' + target + ' 未知');
    if (typeof status !== 'string') throw new Error('leases[' + index + '] 的状态必须是字符串');
    return [resource, target, status];
  });

  const conversions = array('conversions', data.conversions).map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error('conversions[' + index + '] 必须是对象');
    }
    if (!isAudioFormat(entry.from) || !isAudioFormat(entry.to)) {
      throw new Error('conversions[' + index + '] 的 from/to 必须是 audio(n)');
    }
    if (!Number.isFinite(entry.delay) || entry.delay < 0) {
      throw new Error('conversions[' + index + '] 的 delay 必须为非负数');
    }
    const drops = entry.drops === undefined ? [] : entry.drops;
    if (!Array.isArray(drops) || drops.some(item => typeof item !== 'string')) {
      throw new Error('conversions[' + index + '] 的 drops 必须是字符串数组');
    }
    return {from: entry.from, to: entry.to, delay: entry.delay, drops: [...drops]};
  });

  const feedback = array('feedback', data.feedback).map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error('feedback[' + index + '] 必须是对象');
    if (!CHANNELS.includes(entry.channel)) {
      throw new Error('feedback[' + index + '] 的通道必须是 main 或 interpret');
    }
    if (!TARGETS.includes(entry.target)) {
      throw new Error('feedback[' + index + '] 的目标 ' + entry.target + ' 未知');
    }
    return {
      route: entry.route,
      target: entry.target,
      channel: entry.channel,
      at: entry.at === 'before' ? 'before' : 'after',
      scope: entry.scope || null,
    };
  });

  const fragments = data.fragments || {};
  if (typeof fragments !== 'object' || Array.isArray(fragments)) {
    throw new Error('scenario.fragments 必须是对象');
  }
  for (const [name, source] of Object.entries(fragments)) {
    if (typeof source !== 'string') throw new Error('scenario.fragments.' + name + ' 必须是字符串');
  }

  const repeat = data.repeat || {};
  return {
    targets,
    targetInputs,
    routes,
    returns,
    leases,
    conversions,
    feedback,
    fragments,
    repeat: {
      lastConfirmed: repeat.lastConfirmed || {},
      sources: repeat.sources || {},
      returns: Array.isArray(repeat.returns) ? normalizeReturns(repeat.returns, 'repeat.returns') : null,
      detached: Array.isArray(repeat.detached) ? repeat.detached.map(String) : [],
    },
  };
}

function normalizeReturns(list, name) {
  return list.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length < 4) {
      throw new Error(name + '[' + index + '] 必须是 [目标, 组, 批次, 类型]');
    }
    return entry;
  });
}
