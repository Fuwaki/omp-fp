# omp-fp

在 [oh-my-pi](https://omp.sh/) 中输入 `/fp`，看看当前 API 返回的模型指纹最接近谁。第一份有效样本返回后就能看排名，不必等三份全部完成。

[English](#english) · [检测原理](https://lm.ikale.io/docs/en/principles) · [Dubias / lmfpd-sdk](https://github.com/Ikaleio/dubias)

## 安装

需要 Git、npm 和支持原生扩展组件的 omp（已在 `19.8.6` 验证）。安装到默认用户目录，对所有项目生效：

```sh
git clone https://github.com/Fuwaki/omp-fp.git ~/.omp/agent/extensions/omp-fp
cd ~/.omp/agent/extensions/omp-fp
npm ci --ignore-scripts
```

重启 omp，选择已配置 API Key 的模型，输入 `/fp`。如果使用独立 profile，请将上面的 `~/.omp/agent` 换成该 profile 的 agent 目录。

## 使用

| 命令 | 作用 |
| --- | --- |
| `/fp` | 对当前模型发起一轮检测。检测中重复输入不会再发请求。 |
| `/fp cancel` | 停止当前检测。已发出的请求仍可能计费。 |
| `/fp close` | 收起结果卡片。发送下一条普通消息时也会自动收起。 |

**每轮并行发送 3 个独立请求，可能消耗额度。** 插件不会后台抽检，也不会把你的聊天记录、代码或工具输出附到探测请求里。首次使用时，SDK 会下载并缓存参考指纹库。排名在本地计算。

进度条显示每份回复已收到的数字数量，不是剩余时间。推理模型可能已经开始响应，但还没有输出数字。采集限时 120 秒，超时后会尝试用已完成的样本评分。

## 怎么看结果

- **1/3、2/3**：每完成一份样本，就合并已有样本重新计算前五名。临时排名可能变化，不显示置信度。
- **3/3**：参考库有匹配的校准数据时，显示各候选的库内置信度。
- **（请求）**：与当前请求的模型 ID 精确匹配。即使排在前五之外，也会单独列出。没有同名 ID 可能是因为中转站使用了别名，或参考库尚未收录该版本。

> 第一名是**参考库中最接近的候选**，不是实际路由的证明。即使库内置信度超过 99.9%，也不能据此判定中转站换了模型。探测请求和之前的对话可能走不同路由。

支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。插件使用 omp 当前模型的地址、模型 ID 和 API Key。若模型配置了自定义请求头，插件会跳过检测，不会静默忽略这些请求头。

## 更新

```sh
cd ~/.omp/agent/extensions/omp-fp
git pull --ff-only && npm ci --ignore-scripts
```

更新后重启 omp。

---

## English

Run `/fp` in [oh-my-pi](https://omp.sh/) to compare the current API endpoint's replies with the [Dubias](https://github.com/Ikaleio/dubias) model fingerprint library. The first sample gives you a provisional ranking while the others are still streaming.

### Install

With Git, npm and omp installed (tested on omp `19.8.6`), run:

```sh
git clone https://github.com/Fuwaki/omp-fp.git ~/.omp/agent/extensions/omp-fp
cd ~/.omp/agent/extensions/omp-fp
npm ci --ignore-scripts
```

Restart omp, select a model configured with an API key, and run `/fp`. For a named profile, replace `~/.omp/agent` with that profile's agent directory. To update, run `git pull --ff-only && npm ci --ignore-scripts` in the extension directory and restart omp.

### Commands

| Command | Action |
| --- | --- |
| `/fp` | Start one check. Repeating it while running does not start another round. |
| `/fp cancel` | Cancel the current check. Requests already sent may still be billed. |
| `/fp close` | Dismiss the result card. Sending a normal message also dismisses it. |

**Each check sends three independent, potentially billable requests in parallel.** There is no background monitoring. Probes do not include your chat history, code or tool output. The SDK downloads and caches reference data on first use. Scoring runs locally.

Supported APIs: OpenAI Chat Completions, OpenAI Responses and Anthropic Messages. The extension uses the selected model's endpoint, model ID and API key. It skips models with custom headers rather than silently dropping those headers.

### Reading the card

Progress tracks integers received, not time remaining. Reasoning models may take a while to emit the first number. After 120 seconds, the extension tries to score completed samples even if another request timed out.

The card shows the **top five candidates** and updates the ranking as each sample finishes. One or two valid samples give a provisional ranking only. Three valid samples allow confidence estimates when calibration is available. An exact model ID match is marked `（请求）` and shown even outside the top five. An unmatched ID may be an alias or a version missing from the library.

> Confidence is relative to the reference library. Even a value above 99.9% does not prove which model served a request. Probes may also be routed differently from your earlier conversation. See [how scoring works](https://lm.ikale.io/docs/en/principles/ranking).
