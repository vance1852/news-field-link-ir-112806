// program.txt 的读取：声明有方向的信号、声道组与备用信号。
// 解析错误带行号；同名标识只在各自作用域生效，不做全局提升。

function tokenize(line) {
  const pattern = /([()=,])|([^\s()=,]+)/gu;
  const tokens = [];
  for (const match of line.matchAll(pattern)) {
    tokens.push({kind: match[1] ? 'punct' : 'word', value: match[1] || match[2]});
  }
  return tokens;
}

function fail(lineNo, lineText, message) {
  const error = new Error('program.txt:' + lineNo + ' ' + message);
  error.line = lineNo;
  error.lineText = lineText;
  throw error;
}

class Cursor {
  constructor(tokens, lineNo, lineText) {
    this.tokens = tokens;
    this.index = 0;
    this.lineNo = lineNo;
    this.lineText = lineText;
  }

  peek() {
    return this.tokens[this.index] || null;
  }

  next() {
    return this.tokens[this.index++] || null;
  }

  word(what) {
    const token = this.next();
    if (!token || token.kind !== 'word') fail(this.lineNo, this.lineText, '缺少' + what);
    return token.value;
  }

  punct(value, what) {
    const token = this.next();
    if (!token || token.kind !== 'punct' || token.value !== value) {
      fail(this.lineNo, this.lineText, '缺少 ' + what);
    }
  }
}

const AUDIO = /^audio\(([1-9][0-9]*)\)$/u;
const COUNT = /^(?:0|[1-9][0-9]*)$/u;
const ID = /^[A-Za-z][A-Za-z0-9_.-]*$/u;

/** @param {string|Buffer} source @param {{namespace?: string, id?: string}} [options] */
export function parseProgram(source, options = {}) {
  const namespace = options.namespace || 'program';
  const text = Buffer.isBuffer(source) ? source.toString('utf8') : String(source);
  const signals = new Map();
  const routes = new Map();
  const feedback = [];
  const lines = text.split(/\r?\n/u);

  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const line = raw.replace(/#.*/u, '').trim();
    if (!line) return;
    const cursor = new Cursor(tokenize(line), lineNo, line);
    const head = cursor.word('声明关键字');

    if (head === 'source') {
      const id = cursor.word('信号标识');
      if (!ID.test(id)) fail(lineNo, line, '信号标识 ' + id + ' 不合法');
      if (signals.has(id)) fail(lineNo, line, '作用域 ' + namespace + ' 内重复的信号标识 ' + id);
      let kind = null;
      let replayOnly = false;
      let audio;
      let latency = null;
      while (cursor.peek()) {
        const key = cursor.word('信号属性');
        if (key === 'live' || key === 'replay') {
          if (kind !== null) fail(lineNo, line, '信号 ' + id + ' 的 live/replay 只能出现一次');
          kind = key;
        } else if (key === 'audio') {
          cursor.punct('(', 'audio 的 (');
          const count = cursor.word('声道数');
          cursor.punct(')', 'audio 的 )');
          if (!/^[1-9][0-9]*$/u.test(count)) fail(lineNo, line, 'audio 的声道数必须为正整数');
          audio = Number(count);
        } else if (key === 'latency') {
          const value = cursor.word('延迟');
          if (!COUNT.test(value)) fail(lineNo, line, 'latency 必须为非负整数');
          latency = Number(value);
        } else if (key === 'replay_only') {
          replayOnly = true;
        } else {
          fail(lineNo, line, '未知的信号属性 ' + key);
        }
      }
      if (kind === null) fail(lineNo, line, '信号 ' + id + ' 缺少 live 或 replay');
      if (audio === undefined) fail(lineNo, line, '信号 ' + id + ' 缺少 audio(n)');
      if (latency === null) fail(lineNo, line, '信号 ' + id + ' 缺少 latency');
      if (replayOnly && kind !== 'replay') {
        fail(lineNo, line, '只有 replay 信号可以有回看标识 replay_only');
      }
      signals.set(id, {
        id,
        scope: namespace,
        kind,
        // 备用节点接口可以相同，但只有回看标识，不能给直播画面。
        replayOnly: kind === 'replay' || replayOnly,
        audio,
        latency,
        line: lineNo,
        lineText: line,
      });
      return;
    }

    if (head === 'route') {
      const id = cursor.word('线路标识');
      if (!ID.test(id)) fail(lineNo, line, '线路标识 ' + id + ' 不合法');
      if (routes.has(id)) fail(lineNo, line, '作用域 ' + namespace + ' 内重复的线路标识 ' + id);
      cursor.punct('=', 'route 的 =');
      const route = {
        id, label: id, scope: namespace, group: [], fallback: null,
        timing: 'live', line: lineNo, lineText: line,
      };
      while (cursor.peek()) {
        const key = cursor.word('线路属性');
        if (key === 'group') {
          cursor.punct('(', 'group 的 (');
          if (cursor.peek() && cursor.peek().value === ')') {
            cursor.next();
          } else {
            for (;;) {
              route.group.push(cursor.word('组内信号'));
              if (cursor.peek() && cursor.peek().value === ',') {
                cursor.next();
                continue;
              }
              break;
            }
            cursor.punct(')', 'group 的 )');
          }
        } else if (key === 'fallback') {
          if (route.fallback !== null) fail(lineNo, line, '线路 ' + id + ' 的 fallback 只能出现一次');
          route.fallback = cursor.word('备用信号');
        } else if (key === 'sync' || key === 'control') {
          const value = cursor.word(key + ' 的取值');
          if (!COUNT.test(value)) fail(lineNo, line, key + ' 必须为非负整数');
          route[key] = Number(value);
        } else if (key === 'timing') {
          const value = cursor.word('timing 的取值');
          if (!['live', 'off', 'none'].includes(value)) {
            fail(lineNo, line, 'timing 必须是 live、off 或 none');
          }
          route.timing = value === 'live' ? 'live' : 'off';
        } else {
          fail(lineNo, line, '未知的线路属性 ' + key);
        }
      }
      if (route.group.length === 0) fail(lineNo, line, '线路 ' + id + ' 的 group 不能为空');
      routes.set(id, route);
      return;
    }

    if (head === 'feedback') {
      // feedback <route> <target> <channel> after|before
      // after 是合法反馈（可在端口输出后拆开）；before 是开机即闭合的环。
      const routeId = cursor.word('反馈所属线路');
      const targetId = cursor.word('反馈目标');
      const channel = cursor.word('反馈通道');
      const at = cursor.word('反馈接点');
      if (!['after', 'before'].includes(at)) fail(lineNo, line, '反馈接点必须是 after 或 before');
      if (!['main', 'interpret'].includes(channel)) fail(lineNo, line, '反馈通道必须是 main 或 interpret');
      feedback.push({routeId, target: targetId, channel, at, line: lineNo, lineText: line});
      return;
    }

    fail(lineNo, line, '未知声明 ' + head);
  });


  for (const entry of feedback) {
    if (!routes.has(entry.routeId)) {
      fail(entry.line, entry.lineText, '反馈声明引用了未声明的线路 ' + entry.routeId);
    }
  }

  return {
    id: options.id || namespace,
    scope: namespace,
    signals,
    routes: [...routes.values()],
    feedback,
    source: text,
  };
}

