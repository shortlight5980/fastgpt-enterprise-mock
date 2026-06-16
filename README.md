# FastGPT API Key 认证 Mock 服务

这是根据 `/Users/sealos/Desktop/FastGPT_API_Key认证接口文档.md` 写的本地 mock 服务，不依赖 Docker，默认端口是 `3045`。

## 启动

最简单启动方式：

```bash
cd /Users/sealos/Desktop/fastgpt-api-key-auth-mock
npm run start:mock
```

`start:mock` 会使用默认本地调试密钥：

```text
mock-fastgpt-api-key-1234567890123456
```

如果要让企业认证总是业务失败：

```bash
cd /Users/sealos/Desktop/fastgpt-api-key-auth-mock
npm run start:mock:fail
```

也可以手动指定环境变量启动：

```bash
cd /Users/sealos/Desktop/fastgpt-api-key-auth-mock
FASTGPT_API_KEY=你的至少32位APIKey PORT=3045 npm start
```

认证结果开关使用服务端环境变量 `AUTH_SUCCESS_ENABLED`，不会改变接口路径、请求参数或响应结构：

- 未设置、`true`、`1`、`on`、`yes`：企业认证默认成功
- `false`、`0`、`off`、`no`：企业认证总是业务失败，HTTP 仍返回 `200`，外层 `success` 仍为 `true`，`data.isTransactionSuccess` 为 `false`

## 接口

服务只实现接口文档中的两个业务接口：

- `POST /v1/enterprise-auth`
- `GET /v1/banks`

## 日志

服务会在控制台打印每次请求的开始、结束、状态码和耗时。企业认证处理时会额外打印本次认证金额：

```text
enterprise-auth result=success respCode=00000000 orderId=... transAmt=46 isCharged=true ...
```

其中 `transAmt` 是整数分值，和接口响应里的 `data.transAmt` 一致。

### 银行列表

```bash
curl -X GET "http://localhost:3045/v1/banks" \
  -H "X-API-Key: mock-fastgpt-api-key-1234567890123456"
```

银行数据在 `src/bank.json`，服务会按文件更新时间自动重新加载。也可以用 `BANK_DATA_PATH=/path/to/bank.json` 指向其他文件。

### 企业认证成功

合法请求默认全部返回认证成功，`data.transAmt` 会随机返回 `1` 到 `100` 之间的整数分值。

```bash
curl -X POST "http://localhost:3045/v1/enterprise-auth" \
  -H "X-API-Key: mock-fastgpt-api-key-1234567890123456" \
  -H "Content-Type: application/json" \
  -d '{
    "key": "91310000734572833M",
    "accountBank": "中国工商银行",
    "keyName": "银联商务股份有限公司",
    "usrName": "张三",
    "accountNo": "6221501111111113900"
  }'
```

## FastGPT 配置

- 银行列表 URL：`http://localhost:3045/v1/banks`
- 企业认证 URL：`http://localhost:3045/v1/enterprise-auth`
- Header：

```json
{
  "X-API-Key": "mock-fastgpt-api-key-1234567890123456",
  "Content-Type": "application/json"
}
```
