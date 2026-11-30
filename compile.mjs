#!/usr/bin/env node
// 节目连线图编译与演练入口。
//
//   node compile.mjs                          编译 fixtures，输出候选视图
//   node compile.mjs --view exercise          按实际回执核对读回
//   node compile.mjs --view rerun             用替换信号源与演练回执复跑
//   node compile.mjs --dir <目录>             读取同结构目录中的另一份交换资料
//   node compile.mjs --route news             只看一条线路
//   node compile.mjs --detach <端口>          模拟已拆开的连接（可重复）
//   node compile.mjs --overrides <文件>       复跑覆盖：目标/接收格式/转换/替换信号源/回执
//   node compile.mjs --json                   输出机器可读结果

import {readFile} from 'node:fs/promises';
import {readBundle} from './bundle.mjs';
import {runBundle, VIEWS} from './src/run.mjs';
import {renderText} from './src/report.mjs';

function parseArgs(argv) {
  const options = {view: 'candidate', json: false, dir: 'fixtures', route: null, detach: [], overrides: null};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--view') options.view = argv[++index];
    else if (arg === '--dir') options.dir = argv[++index];
    else if (arg === '--route') options.route = argv[++index];
    else if (arg === '--detach') options.detach.push(argv[++index]);
    else if (arg === '--overrides') options.overrides = argv[++index];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error('未知参数 ' + arg);
  }
  return options;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  fail(error.message);
}
if (options.help) {
  console.log('用法：node compile.mjs [--view candidate|exercise|rerun] [--route <线路>] [--dir <目录>] [--detach <端口>] [--overrides <文件>] [--json]');
  process.exit(0);
}
if (!VIEWS.includes(options.view)) {
  fail('视图必须是 ' + VIEWS.join('、') + '，得到 ' + options.view);
}

const bundle = await readBundle(options.dir);
let overrides = {};
if (options.overrides) {
  try {
    overrides = JSON.parse(await readFile(options.overrides, 'utf8'));
  } catch (error) {
    fail('无法读取复跑覆盖 ' + options.overrides + '：' + error.message);
  }
}
let result;
try {
  result = runBundle(
    {program: bundle.source, scenario: bundle.data},
    {
      view: options.view,
      detached: options.detach.length ? options.detach : undefined,
      overrides,
    },
  );
} catch (error) {
  fail(error.message);
}

if (options.route) {
  const known = result.graph.routes.some(route => route.id === options.route);
  if (!known) fail('没有线路 ' + options.route + '（可用：' +
    result.graph.routes.map(route => route.id).join('、') + '）');
}

if (options.json) {
  console.log(JSON.stringify(toJson(result, options.route), null, 2));
} else {
  console.log(renderText(result, {route: options.route}));
}

function toJson(output, routeId) {
  const graph = output.graph;
  const routes = graph.routes.filter(route => !routeId || route.id === routeId);
  return {
    view: output.view,
    wait: graph.segments.filter(segment => segment.executable)
      .reduce((total, segment) => total + segment.delay, 0),
    targets: graph.targets.map(target => {
      const readout = output.readback.targets[target];
      return {
        target,
        state: readout.state,
        confirmedGroup: readout.confirmedGroup,
        retainedGroup: readout.retainedGroup,
        onAir: output.occupancy.byTarget[target].onAir,
        occupied: output.occupancy.byTarget[target].occupiedChannels,
      };
    }),
    routes: routes.map(route => ({
      id: route.id,
      scope: route.scope,
      line: route.line,
      state: route.state,
      groupTag: route.groupTag,
      targets: route.targets.map(target => ({
        target: target.target,
        groupState: target.groupState,
        simultaneous: target.simultaneous,
        maxDelay: target.maxDelay,
      })),
      ports: route.ports.map(port => ({
        id: port.id,
        channel: port.channel,
        target: port.target,
        state: port.state,
        grouped: port.grouped,
        executable: port.executable,
        source: port.source ? port.source.id + '@' + port.source.scope : null,
        expectedFormat: port.expectedFormat,
        outputFormat: port.outputFormat,
        delay: port.delay,
        reason: port.reason,
      })),
      problems: route.problems,
    })),
    segments: graph.segments
      .filter(segment => !routeId || segment.route === routeId)
      .map(segment => ({
        route: segment.route,
        target: segment.target,
        channel: segment.channel,
        port: segment.port,
        state: segment.state,
        grouped: segment.grouped,
        format: segment.format,
        delay: segment.delay,
        budget: segment.budget,
        group: segment.group,
        reason: segment.reason,
        recovery: segment.recovery,
      })),
    loops: graph.loops,
    blocked: graph.routes.filter(route => !routeId || route.id === routeId)
      .flatMap(route => route.problems.filter(problem => problem.severity === 'error'))
      .map(problem => ({code: problem.code, route: problem.route, target: problem.target || null,
        channel: problem.channel || null, line: problem.line, message: problem.message})),
    recovery: output.recovery,
    readback: routeId
      ? Object.fromEntries(Object.entries(output.readback.targets).map(([target, entry]) => [target, {
        state: entry.state,
        confirmedGroup: entry.confirmedGroup,
        route: entry.routes[routeId] || null,
      }]))
      : output.readback.targets,
    leases: output.leases.list,
    transfers: output.leases.transfers,
    occupancy: routeId ? undefined : output.occupancy,
  };
}