/**
 * 合并多个栏目：同名标识只在各自作用域生效。
 * signalsById 保留所有同名声明，由 resolveSignal 做作用域消歧。
 */
export function mergePrograms(programs) {
  if (!Array.isArray(programs) || programs.length === 0) throw new Error('没有可合并的节目声明');
  const signalsById = new Map();
  const routes = [];
  const scopes = new Set();
  for (const program of programs) {
    if (scopes.has(program.scope)) throw new Error('重复的作用域 ' + program.scope);
    scopes.add(program.scope);
    for (const signal of program.signals.values()) {
      if (!signalsById.has(signal.id)) signalsById.set(signal.id, []);
      signalsById.get(signal.id).push(signal);
    }
    for (const route of program.routes) routes.push({...route, program});
  }
  const conflicts = [];
  for (const [id, list] of signalsById) {
    if (list.length > 1) {
      conflicts.push({
        id,
        scopes: list.map(signal => signal.scope),
        keptScope: list[0].scope,
        shadowedScopes: list.slice(1).map(signal => signal.scope),
        line: list[1].line,
      });
    }
  }
  return {programs, signalsById, routes, conflicts};
}

/**
 * 按作用域解析标识。未给作用域时，同名多声明必须报歧义，不能任取一个。
 * @returns {{signal?: object, error?: 'unknown'|'ambiguous', candidates?: object[]}}
 */
export function resolveSignal(model, id, scope = null) {
  const list = model.signalsById.get(id) || [];
  if (list.length === 0) return {error: 'unknown', candidates: []};
  if (scope) {
    // 同名标识只在自己的作用域生效，不跨栏目外溢。
    const scoped = list.find(signal => signal.scope === scope);
    if (scoped) return {signal: scoped};
    return {error: 'unknown', candidates: []};
  }
  if (list.length > 1) return {error: 'ambiguous', candidates: list};
  return {signal: list[0]};
}

/** 供复跑使用的浅克隆：替换信号源时保留原有作用域与线路。 */
export function withSourceOverrides(model, overrides) {
  if (!overrides || Object.keys(overrides).length === 0) return model;
  const signalsById = new Map();
  for (const [id, list] of model.signalsById) {
    signalsById.set(id, list.map(signal => {
      // 复跑覆盖可用 "作用域:标识" 精确指定，也可用裸标识作用于所有同名声明。
      const patch = overrides[signal.scope + ':' + id] || overrides[id];
      if (!patch) return signal;
      const kind = patch.kind || signal.kind;
      const replayOnly = patch.replayOnly !== undefined
        ? patch.replayOnly
        : patch.kind ? kind === 'replay' : signal.replayOnly;
      if (replayOnly && kind !== 'replay') {
        throw new Error('信号 ' + id + ' 不能同时是 live 和回看标识');
      }
      return {
        ...signal,
        kind,
        replayOnly: kind === 'replay' || replayOnly,
        audio: patch.audio !== undefined ? patch.audio : signal.audio,
        latency: patch.latency !== undefined ? patch.latency : signal.latency,
        line: patch.line !== undefined ? patch.line : signal.line,
      };
    }));
  }
  return {...model, signalsById};
}
