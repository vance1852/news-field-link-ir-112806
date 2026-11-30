import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProgram, mergePrograms, resolveSignal, withSourceOverrides} from './src/program.mjs';
import {findConversion, checkConversion} from './src/formats.mjs';
import {runBundle} from './src/run.mjs';

const FIXTURE_PROGRAM = `source A live audio(2) latency 3
source B replay audio(2) latency 1
source I live audio(1) latency 4
route news = group(A,I) fallback B
`;

function scenario(overrides = {}) {
  return {
    targets: {tv: {simultaneous: 3, max_delay: 12}, web: {simultaneous: 2, max_delay: 7}},
    routes: [['A', 'I', 'g1'], ['B', 'I', 'g2']],
    returns: [['tv', 'g1', 1, 'audio'], ['tv', 'g2', 2, 'video'], ['web', 'g1', 1, 'both']],
    leases: [['interpret', 'tv', 'live'], ['interpret', 'web', 'live']],
    conversions: [
      {from: 'audio(2)', to: 'audio(1)', delay: 2, drops: ['right']},
      {from: 'audio(1)', to: 'audio(2)', delay: 5, drops: []},
    ],
    targetInputs: {tv: {main: 'audio(2)', interpret: 'audio(2)'}, web: {main: 'audio(1)', interpret: 'audio(1)'}},
    ...overrides,
  };
}

function run(program, overrides, options = {}) {
  return runBundle({program, scenario: scenario(overrides)}, options);
}

test('解析有方向的信号、声道组与备用信号', () => {
  const program = parseProgram(FIXTURE_PROGRAM, {namespace: 'late'});
  assert.equal(program.signals.get('A').kind, 'live');
  assert.equal(program.signals.get('B').replayOnly, true);
  assert.equal(program.signals.get('I').audio, 1);
  assert.deepEqual(program.routes[0].group, ['A', 'I']);
  assert.equal(program.routes[0].fallback, 'B');
});

test('解析错误带源行号', () => {
  assert.throws(() => parseProgram('source A live audio(2) latency 3\nbogus line\n'), /program.txt:2/u);
  assert.throws(() => parseProgram('source A live audio(2)\n'), /缺少 latency/u);
  assert.throws(() => parseProgram('source A audio(2) latency 1\n'), /live 或 replay/u);
  // 未声明的引用留给编译期按作用域解析并定位，解析器不擅自判死。
  const program = parseProgram('route r = group(A) fallback B\n');
  assert.equal(program.routes[0].group[0], 'A');
});

test('合并栏目时同名标识只在各自作用域生效', () => {
  const late = parseProgram('source A live audio(2) latency 3\nsource B replay audio(2) latency 1\nroute news = group(A,B) fallback B\n', {namespace: 'late'});
  const sports = parseProgram('source A live audio(2) latency 9\nsource B replay audio(2) latency 1\nroute sports = group(A,B) fallback B\n', {namespace: 'sports'});
  const model = mergePrograms([late, sports]);
  assert.equal(model.signalsById.get('A').length, 2);
  assert.equal(model.conflicts.length, 2);
  assert.equal(resolveSignal(model, 'A', 'late').signal.latency, 3);
  assert.equal(resolveSignal(model, 'A', 'sports').signal.latency, 9);
  assert.equal(resolveSignal(model, 'A').error, 'ambiguous');
  assert.equal(resolveSignal(model, 'A', 'missing').error, 'unknown');
});

test('替换信号源只改指定作用域', () => {
  const late = parseProgram('source A live audio(2) latency 3\nsource B replay audio(2) latency 1\nroute news = group(A,B) fallback B\n', {namespace: 'late'});
  const sports = parseProgram('source A live audio(2) latency 9\nsource B replay audio(2) latency 1\nroute sports = group(A,B) fallback B\n', {namespace: 'sports'});
  const model = withSourceOverrides(mergePrograms([late, sports]), {'late:A': {latency: 0}});
  assert.equal(resolveSignal(model, 'A', 'late').signal.latency, 0);
  assert.equal(resolveSignal(model, 'A', 'sports').signal.latency, 9);
  assert.throws(() => withSourceOverrides(model, {'late:A': {kind: 'live', replayOnly: true}}), /回看标识/u);
});

