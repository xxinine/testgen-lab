# TSP 接口说明：远程空调与座椅加热（V1.2）

文档类型：接口说明（API）
适用车型：车型 A / 车型 B
对应需求：语音控制空调与座椅加热 V2.3（车端需求编号 REQ-002 / REQ-003 / REQ-004）

## 1. 通用约定

- 网关地址：`https://tsp-sit.example.com`（SIT 环境）。
- 鉴权：所有接口必须携带 `Authorization: Bearer <access_token>`，access_token 有效期 2 小时。
- 幂等：请求头 `X-Request-Id`（UUID）。10 分钟内相同 X-Request-Id 视为同一请求。
- 响应体统一为 `{"code": 0, "message": "ok", "data": {...}}`。
- 下发链路：TSP → MQTT `vehicle/{vin}/cmd` → T-Box → 车身网络；车端执行结果通过 MQTT `vehicle/{vin}/cmd/ack` 回执，回执中携带反馈信号值。
- 指令记录写入表 `t_remote_cmd`，状态流转：PENDING → SUCCESS / FAILED / TIMEOUT。
- 车辆休眠时，TSP 先发送短信唤醒 T-Box，唤醒等待上限 30s。

### 1.1 错误码

| HTTP 状态码 | 业务码 code | 含义 |
|---|---|---|
| 200 | 0 | 成功 |
| 400 | 40001 | 参数缺失或格式错误 |
| 400 | 40002 | 参数超出取值范围 |
| 401 | 40101 | Token 缺失、无效或已过期 |
| 403 | 40301 | 账号未绑定该车辆，或无该项远控权限 |
| 409 | 40901 | X-Request-Id 重复但请求参数不一致 |
| 422 | 42201 | 车辆状态不满足（电量过低等） |
| 429 | 42901 | 同一车辆 60s 内远控请求超过 5 次 |
| 503 | 50301 | 车辆离线且短信唤醒失败 |
| 504 | 50401 | 车端执行结果回执超时 |

## 2. 接口需求

### REQ-TSP-001 远程开关空调
- 描述：车主 App 调用 `POST /api/v1/vehicles/{vin}/remote/hvac`，body 为 `{"action": "on" | "off"}`。TSP 下发 MQTT 指令，车端执行后回执 HVAC_ACSts。
- 关联需求：REQ-002
- 依赖信号：HVAC_ACSts（0=Off, 1=On）
- 验收标准：
  1. 合法请求返回 HTTP 200、code=0，data 中包含 cmdId，指令状态为 PENDING；
  2. 车端回执 HVAC_ACSts=1 后，`GET /api/v1/commands/{cmdId}` 返回 status=SUCCESS，从下发到 SUCCESS 不超过 10s；
  3. 空调已开启时再次请求 action=on，返回 HTTP 200、code=0 且 data.changed=false，不重复下发 MQTT 指令；
  4. 车端 15s 内无回执时，指令状态置为 TIMEOUT，查询接口返回 HTTP 504、code=50401；
  5. action 不是 on / off 时，返回 HTTP 400、code=40001，不产生指令记录。

### REQ-TSP-002 远程设置主驾温度
- 描述：车主 App 调用 `PUT /api/v1/vehicles/{vin}/remote/hvac/temperature`，body 为 `{"zone": "driver", "value": 24.5}`。
- 关联需求：REQ-003
- 依赖需求：REQ-TSP-001
- 依赖信号：HVAC_DrvTempSet（16.0~32.0℃，步长 0.5）；HVAC_ACSts
- 验收标准：
  1. value 在 16~32 范围内且为 0.5 的整数倍时，返回 HTTP 200、code=0，车端回执的 HVAC_DrvTempSet 与 value 一致；
  2. value 超出 16~32 时，返回 HTTP 400、code=40002，message 为“温度范围为 16~32℃”，不下发指令；
  3. value 不是 0.5 的整数倍（如 24.3）时，返回 HTTP 400、code=40002，不下发指令；
  4. 空调关闭时设置温度，TSP 先下发开空调指令，收到 HVAC_ACSts=1 回执后再下发温度指令（信号顺序：HVAC_ACSts → HVAC_DrvTempSet）；任一步失败时整条指令状态为 FAILED。

### REQ-TSP-003 远程控制主驾座椅加热
- 描述：车主 App 调用 `POST /api/v1/vehicles/{vin}/remote/seat-heating`，body 为 `{"seat": "driver", "level": 0~3}`，level=0 表示关闭。
- 关联需求：REQ-004
- 依赖信号：SCM_DrvSeatHeatLvl（0=Off, 1~3 档）；BMS_SOC（%）
- 验收标准：
  1. level 为 0~3 时，返回 HTTP 200、code=0，车端回执的 SCM_DrvSeatHeatLvl 与 level 一致；
  2. 未传 level 时默认按 2 档下发；
  3. level 超出 0~3 时，返回 HTTP 400、code=40002，不下发指令；
  4. BMS_SOC 低于 10% 时，返回 HTTP 422、code=42201，message 为“电量过低，座椅加热不可用”，不下发指令。

### REQ-TSP-004 鉴权与车辆归属校验
- 描述：网关层校验 Token；业务层校验账号与 VIN 的绑定关系和远控授权范围。家人共享的授权账号只能控制空调。
- 关联需求：REQ-002、REQ-003、REQ-004
- 验收标准：
  1. 未携带 Token 或 Token 过期时，返回 HTTP 401、code=40101；
  2. 账号未绑定该 VIN，或授权已被车主撤销时，返回 HTTP 403、code=40301，且 t_remote_cmd 无新增记录；
  3. 家人共享账号调用座椅加热接口时，返回 HTTP 403、code=40301；调用空调接口正常返回 code=0。

### REQ-TSP-005 幂等、频控与车辆离线
- 描述：重复请求不重复下发；限制同一车辆的远控频率；车辆离线时先唤醒再下发。
- 依赖需求：REQ-TSP-001
- 验收标准：
  1. 10 分钟内相同 X-Request-Id 且参数一致，返回首次请求的结果和 cmdId，MQTT 只下发 1 次；
  2. 相同 X-Request-Id 但参数不一致时，返回 HTTP 409、code=40901；
  3. 同一车辆 60s 内第 6 次远控请求，返回 HTTP 429、code=42901；
  4. 车辆休眠时先短信唤醒，30s 内唤醒失败返回 HTTP 503、code=50301，指令状态为 FAILED。
