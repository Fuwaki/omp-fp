import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { loadDetector, type DetectConfig, type Detector } from "lmfpd-sdk";

const protocols: Record<string, DetectConfig["api"]> = {
	"openai-completions": "chat_completions",
	"openai-responses": "responses",
	"anthropic-messages": "messages",
};

export default function fingerprint(pi: ExtensionAPI) {
	let detector: Detector | undefined;
	let busy = false;
	pi.registerCommand("fp", {
		description: "检测当前模型指纹（3 次独立请求，可能计费）",
		async handler(args, ctx) {
			const { model, ui } = ctx;
			if (args.trim()) return ui.notify("用法：/fp（向当前模型发送 3 次独立请求，可能计费）", "info");
			if (busy) return ui.notify("已有指纹检测正在进行。", "warning");
			if (!model) return ui.notify("请先选择模型。", "warning");
			const api = protocols[model.api];
			if (!api) return ui.notify(`指纹检测暂不支持 ${model.api}。`, "warning");
			if (model.headers && Object.keys(model.headers).length) {
				return ui.notify("当前模型使用自定义请求头，SDK 无法复用，未发起检测。", "warning");
			}

			const target = `${model.provider}/${model.id}`;
			busy = true;
			let stage = "读取模型认证";
			try {
				const apiKey = await ctx.modelRegistry.getApiKey(model);
				if (!apiKey) return ui.notify(`${target} 没有可用的 API Key。`, "warning");
				ui.notify(`正在检测 ${target} · 3 次独立请求，首次需下载指纹库。`, "info");
				stage = "加载指纹库";
				detector ??= await loadDetector();
				stage = "请求模型或计算指纹";
				const { analysis, samples } = await detector.detect(
					{ api, baseUrl: model.baseUrl, model: model.id, apiKey, count: 3 },
					{ signal: AbortSignal.timeout(120_000) },
				);
				if (!analysis?.prediction) {
					const status = samples.find(s => s.error)?.error?.match(/\bHTTP\s+[45]\d\d\b/i)?.[0];
					const reason = analysis?.decision === "not_model" ? "数字序列不符合模型特征" : status ?? "未获得有效样本，请检查接口和认证";
					return ui.notify(`${target} · 无法判断：${reason}。`, "warning");
				}
				const confidence = analysis.probability == null ? "无置信度" : `库内置信度 ${(analysis.probability * 100).toFixed(1)}%`;
				ui.notify(`${target} · 有效样本 ${analysis.used_outputs}/3\n指纹最接近 ${analysis.prediction_name || analysis.prediction} · ${confidence}\n仅反映本轮抽样，不能证明实际路由。`, "info");
			} catch {
				// Provider errors can contain sensitive request details.
				ui.notify(`${target} · ${stage}失败。`, "error");
			} finally {
				busy = false;
			}
		},
	});
}
