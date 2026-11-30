// 公用解释通道的占用与移交。
// 一个频道临时降级时，判断公用解释通道能否留给另一个频道继续。

import {targetLabel} from './layout.mjs';

/**
 * @param {Array<[string, string, string]>} leases [资源, 目标, 状态]
 * @param {object} readback evaluateReadback() 的输出
 * @param {object} graph buildGraph() 的输出
 */
export function evaluateLeases(leases, readback, graph) {
  if (!Array.isArray(leases) || leases.length === 0) return {resources: {}, list: [], transfers: []};
  const groups = new Map();
  for (const [resource, target, status] of leases) {
    if (!groups.has(resource)) groups.set(resource, []);
    groups.get(resource).push({resource, target, status});
  }
  const resources = {};
  const list = [];
  const transfers = [];
  for (const [resource, holders] of groups) {
    const evaluated = holders.map(holder => {
      const targetReadout = readback.targets[holder.target];
      const routeStates = targetReadout ? targetReadout.routes : {};
      const interpretPorts = graph.routes.flatMap(route =>
        route.ports.filter(port => port.target === holder.target && port.channel === 'interpret'));
      const interpretExecutable = interpretPorts.some(port => port.executable);
      const confirmedRouteIds = Object.entries(routeStates)
        .filter(([, info]) => info.state === 'confirmed' || info.state === 'retained')
        .map(([routeId]) => routeId);
      const liveRouteIds = graph.routes
        .filter(route => route.state !== 'blocked' &&
          route.ports.some(port => port.target === holder.target && port.executable))
        .map(route => route.id);
      // 读回确认/保留上一组，或端口仍可执行且该线路没有编译错误，才算本频道
      // 仍能听到解释；仅“候选图已接通”不能证明观众端还在收，因此不算健康。
      const routeCompiled = liveRouteIds.length > 0 && graph.routes
        .filter(route => liveRouteIds.includes(route.id))
        .every(route => !route.problems.some(item => item.severity === 'error'));
      const healthy = interpretExecutable && Boolean(targetReadout) && (
        targetReadout.state === 'confirmed' ||
        targetReadout.state === 'retained' ||
        (targetReadout.state !== 'degraded' && routeCompiled));
      return {
        ...holder,
        healthy,
        interpretExecutable,
        confirmedRouteIds,
        liveRouteIds,
        targetState: targetReadout ? targetReadout.state : 'unconfirmed',
      };
    });
    const deciding = readback.view !== 'candidate';
    const healthy = evaluated.filter(entry => entry.healthy);
    const degraded = evaluated.filter(entry => !entry.healthy);
    for (const entry of evaluated) {
      let action;
      let reason;
      if (!deciding) {
        action = 'pending';
        reason = '候选图只说明端口接通；公用解释通道是否移交取决于接收端实际读回';
      } else if (entry.healthy) {
        action = 'hold';
        reason = '公用解释通道在本频道仍可用（' +
          (entry.confirmedRouteIds.length ? '回执确认 ' + entry.confirmedRouteIds.join('、') : '端口仍可执行') + '）';
      } else if (healthy.length > 0) {
        action = 'hand-over';
        reason = '本频道临时降级（' + entry.targetState + '），公用解释通道留给仍直播的 ' +
          healthy.map(item => targetLabel(item.target)).join('、') + ' 继续';
      } else {
        action = 'degrade';
        reason = '所有持有者都已降级，公用解释通道没有可继续的频道，只能整体降级';
      }
      const record = {
        resource,
        target: entry.target,
        status: entry.status,
        action,
        keepFor: action === 'hand-over' ? healthy.map(item => item.target) : [],
        reason,
        targetState: entry.targetState,
        confirmedRouteIds: entry.confirmedRouteIds,
        liveRouteIds: entry.liveRouteIds,
      };
      list.push(record);
      if (!resources[resource]) resources[resource] = [];
      resources[resource].push(record);
      if (action === 'hand-over') {
        transfers.push({
          resource,
          from: entry.target,
          to: healthy.map(item => item.target),
          message: '把公用解释通道从 ' + targetLabel(entry.target) + ' 移交给 ' +
            healthy.map(item => targetLabel(item.target)).join('、'),
        });
      }
    }
  }
  return {resources, list, transfers};
}
