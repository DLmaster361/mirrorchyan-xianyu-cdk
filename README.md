# Mirror Desk

基于 Vue 3 的 Mirror 酱 CDK 工作台：选择套餐、扫码付款、触发指定 RID 的首次下载，然后录入闲鱼自动回复系统的卡券库存。

**非 Mirror 酱官方项目。AGPL-3.0-only 开源。**

## 功能

- 月卡 / 季卡 / 年卡，价格与支付渠道 ID 从官方接口实时读取。
- 支付宝 / 微信官方支付链接，本地生成二维码，不经第三方二维码服务。
- 临时卡：同一 CDK 共插入 5 行，2 行位于现有库存 `floor(n / 2)` 处，3 行位于末尾。
- 独享卡：追加 1 行。同种官方 CDK 的库存使用方式不同，临时 / 独享不是官方套餐类型。
- 自定义 RID、OS、Arch、通道与 1–5 MiB 首次下载长度；实际收到目标数据后才继续录入。
- 六种「时长 × 类型」组合分别记忆目标闲鱼卡券 ID。
- 配置、令牌、订单与进度保存在浏览器 `localStorage`；无云数据库，无站点账号。
- 付款轮询、暂停与恢复、订单快照、SHA-256 录入凭据与订单备份。
- 打包生成包含全部静态资源的单文件 EdgeOne 边缘函数，可直接粘贴部署。

## 架构与边界

界面与业务编排都运行在浏览器。当前官方 API 没有向任意来源开放 CORS，因此**仅上传静态文件不能完成整个流程**。本项目附带无状态 EO Worker，负责：

1. 托管打包后的 HTML、JS、CSS。
2. 只转发白名单内的 Mirror 酱套餐、下单、查询与资源预检接口。
3. 根据 RID 与 CDK 获取官方资源链接，发送 Range，并截取指定长度的真实资源流；完成后取消上游剩余流。

Worker 没有数据库、不持久保存 CDK、不代理任意 URL，也不接收闲鱼 JWT。闲鱼登录与卡券管理由浏览器直接访问用户填写的系统地址。

```mermaid
sequenceDiagram
  participant B as 浏览器 Vue 3
  participant E as EO Worker
  participant M as Mirror 酱
  participant X as 用户的闲鱼系统
  B->>X: 登录、读取现有批量数据卡券
  B->>E: 套餐 / 创建官方支付订单
  E->>M: 固定官方 API
  M-->>B: 官方支付链接，经 Worker 返回
  B->>B: 生成二维码、保存订单快照
  loop 付款查询，每次请求结束后间隔 2 秒
    B->>E: 查询 custom_order_id
    E->>M: 查询官方订单
  end
  M-->>B: CDK 与官方到期时间
  B->>B: 完成时长展示步骤
  B->>E: CDK + RID + 平台参数 + 长度
  E->>M: 获取下载链接并读取受限资源流
  E-->>B: 1–5 MiB 真实数据
  B->>X: 读取、复核、写入库存与录入凭据
  X-->>B: 读回确认凭据
```

## 本地运行

需要 Node.js 22.12+（推荐 24 LTS）与 npm。

```sh
npm ci
npm run dev
```

打开终端输出的本地地址。开发服务器已提供同源官方接口网关，不需要另启服务。

```sh
npm test
npm run check
npm run build
npm run preview
```

`preview` 使用 Node 模拟 EO Worker 的 FetchEvent，直接执行构建的 `deploy/edgeone-worker.js`，默认地址 `http://127.0.0.1:4173`。开发 / 预览服务仅监听本机。

## 部署到 EO Worker

这里指 EdgeOne 的**边缘函数**，使用 `addEventListener('fetch', ...)`，不是 EdgeOne Pages 的 Pages Functions。

1. 执行 `npm ci && npm run build`。
2. 在 EdgeOne 控制台为自己的站点创建边缘函数。
3. 将 `deploy/edgeone-worker.js` 的完整内容粘贴至函数编辑器，保存并发布。
4. 配置触发规则，让该域名下的所有路径交给此函数，包括 `/assets/*` 与 `/bridge/*`。
5. 使用 HTTPS 域名访问。`/bridge/*` 应禁用缓存；函数也会返回 `Cache-Control: no-store`。
6. 首次使用先连接闲鱼系统，填写正确 RID / OS / Arch，再选择已有的批量数据卡券。

