# 节目连线图编译与演练

交接源文本与场景在 `fixtures/`，全部是本地合成资料。程序只处理声明与合成事件，不连接任何播出设备。

## 快速开始

```bash
node --test                              # 25 项测试
node compile.mjs                         # 候选视图：编译 + 接通状态
node compile.mjs --view exercise         # 演练视图：按实际回执核对
node compile.mjs --view rerun --overrides ov.json
node compile.mjs --dir <目录>             # 同结构的另一份交换资料
node compile.mjs --route news --detach port:news@tv/main --json
```

## 声明格式（program.txt）

```
source A live audio(2) latency 3
source B replay audio(2) latency 1
source I live audio(1) latency 4
route news = group(A,I) fallback B
# 可选：sync <n>、timing off
# 可选：feedback <线路> <目标> <通道> after|before
```

- `replay` / `replay_only` 只有回看标识，不能给直播画面。
- `group` 的顺序对应主通道、解释通道；`fallback` 必须是回看标识。
- 多栏目合并时同名标识只在各自作用域生效，必须用作用域解析，不会串用。
- `after` 反馈是可在本批拆开的合法反馈；`before` 是开机即闭合、不能开机的即刻环，按目标定位阻断。

## 关键保证

- **候选≠播出**：候选视图端口接通只输出 `connected`，占用不记为真实播出；公用解释通道为 `pending`。
- **回执完整性**：音频与视频必须同组、同批次才算一次新切换；旧批次的两个回执来自已拆开的连接时，
  保留上一组确证信号（`retained`）或明确降级（`degraded`），不会拼成新切换。
- **编译可定位**：无法保持时序或成组的段带线路、目标、通道、源行与恢复建议；其余独立段照常输出。
- **公用解释通道**：一个频道临时降级时移交仍直播的频道；所有持有者都降级才整体降级。
- **复跑**：`--overrides` 支持 `targets`、`targetInputs`、`conversions`、`sources`（可用
  `"作用域:标识"` 精确替换）、`returns`、`detached`，用于交班时用新配置、替换信号源和实际回执复核。

## 模块

| 文件 | 职责 |
| --- | --- |
| `src/program.mjs` | 源文本解析、作用域合并、复跑替换 |
| `src/formats.mjs` | 声道格式、转换器延迟/丢声道/缺声道检查 |
| `src/graph.mjs` | 静态图编译、时序与成组检查、反馈环分类、可执行段与恢复 |
| `src/readback.mjs` | 实际回执分类、拆线证据、保留上一组 |
| `src/leases.mjs` | 公用解释通道占用与移交 |
| `src/occupancy.mjs` | 输出占用与真实播出 |
| `src/run.mjs` / `src/report.mjs` | 编排与文本报告 |
| `src/scenario.mjs` | 场景字段校验（错误定位到数组下标） |

`bundle.mjs` 仍然校验 `manifest.json` 中的 SHA-256；交换资料被改写会被拒绝。
