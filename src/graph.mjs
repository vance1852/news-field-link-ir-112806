// 静态图编译：把节目声明变成按目标、通道、信号源、转换和输出端口组成的
// 有向图，并给出无法保持现场时序或成组关系的可定位原因。
// 编译只依赖输入的声明与场景，结果是确定的。

import {
  TARGETS,
  CHANNELS,
  DEFAULT_TARGETS,
  DEFAULT_INPUTS,
  targetLabel,
  channelLabel,
  portNodeId,
  stageNodeId,
} from './layout.mjs';
import {audioCount, findConversion, checkConversion} from './formats.mjs';
import {resolveSignal} from './program.mjs';

const GROUP_TAG = /^[A-Za-z0-9_.:-]+$/u;

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function signalNodeId(signal) {
  return 'signal:' + signal.scope + ':' + signal.id;
}

function conversionNodeId(routeId, targetId, channel) {
  return 'conv:' + routeId + '@' + targetId + '/' + channel;
}

function problem(code, location, message, severity = 'error') {
  return {code, severity, ...location, message};
}

/** 场景中的 routes 把信号对映射为组标识；顺序无关。 */
export function groupTagFor(routeSignals, scenarioRoutes) {
  const ids = routeSignals.map(signal => signal.id).sort(compare);
  for (const entry of scenarioRoutes || []) {
    const [a, b, tag] = entry;
    if (!GROUP_TAG.test(String(tag))) continue;
    if ([a, b].sort(compare).join('\u0000') === ids.join('\u0000')) return tag;
  }
  return null;
}

function resolveGroup(model, route) {
  const scope = route.program.scope;
  const members = route.group.map(id => ({id, ...resolveSignal(model, id, scope)}));
  const fallback = route.fallback ? {id: route.fallback, ...resolveSignal(model, route.fallback, scope)} : null;
  return {members, fallback};
}

