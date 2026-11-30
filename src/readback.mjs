// 实时读回：只看接收端实际回执与拆线记录，不把候选图端口接通当成
// 观众端听到了新的同声道组。音频与视频回执必须同组、同批次才算一次切换。

import {TARGETS, targetLabel} from './layout.mjs';

const COMPLETE_KINDS = new Set(['both', 'confirmed', 'audio+video']);

export function classifyReceipts(receipts, targetId) {
  const buckets = new Map();
  for (const receipt of receipts || []) {
    if (!Array.isArray(receipt) || receipt[0] !== targetId) continue;
    const [, group, batch, kind] = receipt;
    if (!Number.isInteger(batch) || batch < 1) continue;
    const key = String(group) + '\u0000' + batch;
    if (!buckets.has(key)) {
      buckets.set(key, {target: targetId, group, batch, kinds: [], audio: false, video: false, complete: false});
    }
    const bucket = buckets.get(key);
    if (!bucket.kinds.includes(kind)) bucket.kinds.push(kind);
    if (kind === 'audio') bucket.audio = true;
    else if (kind === 'video') bucket.video = true;
    else if (COMPLETE_KINDS.has(kind)) {
      bucket.audio = true;
      bucket.video = true;
      bucket.complete = true;
    }
    if (bucket.audio && bucket.video) bucket.complete = true;
  }
  return [...buckets.values()].sort((a, b) => a.batch - b.batch || String(a.group).localeCompare(String(b.group)));
}

function describe(bucket) {
  return bucket.group + ' ' + bucket.kinds.join('+') + ' @' + bucket.batch;
}

/**
 * 单个目标对单条线路的读回。
 * @param {{targetId: string, route: object, receipts: object[], view: string,
 *   lastConfirmed: string|null, detached: string[]}} input
 */