test('转换器只在声明过时可用，并检查丢声道与输出声道', () => {
  const conversions = [{from: 'audio(2)', to: 'audio(1)', delay: 2, drops: ['right']}];
  assert.equal(findConversion(conversions, 'audio(2)', 'audio(1)').delay, 2);
  assert.equal(findConversion(conversions, 'audio(1)', 'audio(2)'), null);
  assert.equal(checkConversion(conversions[0], 'audio(2)', 'audio(1)').ok, true);
  const badDrop = {from: 'audio(2)', to: 'audio(1)', delay: 1, drops: ['center']};
  assert.equal(checkConversion(badDrop, 'audio(2)', 'audio(1)').problems[0].code, 'conversion-drop-unavailable');
  const shortfall = {from: 'audio(2)', to: 'audio(1)', delay: 1, drops: []};
  assert.equal(checkConversion(shortfall, 'audio(2)', 'audio(2)').problems[0].code, 'channel-shortfall');
});

test('候选图的端口接通不等于观众端听到新组', () => {
  const candidate = run(FIXTURE_PROGRAM);
  assert.equal(candidate.graph.routes[0].state, 'live');
  assert.equal(candidate.readback.targets.tv.state, 'unconfirmed');
  assert.equal(candidate.readback.targets.tv.routes.news.state, 'connected');
  assert.match(candidate.readback.targets.tv.routes.news.reason, /连线完成/u);
  // 候选视图不生成实际桥接，也不把端口占用算成真实播出。
  assert.equal(candidate.occupancy.byTarget.tv.onAir, false);
  assert.equal(candidate.leases.list[0].action, 'pending');
});

test('演练视图按真实回执确认同声道组', () => {
  const exercise = run(FIXTURE_PROGRAM, {}, {view: 'exercise'});
  assert.equal(exercise.readback.targets.web.state, 'confirmed');
  assert.equal(exercise.readback.targets.web.confirmedGroup, 'g1');
  assert.equal(exercise.occupancy.byTarget.web.onAir, true);
});

test('旧批次的两个回执分别来自已拆开的连接时不能组成新切换', () => {
  const exercise = run(FIXTURE_PROGRAM, {}, {view: 'exercise'});
  const tv = exercise.readback.targets.tv;
  assert.equal(tv.state, 'degraded');
  assert.equal(tv.confirmedGroup, null);
  const evidence = tv.routes.news.splitEvidence.map(item => item.code);
  assert.ok(evidence.includes('old-batch-split'));
});

test('有上一组确证信号时保留上一组而不是强行确认', () => {
  const exercise = run(FIXTURE_PROGRAM, {
    repeat: {lastConfirmed: {tv: 'g0'}},
  }, {view: 'exercise'});
  const tv = exercise.readback.targets.tv;
  assert.equal(tv.state, 'retained');
  assert.equal(tv.retainedGroup, 'g0');
});

test('公用解释通道在一个频道降级时留给另一个频道', () => {
  const exercise = run(FIXTURE_PROGRAM, {}, {view: 'exercise'});
  const tvLease = exercise.leases.list.find(lease => lease.target === 'tv');
  const webLease = exercise.leases.list.find(lease => lease.target === 'web');
  assert.equal(tvLease.action, 'hand-over');
  assert.deepEqual(tvLease.keepFor, ['web']);
  assert.equal(webLease.action, 'hold');
  assert.equal(exercise.leases.transfers.length, 1);
});

test('所有持有者都降级时公用解释通道整体降级', () => {
  const exercise = run(FIXTURE_PROGRAM, {
    returns: [['tv', 'g1', 1, 'audio'], ['web', 'g1', 1, 'audio']],
  }, {view: 'exercise'});
  for (const lease of exercise.leases.list) assert.equal(lease.action, 'degrade');
  assert.equal(exercise.leases.transfers.length, 0);
});

