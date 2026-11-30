// 文本报告：编译原因、可执行节目段、实际读回、占用与公用解释通道移交。
// 只描述演练数据，不包含真实媒体或设备地址。

import {targetLabel, channelLabel} from './layout.mjs';

const STATE_LABELS = {
  live: '可成组直播',
  degraded: '降级',
  blocked: '阻断',
  grouped: '成组',
  independent: '独立保留',
  connected: '已接通（未读回）',
  confirmed: '回执确认',
  retained: '保留上一组',
  unconfirmed: '未确认',
};

function stateLabel(state) {
  return STATE_LABELS[state] || state;
}

function line(text = '') {
  return text;
}

export function renderText(output, options = {}) {
  const graph = output.graph;
  const out = [];
  const routes = graph.routes.filter(route => !options.route || route.id === options.route);

  out.push('视图：' + output.view);
  out.push('目标：' + graph.targets.map(target => {
    const config = targetConfig(graph, target);
    return targetLabel(target) + '（simultaneous=' + config.simultaneous + '，max_delay=' +
      config.max_delay + '）';
  }).join('；'));
  out.push('');

  out.push('一、线路编译');
  if (routes.length === 0) out.push(line('  （没有可显示的线路）'));
  for (const route of routes) {
    out.push('  ' + route.id + '（作用域 ' + route.scope + '，源行 ' + route.line + '）：' +
      stateLabel(route.state) + (route.groupTag ? '，组 ' + route.groupTag : ''));
    for (const member of route.members) {
      const signal = member.signal;
      out.push('    组内信号 ' + member.id + '：' +
        (signal
          ? signal.kind + ' audio(' + signal.audio + ') 延迟 ' + signal.latency +
            '（作用域 ' + signal.scope + '）'
          : '无法解析（' + member.error + '）'));
    }
    if (route.fallback) {
      const signal = route.fallback.signal;
      out.push('    备用信号 ' + route.fallback.id + '：' +
        (signal
          ? (signal.replayOnly ? '回看标识' : '不是回看标识') + ' audio(' + signal.audio + ')' +
            ' 延迟 ' + signal.latency
          : '无法解析（' + route.fallback.error + '）'));
    }
    const errors = route.problems.filter(problem => problem.severity === 'error');
    if (errors.length) {
      out.push('    无法保持的原因：');
      for (const problem of errors) {
        out.push('      - [' + problem.code + '] ' + problem.message +
          (problem.line ? '（源行 ' + problem.line + '）' : ''));
      }
    }
    for (const target of route.targets) {
      const ports = route.ports.filter(port => port.target === target.target);
      out.push('    ' + targetLabel(target.target) + '：成组状态 ' + stateLabel(target.groupState));
      for (const port of ports) {
        out.push('      ' + channelLabel(port.channel) + '：' + stateLabel(port.state) +
          '，' + (port.executable ? port.outputFormat + '，延迟 ' + port.delay : '无法执行') +
          (port.reason ? '（' + port.reason + '）' : ''));
        if (port.conversion) {
          out.push('        转换 ' + port.conversion.from + '→' + port.conversion.to +
            '，延迟 ' + port.conversion.delay +
            (port.conversion.drops.length ? '，丢 ' + port.conversion.drops.join('、') : ''));
        }
      }
    }
  }
  out.push('');

  out.push('二、实际读回');
  for (const target of graph.targets) {
    const readout = output.readback.targets[target];
    out.push('  ' + targetLabel(target) + '：' + stateLabel(readout.state) +
      (readout.confirmedGroup ? '（组 ' + readout.confirmedGroup + '）' : '') +
      (readout.retainedGroup ? '（保留组 ' + readout.retainedGroup + '）' : ''));
    for (const [routeId, info] of Object.entries(readout.routes)) {
      if (options.route && routeId !== options.route) continue;
      out.push('    ' + routeId + '：' + stateLabel(info.state) +
        (info.group ? '，组 ' + info.group : '') +
        (info.batch ? '，批次 ' + info.batch : ''));
      if (info.reason) out.push('      ' + info.reason);
      if (info.splitEvidence && info.splitEvidence.length) {
        for (const evidence of info.splitEvidence) {
          out.push('      拆线证据 [' + evidence.code + ']：批次 ' + evidence.batches.join('、'));
        }
      }
    }
  }
  out.push('');

  out.push('三、输出占用');
  for (const target of graph.targets) {
    const entry = output.occupancy.byTarget[target];
    out.push('  ' + targetLabel(target) + '：占用 ' +
      (entry.occupiedChannels.length ? entry.occupiedChannels.join('、') : '无') +
      '；真实播出 ' + (entry.onAir ? '是' : '否') +
      (entry.confirmedGroup ? '（组 ' + entry.confirmedGroup + '）' : ''));
  }
  out.push('');

  out.push('四、可执行节目段');
  const segments = graph.segments.filter(segment => !options.route || segment.route === options.route);
  const executable = segments.filter(segment => segment.executable);
  if (executable.length === 0) out.push('  （没有可执行的节目段）');
  for (const segment of executable) {
    out.push('  ' + segment.route + ' → ' + targetLabel(segment.target) + '/' +
      channelLabel(segment.channel) + '：' + segment.format + '，延迟 ' + segment.delay +
      '/' + segment.budget + '，' + stateLabel(segment.state));
  }
  const blocked = segments.filter(segment => !segment.executable);
  if (blocked.length) {
    out.push('  无法执行的段：');
    for (const segment of blocked) {
      out.push('    ' + segment.route + ' → ' + targetLabel(segment.target) + '/' +
        channelLabel(segment.channel) + '：' + segment.reason);
      for (const option of segment.recovery) {
        out.push('      接回/修复：' + option.message);
      }
    }
  }
  out.push('');

  out.push('五、公用解释通道');
  if (output.leases.list.length === 0) out.push('  （没有声明公用资源）');
  for (const lease of output.leases.list) {
    out.push('  ' + lease.resource + ' → ' + targetLabel(lease.target) + '：' +
      leaseLabel(lease.action) + '；' + lease.reason);
  }
  if (output.leases.transfers.length) {
    for (const transfer of output.leases.transfers) {
      out.push('  移交给 ' + transfer.to.map(targetLabel).join('、'));
    }
  }
  out.push('');

  if (graph.loops.length) {
    out.push('六、反馈与环');
    for (const loop of graph.loops) {
      out.push('  ' + loop.kind + '：' + loop.path.join(' → '));
      if (loop.message) out.push('    ' + loop.message);
    }
    out.push('');
  }

  return out.join('\n');
}

function leaseLabel(action) {
  if (action === 'hold') return '保持';
  if (action === 'hand-over') return '移交';
  if (action === 'degrade') return '整体降级';
  if (action === 'pending') return '待读回';
  return action;
}

function targetConfig(graph, targetId) {
  const route = graph.routes[0];
  const record = route && route.targets.find(item => item.target === targetId);
  return {
    simultaneous: record ? record.simultaneous : '?',
    max_delay: record ? record.maxDelay : '?',
  };
}