export function readoutForTarget({targetId, route, receipts, view, lastConfirmed, detached}) {
  const buckets = classifyReceipts(receipts, targetId);
  const currentTag = route.groupTag;
  const currentPorts = route.ports.filter(port => port.target === targetId);
  const routed = currentPorts.map(port => port.id);
  const detachedHere = (detached || []).filter(id =>
    routed.some(portId => id === portId || id.startsWith(portId)));
  const allExecutable = currentPorts.length > 0 && currentPorts.every(port => port.executable);
  const blockedPorts = currentPorts.filter(port => !port.executable);

  const base = {
    target: targetId,
    route: route.id,
    groupTag: currentTag,
    receipts: buckets,
    splitEvidence: [],
  };

  // 候选图只说明连线完成；观众端是否听到新组必须等回执。
  if (view === 'candidate') {
    return {
      ...base,
      state: 'connected',
      group: null,
      batch: null,
      reason: '候选图端口已接通；这只证明连线完成，实际读回仍需接收端回执',
    };
  }

  const current = buckets.filter(bucket => bucket.group === currentTag);
  const foreign = buckets.filter(bucket => bucket.group !== currentTag);
  const currentComplete = current.filter(bucket => bucket.complete);
  const foreignComplete = foreign.filter(bucket => bucket.complete);
  const currentPartial = current.filter(bucket => !bucket.complete);
  const foreignAny = foreign.filter(bucket => bucket.kinds.length > 0);
  const batches = [...new Set(buckets.map(bucket => bucket.batch))].sort((a, b) => a - b);
  const splitEvidence = [];

  // 旧批次的两个回执分别来自已拆开的连接：当前组只有半个回执，另一半来自
  // 另一个组/批次（或者已被拆开）。它们不能拼成一次新切换。
  if (currentPartial.length > 0 && foreignAny.length > 0) {
    splitEvidence.push({
      code: 'old-batch-split',
      groups: [...new Set([...currentPartial, ...foreignAny].map(bucket => bucket.group))],
      batches: [...new Set([...currentPartial, ...foreignAny].map(bucket => bucket.batch))].sort((a, b) => a - b),
      message: '旧批次的两个回执分别来自已拆开的连接（' +
        [...currentPartial, ...foreignAny].map(describe).join('、') + '），不能组成一次新切换',
    });
  }
  if (currentComplete.length > 1) {
    splitEvidence.push({
      code: 'current-batch-split',
      groups: [currentTag],
      batches: [...new Set(currentComplete.map(bucket => bucket.batch))].sort((a, b) => a - b),
      message: '本组出现多批完整回执（' + currentComplete.map(describe).join('、') +
        '），不能判定哪一批是一次新切换',
    });
  }
  if (currentComplete.length > 0 && foreignComplete.length > 0 &&
    currentComplete.some(bucket => foreignComplete.some(other => other.batch === bucket.batch))) {
    splitEvidence.push({
      code: 'batch-conflict',
      groups: [...new Set([...currentComplete, ...foreignComplete].map(bucket => bucket.group))],
      batches: [...new Set([...currentComplete, ...foreignComplete].map(bucket => bucket.batch))],
      message: '同一批次出现互斥的完整回执（' + [...currentComplete, ...foreignComplete].map(describe).join('、') +
        '），不能判定新的同声道组',
    });
  }
  if (detachedHere.length > 0) {
    splitEvidence.push({
      code: 'detached-connection',
      groups: [currentTag],
      batches,
      message: '回执涉及的连接已被拆开（' + detachedHere.join('、') + '），不能把音频+视频拼成新切换',
    });
  }

  const newestCurrent = currentComplete.slice().sort((a, b) => b.batch - a.batch)[0] || null;
  const newestAny = buckets.slice().sort((a, b) => b.batch - a.batch)[0] || null;
  const hidden = splitEvidence.length > 0;

  if (!allExecutable) {
    const why = blockedPorts.map(port => port.channel + '：' + port.reason).join('；');
    // 端口本身已不可执行时，公用解释通道不能再算“本频道仍可用”。
    return {
      ...base,
      splitEvidence,
      state: lastConfirmed ? 'retained' : 'degraded',
      group: lastConfirmed || null,
      batch: newestCurrent ? newestCurrent.batch : null,
      reason: '编译没有给出可执行的完整端口，回执也不能把这段变成新组（' + why + '）' +
        (lastConfirmed ? '；保留上一组确证信号 ' + lastConfirmed : '；明确降级'),
    };
  }

  const canConfirm = newestCurrent &&
    !hidden &&
    (!newestAny || newestAny.batch <= newestCurrent.batch) &&
    foreignComplete.every(bucket => bucket.batch < newestCurrent.batch);

  if (canConfirm) {
    return {
      ...base,
      splitEvidence,
      state: 'confirmed',
      group: currentTag,
      batch: newestCurrent.batch,
      reason: '接收端同批回执确认了新的同声道组 ' + currentTag + '（批次 ' + newestCurrent.batch + '）',
    };
  }

  if (lastConfirmed) {
    return {
      ...base,
      splitEvidence,
      state: 'retained',
      group: lastConfirmed,
      batch: newestCurrent ? newestCurrent.batch : (newestAny ? newestAny.batch : null),
      reason: (hidden
        ? splitEvidence.map(item => item.message).join('；')
        : newestCurrent
          ? '本组回执不完整或不是最新批次，不能确认新切换'
          : '没有本组的完整回执，不能确认新切换') +
        '；保留上一组确证信号 ' + lastConfirmed,
    };
  }

  if (buckets.length > 0) {
    return {
      ...base,
      splitEvidence,
      state: 'degraded',
      group: null,
      batch: newestAny ? newestAny.batch : null,
      reason: hidden
        ? splitEvidence.map(item => item.message).join('；') + '；没有上一组确证信号，明确降级'
        : '回执没有形成本组 ' + currentTag + ' 的同批音频+视频确认；没有上一组确证信号，明确降级',
    };
  }

  return {
    ...base,
    splitEvidence,
    state: 'unconfirmed',
    group: null,
    batch: null,
    reason: '没有接收端回执，也没有上一组确证信号；端口可执行但观众端尚未确认',
  };
}

export function evaluateReadback(graph, receipts, options = {}) {
  const view = options.view || 'candidate';
  const lastConfirmed = options.lastConfirmed || {};
  const detached = options.detached || [];
  const targets = {};
  for (const targetId of TARGETS) {
    const target = {
      target: targetId,
      label: targetLabel(targetId),
      view,
      routes: {},
      state: 'unconfirmed',
      confirmedGroup: null,
      retainedGroup: null,
      degraded: false,
    };
    for (const route of graph.routes) {
      const info = readoutForTarget({
        targetId, route, receipts, view, lastConfirmed: lastConfirmed[targetId] || null, detached,
      });
      target.routes[route.id] = info;
      if (info.state === 'confirmed') {
        target.state = 'confirmed';
        target.confirmedGroup = info.group;
      } else if (info.state === 'retained') {
        target.retainedGroup = info.group;
        if (target.state !== 'confirmed') target.state = 'retained';
      } else if (info.state === 'degraded' && target.state === 'unconfirmed') {
        target.state = 'degraded';
        target.degraded = true;
      }
    }
    targets[targetId] = target;
  }
  return {view, targets, byRoute: buildByRoute(targets), detached};
}

function buildByRoute(targets) {
  const byRoute = {};
  for (const [targetId, target] of Object.entries(targets)) {
    for (const [routeId, info] of Object.entries(target.routes)) {
      if (!byRoute[routeId]) byRoute[routeId] = {};
      byRoute[routeId][targetId] = info;
    }
  }
  return byRoute;
}
