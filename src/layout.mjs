// 编制常量：两个播出端、两条节目通道、默认目标能力与默认接收格式。
// 全部是演练刻度，不映射真实现场设备。

export const TARGETS = Object.freeze(['tv', 'web']);
export const CHANNELS = Object.freeze(['main', 'interpret']);

export const TARGET_LABELS = Object.freeze({tv: '电视机房', web: '网页演练器'});
export const CHANNEL_LABELS = Object.freeze({main: '主通道', interpret: '解释通道'});

export const DEFAULT_TARGETS = Object.freeze({
  tv: Object.freeze({simultaneous: 2, max_delay: 12}),
  web: Object.freeze({simultaneous: 2, max_delay: 12}),
});

export const DEFAULT_INPUTS = Object.freeze({
  tv: Object.freeze({main: 'audio(2)', interpret: 'audio(2)'}),
  web: Object.freeze({main: 'audio(1)', interpret: 'audio(1)'}),
});

export const DEFAULT_CONVERSIONS = Object.freeze([
  Object.freeze({from: 'audio(2)', to: 'audio(1)', delay: 2, drops: Object.freeze(['right'])}),
  Object.freeze({from: 'audio(1)', to: 'audio(2)', delay: 5, drops: Object.freeze([])}),
]);

export function targetLabel(id) {
  return TARGET_LABELS[id] || id;
}

export function channelLabel(id) {
  return CHANNEL_LABELS[id] || id;
}

export function stageNodeId(routeId) {
  return 'stage:' + routeId;
}

export function portNodeId(routeId, targetId, channel) {
  return 'port:' + routeId + '@' + targetId + '/' + channel;
}

export function monitorNodeId(routeId, targetId) {
  return 'monitor:' + routeId + '@' + targetId;
}