function dedupeProblems(list) {
  const seen = new Set();
  const unique = [];
  for (const item of list) {
    const key = [item.code, item.route, item.target, item.channel, item.signal, item.message].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function portLocation(route, targetId, channel, node, line = route.line) {
  return {
    route: route.id,
    scope: route.program.scope,
    target: targetId,
    channel,
    node,
    location: 'route ' + route.id + ' → ' + targetId + '/' + channel,
    line,
  };
}

export function buildGraph(model, scenario) {
  const targets = scenario.targets;
  const inputs = scenario.inputs;
  const conversions = scenario.conversions;
  const targetIds = [...targets.keys()].sort(compare);
  const nodes = [];
  const edges = [];
  const routes = [];
  const problems = [];
  const loops = [];
  const feedbackEntries = collectFeedback(model, scenario);
  const seenNode = new Set();

  const addNode = (node) => {
    if (seenNode.has(node.id)) return;
    seenNode.add(node.id);
    nodes.push(node);
  };
  const addEdge = (edge) => {
    edges.push({id: edge.id || edge.from + '→' + edge.to, ...edge});
  };

  for (const route of [...model.routes].sort((a, b) => compare(a.id, b.id))) {
    const {members, fallback} = resolveGroup(model, route);
    const routeProblems = [];
    const routeLocation = {route: route.id, scope: route.program.scope, line: route.line};

    for (const member of members) {
      if (member.error) {
        routeProblems.push(problem(
          member.error === 'ambiguous' ? 'ambiguous-signal' : 'unknown-signal',
          {...routeLocation, signal: member.id},
          '线路 ' + route.id + ' 在作用域 ' + route.program.scope + ' 中' +
          (member.error === 'ambiguous'
            ? '无法唯一解析信号 ' + member.id + '（同名声明：' +
              member.candidates.map(item => item.scope).join('、') + '）'
            : '找不到信号 ' + member.id)));
      }
    }

    if (members.length < CHANNELS.length) {
      routeProblems.push(problem('group-size',
        {...routeLocation, node: stageNodeId(route.id)},
        '线路 ' + route.id + ' 的 group 有 ' + members.length + ' 路信号；' + CHANNELS.length +
        ' 个通道需要恰好 ' + CHANNELS.length + ' 路'));
    } else if (members.length > CHANNELS.length) {
      routeProblems.push(problem('group-extra',
        {...routeLocation, node: stageNodeId(route.id)},
        '线路 ' + route.id + ' 的 group 多出 ' + (members.length - CHANNELS.length) + ' 路信号'));
    }
    if (!route.fallback) {
      routeProblems.push(problem('missing-fallback', routeLocation,
        '线路 ' + route.id + ' 缺少备用信号，降级后无法回看'));
    } else if (!fallback || !fallback.signal) {
      routeProblems.push(problem('unknown-fallback', routeLocation,
        '线路 ' + route.id + ' 的备用信号 ' + route.fallback + ' 在作用域 ' +
        route.program.scope + ' 中无法解析'));
    }
    if (route.timing === 'off') {
      routeProblems.push(problem('timing-disabled', routeLocation,
        '线路 ' + route.id + ' 声明为 timing off：不能保持现场时序，相关段只能作为回看/独立输出'));
    }
    if (fallback && fallback.signal && !fallback.signal.replayOnly) {
      routeProblems.push(problem('fallback-not-replay',
        {...routeLocation, signal: fallback.id, line: fallback.signal.line},
        '线路 ' + route.id + ' 的备用信号 ' + fallback.id + ' 不是回看标识，不能当作回看/降级源'));
    }

    const resolvedSignals = members.filter(member => member.signal);
    const declaredTag = resolvedSignals.length === members.length && members.length > 0
      ? groupTagFor(resolvedSignals.map(member => member.signal), scenario.routes)
      : null;
    // 场景没有声明组标识时，用作用域与信号名生成稳定标识，避免不同栏目
    // 里的同名信号被误当成同一组。
    const tag = declaredTag || (resolvedSignals.length === members.length && members.length > 0
      ? resolvedSignals.map(member => member.signal.scope + ':' + member.signal.id).sort(compare).join('+')
      : null);
    const targetRecords = [];
    const routePortRecords = [];

    for (const targetId of targetIds) {
      const target = targets.get(targetId);
      const targetLocation = {...routeLocation, target: targetId};
      const stage = {
        id: stageNodeId(route.id) + '@' + targetId,
        kind: 'stage',
        label: route.label + ' 成组切换 ' + targetLabel(targetId),
        route: route.id,
        target: targetId,
        capacity: route.sync !== undefined ? route.sync : target.simultaneous,
        groupSize: members.length,
        group: resolvedSignals.map(member => member.signal.id),
      };
      const stageId = stage.id;
      const targetProblems = [];

      const ports = CHANNELS.map((channel, index) => {
        const member = members[index] || null;
        const port = compilePort({
          route, targetId, target, channel, member, members, inputs, conversions, timing: route.timing,
          stageId, fallback, routeProblems, targetProblems, addNode, addEdge,
        });
        routePortRecords.push(port);
        return port;
      });

      const capacity = stage.capacity;
      const groupMembers = members.filter(member => member.signal);
      const groupLive = groupMembers.length === CHANNELS.length &&
        groupMembers.every(member => member.signal.kind === 'live');

      let groupState = 'grouped';
      const groupProblems = [];
      if (!groupLive) {
        groupState = 'broken';
        const bad = groupMembers.filter(member => member.signal.kind !== 'live');
        for (const member of bad) {
          groupProblems.push(problem('group-member-not-live',
            {...routeLocation, target: targetId, signal: member.id, line: member.signal.line},
            targetLabel(targetId) + '：线路 ' + route.id + ' 的 ' + member.id +
            ' 只有回看标识，组内没有可直播的信号'));
        }
        if (groupMembers.length !== CHANNELS.length) {
          groupProblems.push(problem('group-not-live', targetLocation,
            '线路 ' + route.id + ' 的 group 不完整，无法成组切换'));
        }
      }
      if (groupMembers.length > capacity) {
        groupState = 'broken';
        groupProblems.push(problem('group-capacity-exceeded',
          {...targetLocation, node: stageId},
          targetLabel(targetId) + ' 可同批更新的通道只有 simultaneous=' + capacity +
          '，但要成组切换 ' + groupMembers.length + ' 路信号'));
      }
      // 端口级原因已经带线路/目标/通道；这里只记录成组结论，避免重复堆叠同一句话。
      const blocked = ports.filter(port => port.state === 'blocked');
      if (blocked.length > 0) {
        groupState = 'broken';
        groupProblems.push(problem('group-broken',
          {...targetLocation, node: stageId},
          targetLabel(targetId) + '：线路 ' + route.id + ' 的 ' +
          blocked.map(port => channelLabel(port.channel)).join('、') + ' 无法执行，成组切换不成立'));
      }

      // 现场时序：同组端口的转换延迟可以不同，但每一路都必须落在目标的预算内；
      // 若场景声明了 max_skew，再检查组内到达差。
      if (target.max_skew !== undefined) {
        const delays = ports.filter(port => port.executable).map(port => port.delay);
        if (delays.length > 1 && Math.max(...delays) - Math.min(...delays) > target.max_skew) {
          groupState = 'broken';
          groupProblems.push(problem('group-skew',
            {...targetLocation, node: stageId},
            targetLabel(targetId) + ' 的同组到达差 ' + (Math.max(...delays) - Math.min(...delays)) +
            ' 超过 max_skew=' + target.max_skew));
        }
      }

      for (const port of ports) {
        if (port.state === 'blocked') continue;
        if (groupState === 'grouped') {
          port.state = 'grouped';
          port.grouped = true;
          port.reason = '与同组通道一起切换';
          port.groupTag = tag;
        } else {
          port.state = 'independent';
          port.grouped = false;
          port.reason = '成组关系无法保持，保留为独立节目段：' +
            groupProblems.map(item => item.message).join('；');
          port.groupTag = null;
        }
      }

      for (const item of groupProblems) if (!targetProblems.includes(item)) targetProblems.push(item);
      for (const item of targetProblems) routeProblems.push(item);

      stage.groupState = groupState;
      stage.problems = groupProblems;
      addNode(stage);
      targetRecords.push({
        target: targetId,
        simultaneous: capacity,
        maxDelay: target.max_delay,
        groupState,
        groupTag: groupState === 'grouped' ? tag : null,
        ports: ports.map(port => port.id),
        problems: groupProblems,
      });
    }

    // 反馈环：legal 的反馈边穿过可拆开的端口继电，immediate 的反馈边在端口之前
    // 直接回到 stage，会在开机瞬间闭合成环。
    const routeFeedback = feedbackEntries.filter(entry => entry.routeId === route.id &&
      (entry.scope === null || entry.scope === route.program.scope));
    for (const entry of routeFeedback) {
      const port = routePortRecords.find(candidate =>
        candidate.target === entry.target && candidate.channel === entry.channel);
      if (!port) {
        routeProblems.push(problem('unknown-feedback-port',
          {...routeLocation, target: entry.target, channel: entry.channel},
          '反馈声明指向不存在的端口 ' + entry.routeId + '@' + entry.target + '/' + entry.channel));
        continue;
      }
      const from = entry.at === 'before'
        ? (port.conversionId || port.stageId)
        : port.id;
      addEdge({
        id: 'feedback:' + entry.routeId + '@' + entry.target + '/' + entry.channel + ':' + entry.at,
        from, to: port.stageId, delay: 0, drops: [], group: [],
        breakable: entry.at === 'after',
        kind: 'feedback-' + (entry.at === 'after' ? 'legal' : 'immediate'),
        route: route.id,
      });
    }


    const uniqueProblems = dedupeProblems(routeProblems);
    const record = {
      id: route.id,
      label: route.label,
      scope: route.program.scope,
      line: route.line,
      groupTag: tag,
      state: 'blocked',
      members: members.map(member => ({
        id: member.id,
        error: member.error || null,
        signal: member.signal ? {...member.signal} : null,
      })),
      fallback: fallback
        ? {id: fallback.id, error: fallback.error || null, signal: fallback.signal ? {...fallback.signal} : null}
        : null,
      stageIds: targetRecords.map(recordTarget => stageNodeId(route.id) + '@' + recordTarget.target),
      targets: targetRecords,
      ports: routePortRecords,
      problems: uniqueProblems,
    };
    routes.push(record);
    problems.push(...uniqueProblems);
  }

  // 不能开机的即刻环：只在不计 breakable 的反馈边上找环。
  const immediate = findImmediateLoops(nodes, edges);
  for (const loop of immediate) {
    loops.push({kind: 'immediate', ...loop});
    const touchedStages = new Set(loop.nodes.filter(id => id.startsWith('stage:')));
    for (const route of routes) {
      for (const port of route.ports) {
        if (port.state === 'blocked') continue;
        const inLoop = loop.nodes.includes(port.id) || (port.conversionId && loop.nodes.includes(port.conversionId));
        const stageTouched = touchedStages.has(port.stageId);
        // 反馈接点落在端口之前时，环包住 stage；同目标两个通道共用该 stage，
        // 因此整组端口都不能开机，而不是只挡反馈所在的那一个。
        if (inLoop || stageTouched) {
          port.state = 'blocked';
          port.executable = false;
          port.grouped = false;
          port.reason = '不能开机的即刻环：' + loop.path.join(' → ');
          port.recovery = [{
            kind: 'break-loop',
            message: '把反馈接点移到端口输出之后（legal/after），或开机前断开端口继电',
            patch: {feedback: {route: route.id, target: port.target, channel: port.channel, at: 'after'}},
          }];
        }
      }
    }
  }
  for (const route of routes) {
    for (const target of route.targets) {
      const ports = route.ports.filter(port => port.target === target.target);
      if (ports.some(port => port.state === 'blocked')) {
        target.groupState = 'broken';
        target.groupTag = null;
        for (const port of ports) {
          if (port.state === 'grouped') {
            port.state = 'independent';
            port.grouped = false;
            port.groupTag = null;
            port.reason = '同目标有端口因即刻环无法开机，成组关系无法保持；本段保留为独立输出';
          }
        }
      }
    }
  }
  for (const edge of edges) {
    if (edge.kind === 'feedback-legal') {
      loops.push({
        kind: 'legal',
        nodes: [edge.from, edge.to],
        path: [edge.from, edge.to],
        message: '反馈接在端口输出之后，可由本批切换拆开，属于合法反馈',
        route: edge.route,
      });
    }
  }

  // 即时环造成的阻塞要反映到段状态与线路状态。
  for (const route of routes) {
    let executable = 0;
    let grouped = 0;
    for (const port of route.ports) {
      if (port.state === 'blocked') port.executable = false;
      if (port.executable) executable += 1;
      if (port.state === 'grouped') grouped += 1;
    }
    for (const target of route.targets) {
      const targetPorts = route.ports.filter(port => port.target === target.target);
      if (targetPorts.some(port => port.state === 'blocked')) {
        target.groupState = 'broken';
        target.groupTag = null;
        for (const port of targetPorts) {
          if (port.state === 'grouped') {
            port.state = 'independent';
            port.grouped = false;
            port.reason = '同目标有端口被即刻环阻断，成组关系无法保持；本段保留为独立输出';
          }
        }
      }
    }
    if (executable === 0) route.state = 'blocked';
    else if (grouped < route.ports.length) route.state = 'degraded';
    else if (route.problems.some(item => item.severity === 'error')) route.state = 'degraded';
    else route.state = 'live';
    for (const target of route.targets) {
      const targetPorts = route.ports.filter(port => port.target === target.target);
      if (!targetPorts.some(port => port.state === 'grouped')) {
        target.groupState = targetPorts.some(port => port.executable) ? 'broken' : 'blocked';
      }
    }
  }

  // 段的最终视图与恢复建议。
  const segments = [];
  for (const route of routes) {
    for (const port of route.ports) {
      const target = route.targets.find(item => item.target === port.target);
      segments.push({
        route: route.id,
        scope: route.scope,
        target: port.target,
        channel: port.channel,
        port: port.id,
        source: port.source,
        expectedFormat: port.expectedFormat,
        outputFormat: port.outputFormat,
        format: port.executable ? port.outputFormat : 'off',
        delay: port.delay,
        budget: target.maxDelay,
        conversion: port.conversion,
        group: port.executable && port.grouped ? route.members.map(member => member.id) : [],
        groupTag: port.groupTag,
        grouped: port.grouped,
        executable: port.executable,
        state: port.state,
        reason: port.reason || null,
        line: port.line,
        recovery: port.recovery || [],
      });
    }
  }

  return {
    nodes,
    edges,
    routes,
    segments,
    problems,
    loops,
    targets: targetIds,
    groupedRouteIds: routes.filter(route => route.state === 'live').map(route => route.id),
  };
}

function compilePort(context) {
  const {
    route, targetId, target, channel, member, members, inputs, conversions, timing,
    stageId, fallback, routeProblems, targetProblems, addNode, addEdge,
  } = context;
  const id = portNodeId(route.id, targetId, channel);
  // 端口问题定位到具体的路线/目标/通道，源行优先用信号声明行。
  const location = portLocation(route, targetId, channel, id,
    member && member.signal ? member.signal.line : route.line);
  const expectedFormat = inputs.get(targetId)[channel];
  const recovery = [];
  const base = {
    id,
    kind: 'output',
    label: route.label + ' ' + channelLabel(channel) + ' → ' + targetLabel(targetId),
    route: route.id,
    target: targetId,
    channel,
    stageId,
    expectedFormat,
    minChannels: audioCount(expectedFormat),
    source: member && member.signal ? {...member.signal} : null,
    sourceRef: member ? member.id : null,
    conversion: null,
    conversionId: null,
    delay: 0,
    outputFormat: 'off',
    executable: false,
    state: 'blocked',
    grouped: false,
    groupTag: null,
    reason: null,
    recovery,
    line: route.line,
  };

  if (!member) {
    const why = 'group 没有 ' + channelLabel(channel) + ' 的信號';
    return blockedPort(base, 'group-member-missing',
      '线路 ' + route.id + ' 的 group 没有 ' + channelLabel(channel) + ' 的信號，端口无法执行',
      recovery, addNode, location, targetProblems, routeProblems);
  }
  if (member.error) {
    const why = member.error === 'ambiguous' ? 'ambiguous-signal' : 'unknown-signal';
    return blockedPort(base, why,
      '线路 ' + route.id + ' 在作用域 ' + route.program.scope + ' 中' +
      (member.error === 'ambiguous' ? '无法唯一解析信号 ' : '找不到信号 ') + member.id,
      [{kind: 'declare-signal', message: '在作用域 ' + route.program.scope + ' 中声明或限定信号 ' + member.id}],
      addNode, {...location, signal: member.id}, targetProblems, routeProblems);
  }
  const signal = member.signal;
  if (timing === 'off') {
    return blockedPort(base, 'timing-disabled',
      '线路 ' + route.id + ' 声明为 timing off，' + channelLabel(channel) + ' 不能作为直播时序输出',
      [{kind: 'restore-timing', message: '排出可保持现场时序的信号后把线路标记改回 timing live'}],
      addNode, location, targetProblems, routeProblems, signal);
  }
  if (signal.kind !== 'live') {
    return blockedPort(base, 'replay-only-port',
      '信号 ' + signal.id + ' 只有回看标识，不能给直播画面（' + channelLabel(channel) + '）',
      [{
        kind: 'use-live-source',
        message: '为 ' + channelLabel(channel) + ' 换用 live 信号；' + signal.id + ' 只能用于回看或降级播放',
        patch: {sources: {[signal.id]: {kind: 'live', replayOnly: false}}},
      }],
      addNode, {...location, signal: signal.id, line: signal.line}, targetProblems, routeProblems);
  }

  const sourceFormat = 'audio(' + signal.audio + ')';
  let conversion = null;
  if (sourceFormat !== expectedFormat) {
    conversion = findConversion(conversions, sourceFormat, expectedFormat);
    if (!conversion) {
      return blockedPort(base, 'missing-conversion',
        '线路 ' + route.id + ' 的 ' + channelLabel(channel) + ' 需要 ' + sourceFormat + '→' +
        expectedFormat + '，但没有声明可用的转换器',
        [{
          kind: 'add-conversion',
          message: '在 conversions 中增加 ' + sourceFormat + '→' + expectedFormat +
            '（延迟不超过 ' + target.max_delay + '）',
          patch: {conversions: [{from: sourceFormat, to: expectedFormat, delay: 0, drops: []}]},
        }],
        addNode, location, targetProblems, routeProblems, signal);
    }
    const check = checkConversion(conversion, sourceFormat, expectedFormat);
    if (!check.ok) {
      return blockedPort(base, check.problems[0].code,
        '线路 ' + route.id + ' 的 ' + channelLabel(channel) + '：' + check.problems.map(item => item.message).join('；'),
        [{
          kind: 'replace-conversion',
          message: '换用能保留接收端所需声道的转换，或把 ' + targetLabel(targetId) + ' 的 ' +
            channelLabel(channel) + ' 接收格式改为 ' + sourceFormat,
          patch: {inputs: {[targetId]: {[channel]: sourceFormat}}},
        }],
        addNode, location, targetProblems, routeProblems, signal);
    }
  }

  const delay = signal.latency + (conversion ? conversion.delay : 0);
  const format = conversion ? conversion.to : sourceFormat;
  if (delay > target.max_delay) {
    const over = delay - target.max_delay;
    return blockedPort(base, 'timing-exceeded',
      '线路 ' + route.id + ' 的 ' + channelLabel(channel) + ' 总延迟 ' + delay + '（信号 ' + signal.latency +
      ' + 转换 ' + (conversion ? conversion.delay : 0) + '）超过 ' + targetLabel(targetId) +
      ' 的 max_delay=' + target.max_delay + '，无法保持现场时序',
      [
        {
          kind: 'use-faster-source',
          message: signal.latency > target.max_delay
            ? '换用延迟不超过 ' + (target.max_delay - (conversion ? conversion.delay : 0)) + ' 的 live 信号'
            : '换用延迟或转换总和不超过 ' + target.max_delay + ' 的 live 信号与转换组合',
          patch: {sources: {[signal.id]: {
            latency: Math.max(0, signal.latency - over),
            ...(signal.latency - over < 0 ? {audio: signal.audio} : {}),
          }}},
        },
        {
          kind: 'raise-budget',
          message: '或在演练配置中把 ' + targetLabel(targetId) + ' 的 max_delay 提高到至少 ' + delay,
          patch: {targets: {[targetId]: {max_delay: delay}}},
        },
      ],
      addNode, {...location, signal: signal.id, line: signal.line}, targetProblems, routeProblems, signal);
  }

  const conversionId = conversion ? conversionNodeId(route.id, targetId, channel) : null;
  const signalNode = {
    id: signalNodeId(signal),
    kind: 'signal',
    label: signal.id + ' ' + sourceFormat + (signal.kind === 'live' ? ' live' : ' replay'),
    scope: signal.scope,
    route: route.id,
    target: targetId,
    channel,
    format: sourceFormat,
    latency: signal.latency,
  };
  addNode(signalNode);
  addNode({
    id,
    kind: 'output',
    label: base.label,
    route: route.id,
    target: targetId,
    channel,
    format,
    delay,
    executable: true,
  });
  addEdge({
    from: signalNode.id, to: stageId, delay: signal.latency, drops: [], group: context.members.map(item => item.id),
    kind: 'signal',
  });
  if (conversionId) {
    addNode({
      id: conversionId,
      kind: 'conversion',
      label: conversion.from + '→' + conversion.to,
      route: route.id,
      target: targetId,
      channel,
      delay: conversion.delay,
      drops: [...(conversion.drops || [])],
      format: conversion.to,
    });
    addEdge({from: stageId, to: conversionId, delay: 0, drops: [], group: [], kind: 'stage'});
    addEdge({
      from: conversionId, to: id, delay: conversion.delay, drops: [...(conversion.drops || [])],
      group: [], kind: 'conversion',
    });
  } else {
    addEdge({from: stageId, to: id, delay: 0, drops: [], group: [], kind: 'stage'});
  }

  return {
    ...base,
    source: {...signal},
    conversion: conversion
      ? {from: conversion.from, to: conversion.to, delay: conversion.delay, drops: [...(conversion.drops || [])]}
      : null,
    conversionId,
    delay,
    outputFormat: format,
    executable: true,
    state: 'grouped',
    reason: null,
    recovery,
    fallback: fallback && fallback.signal
      ? {id: fallback.id, replayOnly: fallback.signal.replayOnly, latency: fallback.signal.latency}
      : null,
  };
}

function blockedPort(base, code, message, recovery, addNode, location, targetProblems, routeProblems, signal) {
  const port = {
    ...base,
    source: signal ? {...signal} : base.source,
    executable: false,
    state: 'blocked',
    reason: message,
    recovery,
  };
  addNode({
    id: base.id,
    kind: 'output',
    label: base.label,
    route: base.route,
    target: base.target,
    channel: base.channel,
    format: 'off',
    delay: 0,
    executable: false,
    code,
  });
  const item = problem(code, {...location, signal: signal ? signal.id : base.sourceRef}, message);
  targetProblems.push(item);
  routeProblems.push(item);
  return port;
}

/** 仅用非 breakable 边找环；返回节点与路径，供定位不能开机的即刻环。 */
export function findImmediateLoops(nodes, edges) {
  const adjacency = new Map();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) {
    if (edge.breakable) continue;
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge);
  }
  const indexOf = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];
  let counter = 0;

  const strongConnect = (id) => {
    indexOf.set(id, counter);
    low.set(id, counter);
    counter += 1;
    stack.push(id);
    onStack.add(id);
    for (const edge of adjacency.get(id) || []) {
      if (!indexOf.has(edge.to)) {
        strongConnect(edge.to);
        low.set(id, Math.min(low.get(id), low.get(edge.to)));
      } else if (onStack.has(edge.to)) {
        low.set(id, Math.min(low.get(id), indexOf.get(edge.to)));
      }
    }
    if (low.get(id) === indexOf.get(id)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== id);
      sccs.push(component);
    }
  };
  for (const id of adjacency.keys()) if (!indexOf.has(id)) strongConnect(id);

  const loops = [];
  for (const component of sccs) {
    const selfLoop = component.length === 1 &&
      (adjacency.get(component[0]) || []).some(edge => edge.to === component[0]);
    if (component.length < 2 && !selfLoop) continue;
    const members = new Set(component);
    const path = component.length === 1
      ? [component[0], component[0]]
      : [...component, component[0]];
    loops.push({
      nodes: component,
      path,
      edgeIds: edges.filter(edge => !edge.breakable && members.has(edge.from) && members.has(edge.to))
        .map(edge => edge.id),
    });
  }
  return loops;
}