test('回看标识不能给直播画面，编译给出可定位原因', () => {
  const program = `source A live audio(2) latency 3
source B replay audio(2) latency 1
route news = group(A,B) fallback B
`;
  const result = run(program, {routes: []});
  const route = result.graph.routes[0];
  assert.equal(route.state, 'degraded');
  const codes = route.problems.map(problem => problem.code);
  assert.ok(codes.includes('replay-only-port'));
  const interpret = route.ports.find(port => port.channel === 'interpret');
  assert.equal(interpret.state, 'blocked');
  assert.equal(interpret.executable, false);
  assert.match(interpret.reason, /回看标识/u);
  // 同目标另一路的节目段仍然独立可执行。
  const main = route.ports.find(port => port.channel === 'main');
  assert.equal(main.state, 'independent');
  assert.equal(main.executable, true);
});

test('备用节点只有回看标识不能作为直播备用信号', () => {
  const program = `source A live audio(2) latency 3
source I live audio(1) latency 4
source Backup replay audio(2) latency 2
route news = group(A,I) fallback Backup
`;
  const result = run(program, {routes: []});
  const route = result.graph.routes[0];
  assert.equal(route.fallback.signal.replayOnly, true);
  assert.equal(route.state, 'live');
  const fallbackPort = route.ports.find(port => port.channel === 'main');
  assert.equal(fallbackPort.fallback.replayOnly, true);
});

test('采用 live 信号作 fallback 会被拒绝', () => {
  const program = `source A live audio(2) latency 3
source I live audio(1) latency 4
source Backup live audio(2) latency 2
route news = group(A,I) fallback Backup
`;
  const result = run(program, {routes: []});
  const codes = result.graph.routes[0].problems.map(problem => problem.code);
  assert.ok(codes.includes('fallback-not-replay'));
});

test('无法保持现场时序时给出线路/目标/通道定位与恢复建议', () => {
  const program = 'source A live audio(2) latency 3\nsource I live audio(1) latency 4\nsource B replay audio(2) latency 1\nroute news = group(A,I) fallback B\n';
  const result = runBundle({program, scenario: scenario({targets: {tv: {simultaneous: 3, max_delay: 4}, web: {simultaneous: 2, max_delay: 7}}})});
  const route = result.graph.routes[0];
  const problem = route.problems.find(item => item.code === 'timing-exceeded');
  assert.ok(problem);
  assert.equal(problem.route, 'news');
  assert.equal(problem.target, 'tv');
  assert.equal(problem.channel, 'interpret');
  assert.equal(problem.line, 2);
  assert.equal(route.ports.find(port => port.target === 'tv' && port.channel === 'interpret').line, 4);
  assert.ok(problem.message.includes('max_delay'));
  const interpret = route.ports.find(port => port.target === 'tv' && port.channel === 'interpret');
  assert.equal(interpret.executable, false);
  assert.ok(interpret.recovery.length > 0);
  assert.ok(interpret.recovery.every(option => !/负|-\d/u.test(option.message)),
    '恢复建议不能出现负延迟');
  assert.ok(interpret.recovery.some(option => option.kind === 'raise-budget'));
  // 仍可执行的节目段（电视主声道等）保留。
  const kept = result.graph.segments.filter(segment => segment.executable);
  assert.ok(kept.length >= 2);
});

test('成组关系超过 simultaneous 时给出目标级原因，独立段仍可执行', () => {
  const program = 'source A live audio(2) latency 3\nsource I live audio(1) latency 4\nsource B replay audio(2) latency 1\nroute news = group(A,I) fallback B\n';
  const result = runBundle({program, scenario: scenario({targets: {tv: {simultaneous: 1, max_delay: 12}, web: {simultaneous: 2, max_delay: 7}}})});
  const route = result.graph.routes[0];
  const problem = route.problems.find(item => item.code === 'group-capacity-exceeded');
  assert.ok(problem);
  assert.equal(problem.target, 'tv');
  const tvPorts = route.ports.filter(port => port.target === 'tv');
  assert.ok(tvPorts.every(port => port.state === 'independent' && port.executable));
  const webPorts = route.ports.filter(port => port.target === 'web');
  assert.ok(webPorts.every(port => port.state === 'grouped'));
});