全部前端资源以 Base64 内嵌在 Worker 代码中，无需 KV、R2、COS 或 Node 运行时。`dist/` 同时保留普通静态构建产物；若自行部署到其他静态托管平台，需实现等价同源网关。可通过 `.env.example` 指定网关路径，不得在 `VITE_*` 中填入任何秘密。

**CDN 域名白名单：** `src/edge/gateway.ts` 的 `DOWNLOAD_HOST_SUFFIXES` 默认允许 `mirrorchyan.com`、`.cn`、`.net`、`.cloud` 及其子域名，每一跳重定向都要通过验证。若官方使用其他 CDN，本工具会停止下载。请先核对官方资源响应与实际 CDN 归属，再将精确域名加入列表并重新构建；不要开放任意主机。失败后订单与 CDK 仍留在本地，可恢复处理。

打包脚本会输出单文件大小；如超出账户的边缘函数代码限制，改用静态资源托管并保留 `/bridge/*` 网关，或减少前端资源。EO 的具体限额以当前控制台为准。

## 闲鱼系统配置

当前适配：[`Heartestrella/xianyu-auto-reply-golang`](https://github.com/Heartestrella/xianyu-auto-reply-golang)。开发时核对本地 Go 版本接口，不保证其他分支或 Python 原版兼容。

- 根地址例如 `https://xianyu.example.com`，不要填登录页面地址。可使用 `/api/v1` 结尾，保存时自动移除。
- 可以输入管理员账号与密码登录，也可粘贴 `auth_token`。密码不保存；访问令牌与刷新令牌保存在当前浏览器，用于后续录入。
- 卡券接口要求 JWT `Authorization: Bearer ...`，不是系统的外部 API `secret_key`。
- 使用 `GET /api/v1/cards/` 读取列表，`GET /api/v1/cards/{id}` 读取完整内容，`PUT /api/v1/cards/{id}` 更新库存。
- 必须提前在闲鱼系统中创建并启用 `type=data` 的批量数据卡券；本工具写入该卡券的 `data_content`。
- 本工具不创建或替换商品关联：请先在闲鱼系统里把目标卡券关联至对应商品 / 规格。
- 闲鱼服务必须允许网页来源的 CORS 以及 `Authorization, Content-Type`。本地适配的 Go 服务已提供这些头。
- HTTPS 站点不能直接连接普通 HTTP 公网服务，需给闲鱼系统配置 HTTPS 或自己控制的同源反向代理。

## 首次使用

1. 打开「连接配置」，填写闲鱼根地址并登录。
2. 填写实际要核销的 RID；根据资源发布配置填写 OS / Arch，不区分平台的资源留空。
3. 回到工作台选择时长、临时 / 独享、支付方式与录入目标卡券。
4. 暂停目标卡券的自动发货和人工编辑，创建订单并付款，保持页面开启。
5. 付款后自动处理时长展示、首次下载与卡券录入。成功后核对库存，并恢复自动发货。

创建订单前会使用无 CDK 的版本查询检查 RID / 平台是否有包，同时检查闲鱼卡券可读取。订单会固定当时的系统地址、卡券 ID、RID 与平台，后续设置更改不会偷偷改变此订单的核销与录入目标。

### 关于“抽取随机时长”

2026-12-07 核对官方前端 `fc01bebd73903001ee719dfb29603e68b8678266`：`ShowKeyInfo.tsx` 的按钮只是将已经包含的 **1 天** 展示出来，使用本地状态，没有调用额外抽奖或加时接口。工作台自动标记这一步完成，保留官方返回的真实到期时间，不伪造额外时长。若官方将来改变此逻辑，应重新核对与适配。

### 关于首次下载

网关先获取带 CDK 的资源链接，再实际请求下载与跟随验证过的跳转。客户端必须读满目标长度才能继续录入；如果资源本身不足 1 MiB 会拒绝处理，大于 1 MiB 但小于所选长度时按资源实际长度读取。先有 Range 请求限制，再有流截断保护，上游忽略 Range 时也不会把整个文件交给浏览器。

“首次下载已触发”指成功完成了下载请求与目标字节接收。官方的核销及收益归属逻辑以官方后端为准，本工具没有独立的核销状态查询接口。首次请求可能已经触发官方状态变更，即使后续下载失败；重试可能再次请求资源。

### 异常与恢复

- 付款失败或网络中断：订单号会保存，点击「继续处理」按同一订单查询，不重新下单。
- 重载页面：不会直接执行核销或录入，查看本地订单后点击「继续处理」恢复。
- 等待付款超过 40 分钟：停止轮询，可手动恢复。暂停不撤销官方订单，也不退款。
- 已核销但闲鱼接口不可用：恢复时跳过已完成下载，仅继续录入。
- 写入已完成但响应丢失：通过卡券中的 `mirrorchyan_imports` SHA-256 指纹凭据检查，不重复插入。凭据随 `data_content` 一次请求更新，卡密消耗完后仍可防止再次补入。
- 列表存在同一 CDK 但没有凭据：停止并要求人工核对，不擅自补齐或删除。
- 多标签页：通过 Web Locks 限制本工具并行流程。发现其他标签页变更时提示刷新。
- 本地存储损坏 / 满额：停止创建与处理；不要先清理数据，应先保留原始 `mirror-desk:*` 记录。

**并发限制：** 现有闲鱼 API 只有全量读改写，没有事务化追加 / CAS。本工具执行写前二次读取、写后凭据确认与同浏览器锁，但不能保证与闲鱼后台发货或其他设备同时修改库存时不冲突。请在操作期间暂停目标卡券发货与编辑。要实现不停机原子入库，需要闲鱼后端新增原子操作接口。

## 本地数据与隐私

- 存储键：`mirror-desk:settings:v1` 与 `mirror-desk:orders:v1`。
- CDK 与 JWT 保存在浏览器明文存储中。只在可信设备及自己部署的站点上使用；浏览器扩展与同源脚本有能力读取这些数据。
- 订单备份会包含 CDK，**不包含 JWT / 密码**。备份是人工核对与恢复资料，当前没有自动导入备份功能。
- 清理浏览器数据不会删除闲鱼库存和其中的录入凭据，但会删除本地订单与配置。不要把备份或真实 CDK 提交到 Git。
- Worker 不记录请求 URL / CDK / 签名链接。托管平台仍可能保留自己的访问日志，请在自己的 EO 账户设置访问权限与日志策略。
- 开源站点建议自用或限制访客；官方下单接口属于有副作用的操作。本工具不会在测试或构建期间自动创建真实订单。

## 开发与验证

```sh
npm test
npm run check
npm run build
npm audit
```

测试覆盖：临时 / 独享插入规则、重复 CDK、防止重复入库、写入后断网恢复、库存变化检测、同源限制、代理路径白名单、下载域名逐跳验证、Range 与忽略 Range 的流截断、短流和错误页拒绝。

真实购买、实际 CDK 核销与线上闲鱼库存写入需要用户自己的订单及服务，在发布前应完成一次小额真实流程验收。不要把沙盒测试结果视为真实支付或核销验收。

GitHub Actions 在推送 / PR 时执行检查、测试和构建，并上传 `edgeone-worker` 构建包。标签 `v*` 会把 Worker 与静态资源发布为 Release 资产。

## 参考

- [Mirror 酱前端](https://github.com/MirrorChyan/user-frontend)
- [Mirror 酱资源后端](https://github.com/MirrorChyan/resource-backend)
- [Mirror 酱集成文档](https://github.com/MirrorChyan/docs/blob/main/Integration.md)
- [EdgeOne addEventListener](https://edgeone.ai/document/52683)
- [EdgeOne 边缘函数介绍](https://edgeone.ai/document/162227908259442688)

## 许可证

[GNU Affero General Public License v3.0 only](LICENSE)。通过网络提供修改版本服务时，请遵守 AGPL 对对应源代码的提供义务。页面保留开源仓库入口，二次部署请改为你的实际源代码地址。