/**
 * 反馈声明可以来自 program.txt，也可以来自场景：
 *   program: feedback <route> <target> <channel> after|before
 *   scenario: {route, target, channel, at: 'after'|'before', scope?}
 */
export function collectFeedback(model, scenario) {
  const entries = [];
  for (const program of model.programs) {
    for (const entry of program.feedback || []) {
      entries.push({...entry, scope: program.scope});
    }
  }
  for (const entry of scenario.feedback || []) {
    if (!entry || !entry.route || !entry.target || !entry.channel) continue;
    entries.push({
      routeId: entry.route,
      target: entry.target,
      channel: entry.channel,
      at: entry.at === 'before' ? 'before' : 'after',
      scope: entry.scope || null,
    });
  }
  return entries;
}

export function scenarioInputs(record) {
  const inputs = new Map();
  for (const target of TARGETS) {
    const base = {...DEFAULT_INPUTS[target]};
    const overrides = record && record[target] ? record[target] : {};
    for (const channel of CHANNELS) {
      if (overrides[channel] !== undefined) base[channel] = overrides[channel];
    }
    inputs.set(target, base);
  }
  return inputs;
}

export function scenarioTargets(record) {
  const targets = new Map();
  for (const target of TARGETS) {
    const base = {...DEFAULT_TARGETS[target]};
    const overrides = record && record[target] ? record[target] : {};
    const config = {...base, ...overrides};
    if (!Number.isInteger(config.simultaneous) || config.simultaneous < 1) {
      throw new Error('目标 ' + target + ' 的 simultaneous 必须为正整数');
    }
    if (!Number.isFinite(config.max_delay) || config.max_delay < 0) {
      throw new Error('目标 ' + target + ' 的 max_delay 必须为非负数');
    }
    targets.set(target, config);
  }
  return targets;
}

export {stageNodeId, portNodeId, CHANNELS, TARGETS};
