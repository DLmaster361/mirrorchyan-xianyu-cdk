# 本地卡券整理服务

适用于使用 SQLite 的 xianyu-auto-reply-golang。服务独立运行，网页和 EO Makers 都不需要后台任务。容器通过现有闲鱼 API 读写库存，通过官方接口查询 CDK 状态。它不会挂载闲鱼数据库或密码文件。

## 安装

在仓库根目录操作。需要 Docker Compose、Node.js 22.12 以上和带 JSON 支持的 Python 3.10 以上。闲鱼容器必须已启动。将 `XIANYU_NETWORK` 设为闲鱼所在的 Docker 网络，默认使用 `xianyu_default`。

1. 执行 `npm ci` 和 `npm run build:stock`。在生成的 `.stock-local` 目录内创建 UTF-8 编码的 `config.json`。用实际值替换下面的字段，只绑定纯 CDK 批量数据卡券。卡券 ID 为正整数数组，重复 ID 会合并。容器地址填写 Docker 网络内可达的服务根地址。

```json
{
  "xianyuUrl": "http://<闲鱼服务名>:<容器端口>",
  "rid": "<资源标识>",
  "os": "",
  "arch": "",
  "channel": "stable",
  "cards": []
}
```

2. 执行 `python scheduler/schedule.py --db <SQLite文件> --cards <空格分隔的卡券ID>`。默认读取最近五个完整周，按周一至周日、北京时间整点统计。可用 `--end YYYY-MM-DD` 指定不含当日的截止周一，用 `--weeks` 指定完整周数。请确保日志覆盖所选周期。输出的 `.stock-local/schedule.md` 列出每小时的单量及间隔，`schedule.json` 是 7 × 24 的分钟数表。没有匹配的发货记录时保留旧文件。
3. 执行 `python scheduler/login.py --local-url <宿主机访问闲鱼的根地址>`，交互输入闲鱼登录信息。也可通过 `--login-file` 指定本机闲鱼初始化登录文件。请确认宿主机和容器地址指向同一可信系统。脚本将刷新令牌通过标准输入写入专用 Docker 数据卷，仅运行用户能读取会话文件。访问令牌仅在内存中使用。勿公开数据卷、配置及统计文件。
4. 执行 `docker compose -f scheduler/compose.yaml up -d`。访问[本机状态页](http://127.0.0.1:9001/)查看最近 20 轮记录、当前频率、下一次检查和各卡券的下载限制数。点击「刷新状态」更新视图。也可执行 `docker logs --tail 20 mirror-stock`。

## 时段与接口

- 统计已确认的成功自动发货。按店主和订单号关联日志与订单，优先使用日志里的卡券 ID，缺失时读取订单的发货卡券 ID。以首条匹配的成功记录计时，同一订单只计一次。每小时的平均单量取当前小时 60%、前后各 20%，跨周衔接。
- 当加权单量达到 2、1.5、1、0.5、0.2 单时，每 1、3、5、10、15 分钟检查一次，低于 0.2 单时每 30 分钟一次。按北京时间整点对齐。周表固定循环，重新生成并重启容器后才会改变。
- 首次启动执行一次。容器内的 `trigger.ts` 定时调用 `POST /v1/reorder`，仅接受容器回环地址、无 Origin 且含 `X-Stock-Trigger: schedule` 的请求，目标由本机配置固定。接收任务返回 202，上一轮仍在执行返回 409，不排队。整机休眠或 Docker 停止期间无法执行，恢复后只处理当前轮。
- 宿主机只在回环地址发布 9001 端口。`GET /v1/status` 返回时间、间隔与整理摘要，不返回卡密、下载地址或凭据。请勿将此端口对公网代理。
- 重排按卡券串行处理。库存发生变化或状态无法确认时放弃该卡券写入，下轮重新读取。闲鱼连接失败会中止该轮。单轮最多运行五分钟。闲鱼的整份库存更新接口没有原子条件写入能力，写前复查仍有极短的并发窗口。批量编辑库存前可先暂停容器并确认本轮已结束。

## 维护

- `docker compose -f scheduler/compose.yaml stop` 停止后台整理。需要时运行 `docker compose -f scheduler/compose.yaml up -d` 恢复。
- 代码更新后重新执行 `npm run build:stock`，修改配置或周表后执行 `docker compose -f scheduler/compose.yaml up -d --force-recreate`。会话失效时先停止容器，重做登录步骤后启动。
- 浏览器中修改绑定不会改写容器配置。升级后刷新已打开的旧页面，确保卸载旧计时器。
- 运行 `npm test` 和 `python -B scheduler/test_schedule.py` 验证跨周切换、提前唤醒、去重和日志格式兼容性。
