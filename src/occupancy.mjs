// 播出占用：哪些输出端口真正占用目标通道，哪些只是候选连线。
// 降级时占用要能说明是否还能接回现场。

import {targetLabel, channelLabel} from './layout.mjs';

/**
 * @param {object} graph buildGraph()
 * @param {object} readback evaluateReadback()
 */
export function computeOccupancy(graph, readback) {
  const byTarget = {};
  for (const target of graph.targets) {
    const ports = graph.routes.flatMap(route =>
      route.ports.filter(port => port.target === target).map(port => ({
        port: port.id,
        route: route.id,
        channel: port.channel,
        executable: port.executable,
        grouped: port.grouped,
        state: port.state,
        format: port.outputFormat,
        delay: port.delay,
        reason: port.reason,
      })));
    const used = ports.filter(port => port.executable);
    const readout = readback.targets[target];
    byTarget[target] = {
      target,
      label: targetLabel(target),
      ports,
      occupied: used.map(port => port.port),
      occupiedChannels: used.map(port => channelLabel(port.channel)),
      readoutState: readout ? readout.state : 'unconfirmed',
      confirmedGroup: readout ? readout.confirmedGroup : null,
      // 真正播出以回执为准：只有端口可执行且该目标有确证/保留组才算真实播出。
      onAir: readout ? readout.state === 'confirmed' || readout.state === 'retained' : false,
    };
  }
  const totals = {
    ports: Object.values(byTarget).reduce((sum, entry) => sum + entry.ports.length, 0),
    occupied: Object.values(byTarget).reduce((sum, entry) => sum + entry.occupied.length, 0),
    onAirTargets: Object.values(byTarget).filter(entry => entry.onAir).map(entry => entry.target),
  };
  return {byTarget, totals};
}
