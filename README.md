# 跨机位节目连线图的类型约束与目标降级

fixtures/program.txt 是交接的源文本。fixtures/scenario.json 保存编制条件、目标和演练记录。所有媒体内容、人物编号及播出端均为本地合成资料。

## 资料约定

group 标识同次成组生效的信号；simultaneous 是端点可同批更新的通道数，延迟使用演练刻度。

## 读取资料

使用 Node.js 24.22.2 和 JavaScript ESM，依赖为 Node.js 标准库。在根目录执行 `node --test` 核对和读取交换资料。运行 `node bundle.mjs` 查看源字节数和场景字段，或传入另一份同结构目录。manifest.json 保存源文本及场景文件的 SHA-256。
