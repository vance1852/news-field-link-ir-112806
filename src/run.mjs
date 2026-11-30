// 编排：读取源文本与场景，编译图，按候选/演练/复跑视图输出可执行段。

import {parseProgram, mergePrograms, withSourceOverrides} from './program.mjs';
import {buildGraph, scenarioTargets, scenarioInputs} from './graph.mjs';
import {evaluateReadback} from './readback.mjs';
import {evaluateLeases} from './leases.mjs';
import {computeOccupancy} from './occupancy.mjs';
import {normalizeScenario} from './scenario.mjs';
import {DEFAULT_CONVERSIONS, targetLabel, channelLabel} from './layout.mjs';

export const VIEWS = Object.freeze(['candidate', 'exercise', 'rerun']);

/**
 * @param {{program: string|Buffer, scenario: object}} bundle
 * @param {object} [options]
 * @param {'candidate'|'exercise'|'rerun'} [options.view]
 * @param {object} [options.fragments] 多栏目声明，按作用域合并
 * @param {object} [options.overrides] 复跑用的覆盖：targets/targetInputs/conversions/sources/returns/detached
 * @param {string[]} [options.detached] 已拆开的端口
 */
export function runBundle(bundle, options = {}) {
  const view = options.view || 'candidate';
  if (!VIEWS.includes(view)) throw new Error('未知视图 ' + view);
  const scenario = normalizeScenario(bundle.scenario);
  const overrides = options.overrides || {};

  const fragments = options.fragments || scenario.fragments;
  const programs = [];
  if (fragments && Object.keys(fragments).length > 0) {
    for (const [name, source] of Object.entries(fragments).sort(([a], [b]) => a.localeCompare(b))) {
      programs.push(parseProgram(source, {namespace: name, id: name}));
    }
  } else {
    programs.push(parseProgram(bundle.program, {namespace: options.namespace || 'program', id: options.namespace || 'program'}));
  }
  const baseModel = mergePrograms(programs);
  const sources = {...scenario.repeat.sources, ...(overrides.sources || {})};
  const model = withSourceOverrides(baseModel, sources);

  const targets = scenarioTargets(mergeRecords(scenario.targets, overrides.targets));
  const inputs = scenarioInputs(mergeRecords(scenario.targetInputs, overrides.targetInputs, CHANNEL_MERGE));
  const conversions = overrides.conversions !== undefined
    ? normalizeConversions(overrides.conversions)
    : (scenario.conversions.length > 0 ? scenario.conversions : [...DEFAULT_CONVERSIONS]);

  const graph = buildGraph(model, {
    targets,
    inputs,
    conversions,
    routes: scenario.routes,
    feedback: scenario.feedback,
  });

  // 复跑优先用显式覆盖的回执，其次是演练记录里的复跑回执，最后用原回执。
  const receipts = overrides.returns
    || (view === 'rerun' && scenario.repeat.returns
      ? scenario.repeat.returns
      : scenario.returns);
  const lastConfirmed = view === 'rerun' ? {} : scenario.repeat.lastConfirmed;
  const detached = overrides.detached !== undefined
    ? overrides.detached
    : options.detached !== undefined
      ? options.detached
      : scenario.repeat.detached;

  const readback = evaluateReadback(graph, receipts, {view, lastConfirmed, detached});
  const leases = evaluateLeases(scenario.leases, readback, graph);
  const occupancy = computeOccupancy(graph, readback);

  // 可执行输出只保留仍可执行的节目段；编译无法保持的部分以原因定位。
  // 演练/复跑视图下，回执未确认的段仍留在可执行集合里，但 probes 会标出
  // 它尚未真实播出，避免把“接通”当成“观众端听到”。
  const executableSegments = graph.segments.filter(segment => segment.executable);
  const blockedSegments = graph.segments.filter(segment => !segment.executable);
  const probes = buildProbes(executableSegments, graph, readback);
  const onAirSegments = probes.filter(probe => probe.onAir);

  return {
    view,
    model,
    graph,
    readback,
    leases,
    occupancy,
    executableSegments,
    blockedSegments,
    onAirSegments,
    probes,
    recovery: buildRecovery(blockedSegments, graph),
  };
}

const CHANNEL_MERGE = new Set(['main', 'interpret']);

function mergeRecords(base, patch, channels) {
  if (!patch) return base;
  const merged = {...base};
  for (const [key, value] of Object.entries(patch)) {
    if (channels && channels.has(key) && typeof value === 'object' && value !== null) {
      merged[key] = {...(merged[key] || {}), ...value};
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function normalizeConversions(list) {
  if (!Array.isArray(list)) throw new Error('overrides.conversions 必须是数组');
  return list.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error('overrides.conversions[' + index + '] 必须是对象');
    return {
      from: entry.from,
      to: entry.to,
      delay: entry.delay,
      drops: Array.isArray(entry.drops) ? [...entry.drops] : [],
    };
  });
}

/** 把可执行段整理成可检查的探针：每条输出一段，便于核对现场。 */
function buildProbes(segments, graph, readback) {
  const probes = [];
  for (const segment of segments) {
    const route = graph.routes.find(item => item.id === segment.route);
    const target = route.targets.find(item => item.target === segment.target);
    const readout = readback.targets[segment.target];
    const routeReadout = readout.routes[segment.route];
    probes.push({
      id: segment.port,
      route: segment.route,
      target: segment.target,
      channel: segment.channel,
      format: segment.format,
      delay: segment.delay,
      budget: segment.budget,
      group: segment.group,
      groupTag: segment.groupTag,
      grouped: segment.grouped,
      readout: routeReadout ? routeReadout.state : 'unconfirmed',
      confirmedGroup: routeReadout ? routeReadout.group : null,
      onAir: Boolean(routeReadout && (routeReadout.state === 'confirmed' || routeReadout.state === 'retained')),
      targetGroupState: target ? target.groupState : 'unknown',
      label: route.label + ' ' + channelLabel(segment.channel) + ' → ' + targetLabel(segment.target),
    });
  }
  return probes;
}

function buildRecovery(segments, graph) {
  return segments.map(segment => {
    const route = graph.routes.find(item => item.id === segment.route);
    const target = route.targets.find(item => item.target === segment.target);
    // 接回现场：优先找另一条已声明线路在同一目标、同一通道上可执行的端口。
    const alternate = graph.routes.find(candidate =>
      candidate.id !== segment.route &&
      candidate.ports.some(port =>
        port.target === segment.target && port.channel === segment.channel && port.executable));
    // 回看降级：本线路有回看标识的备用信号，可作为降级播出源，但不能给直播画面。
    const replayFallback = route.fallback && route.fallback.signal && route.fallback.signal.replayOnly
      ? route.fallback
      : null;
    return {
      port: segment.port,
      route: segment.route,
      target: segment.target,
      channel: segment.channel,
      reason: segment.reason,
      budget: target.maxDelay,
      options: [
        ...segment.recovery,
        ...(alternate ? [{
          kind: 'reconnect-alternate-route',
          message: '可改接到线路 ' + alternate.id + ' 在同一目标、同一通道的可执行端口，接回现场',
        }] : []),
        ...(replayFallback ? [{
          kind: 'fallback-replay',
          message: '可切到回看标识 ' + replayFallback.id + ' 保留降级播出（不能给直播画面）',
        }] : []),
      ],
    };
  });
}