test('合法反馈与不能开机的即刻环要区分', () => {
  const base = 'source A live audio(2) latency 3\nsource I live audio(1) latency 4\nsource B replay audio(2) latency 1\nroute news = group(A,I) fallback B\n';
  const legal = runBundle({program: base + 'feedback news tv main after\n', scenario: scenario({routes: []})});
  assert.deepEqual(legal.graph.loops.map(loop => loop.kind), ['legal']);
  assert.equal(legal.graph.routes[0].state, 'live');

  const immediate = runBundle({program: base + 'feedback news tv main before\n', scenario: scenario({routes: []})});
  assert.deepEqual(immediate.graph.loops.map(loop => loop.kind), ['immediate']);
  const route = immediate.graph.routes[0];
  assert.equal(route.state, 'degraded');
  const blocked = route.ports.filter(port => port.state === 'blocked');
  assert.equal(blocked.length, 2);
  assert.ok(blocked.every(port => port.reason.includes('即刻环')));
  // 另一个目标不受影响。
  const web = route.ports.filter(port => port.target === 'web');
  assert.ok(web.every(port => port.state === 'grouped' && port.executable));
});

test('复跑可用新配置、替换信号源与实际回执', () => {
  const result = run(FIXTURE_PROGRAM, {}, {
    view: 'rerun',
    overrides: {
      sources: {A: {audio: 1, latency: 1}},
      returns: [['tv', 'g1', 3, 'both'], ['web', 'g1', 3, 'both']],
    },
  });
  assert.equal(result.readback.targets.tv.state, 'confirmed');
  assert.equal(result.readback.targets.web.state, 'confirmed');
  const tvMain = result.graph.segments.find(segment => segment.target === 'tv' && segment.channel === 'main');
  assert.equal(tvMain.format, 'audio(2)');
  assert.equal(tvMain.delay, 6);
  const webMain = result.graph.segments.find(segment => segment.target === 'web' && segment.channel === 'main');
  assert.equal(webMain.delay, 1);
});

test('拆开的连接不会被拼成新切换', () => {
  const result = run(FIXTURE_PROGRAM, {
    returns: [['tv', 'g1', 3, 'both'], ['web', 'g1', 3, 'both']],
  }, {view: 'exercise', detached: ['port:news@tv/main']});
  const tv = result.readback.targets.tv;
  assert.equal(tv.state, 'degraded');
  assert.equal(tv.confirmedGroup, null);
  assert.ok(tv.routes.news.splitEvidence.some(item => item.code === 'detached-connection'));
});

test('同一批次互斥的完整回执不能判定新组', () => {
  const result = run(FIXTURE_PROGRAM, {
    returns: [['tv', 'g1', 5, 'both'], ['tv', 'g2', 5, 'both']],
  }, {view: 'exercise'});
  const tv = result.readback.targets.tv;
  assert.equal(tv.state, 'degraded');
  assert.ok(tv.routes.news.splitEvidence.some(item => item.code === 'batch-conflict'));
});

test('候选与演练视图都可重复运行且结果一致', () => {
  const a = run(FIXTURE_PROGRAM, {}, {view: 'exercise'});
  const b = run(FIXTURE_PROGRAM, {}, {view: 'exercise'});
  assert.deepEqual(
    a.graph.segments.map(segment => [segment.port, segment.state, segment.format, segment.delay]),
    b.graph.segments.map(segment => [segment.port, segment.state, segment.format, segment.delay]),
  );
  assert.deepEqual(a.readback, b.readback);
});

test('场景字段校验给出可定位错误', () => {
  const invalid = scenario({returns: [['tv', 'g1', 1, 'telepathy']]});
  assert.throws(() => runBundle({program: FIXTURE_PROGRAM, scenario: invalid}), /returns\[0\]/u);
  const badTarget = scenario({leases: [['interpret', 'radio', 'live']]});
  assert.throws(() => runBundle({program: FIXTURE_PROGRAM, scenario: badTarget}), /leases\[0\]/u);
});

test('timing off 的线路不能给出直播输出', () => {
  const program = FIXTURE_PROGRAM.replace('fallback B', 'fallback B timing off');
  const result = runBundle({program, scenario: scenario({routes: []})});
  const route = result.graph.routes[0];
  assert.equal(route.state, 'blocked');
  assert.ok(route.problems.some(problem => problem.code === 'timing-disabled'));
  assert.ok(route.ports.every(port => port.state === 'blocked' && !port.executable));
});
