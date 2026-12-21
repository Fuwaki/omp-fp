import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { jsx, signal } from "@oh-my-pi/pi-tui";
import { loadDetector, type DetectConfig, type Detector, type Sample } from "lmfpd-sdk";

const protocols: Record<string, DetectConfig["api"]> = {
	"openai-completions": "chat_completions",
	"openai-responses": "responses",
	"anthropic-messages": "messages",
};

function sampleRow(index: number) {
	const value = signal<number | null>(null);
	const label = signal("等待响应");
	const tone = signal("muted");
	return {
		view: jsx("row", { gap: "sm", children: [
			jsx("text", { text: `样本 ${index + 1}`, tone: "muted" }),
			jsx("progress", { value, grow: 1, tone }),
			jsx("text", { text: label, tone }),
		] }),
		update({ count, expected_count: goal, state }: Sample) {
			const done = state === "complete" || state === "truncated";
			const failed = state === "failed" || state === "cancelled";
			value.set(count || done || failed ? Math.min(1, count / goal) : null);
			tone.set(failed ? "warning" : done ? "success" : "accent");
			if (failed) label.set(state === "failed" ? "请求失败" : "已停止");
			else if (count || done) label.set(`${count}/${goal}${done ? " 已返回" : ""}`);
			else label.set(state === "streaming" ? "等待数字" : "等待响应");
		},
	};
}

export default function fingerprint(pi: ExtensionAPI) {
	let detector: Detector | undefined;
	let active: AbortController | undefined;
	pi.on("session_shutdown", () => active?.abort());
	pi.registerCommand("fp", {
		description: "实时检测当前模型指纹（3 次独立请求，可能计费）· /fp cancel 取消",
		async handler(args, ctx) {
			const { model, ui } = ctx;
			if (args.trim() === "cancel") {
				if (!active) return ui.notify("没有正在进行的指纹检测。", "info");
				active.abort();
				return;
			}
			if (args.trim()) return ui.notify("/fp 检测当前模型 · /fp cancel 取消", "info");
			if (active) return;
			if (!model) return ui.notify("请先选择模型。", "warning");
			const api = protocols[model.api];
			if (!api) return ui.notify(`指纹检测暂不支持 ${model.api}。`, "warning");
			if (model.headers && Object.keys(model.headers).length) {
				return ui.notify("当前模型使用自定义请求头，SDK 无法复用，未发起检测。", "warning");
			}

			const target = `${model.provider}/${model.id}`;
			const controller = new AbortController();
			active = controller;
			const stage = signal("读取模型认证");
			const started = Date.now();
			const elapsed = signal("0s");
			const rows = [0, 1, 2].map(sampleRow);
			const timer = setInterval(() => elapsed.set(`${Math.floor((Date.now() - started) / 1000)}s`), 1000);
			try {
				ui.setWidget("omp-fp", () => jsx("card", {
					head: `模型指纹 · ${target}`, status: "running",
					children: jsx("col", { children: [
						() => stage() ? jsx("spinner", { label: stage(), tone: "accent" }) : rows.map(row => row.view),
						jsx("text", { text: () => `已用 ${elapsed()} · 采集限时 120 秒 · /fp cancel 取消`, tone: "muted" }),
					] }),
				}));
				const apiKey = await ctx.modelRegistry.getApiKey(model);
				controller.signal.throwIfAborted();
				if (!apiKey) return ui.notify(`${target} 没有可用的 API Key。`, "warning");
				stage.set("加载指纹库");
				detector ??= await loadDetector();
				controller.signal.throwIfAborted();
				stage.set("");
				const deadline = AbortSignal.timeout(120_000);
				const result = await detector.detect(
					{ api, baseUrl: model.baseUrl, model: model.id, apiKey, count: 3 },
					{
						signal: AbortSignal.any([controller.signal, deadline]),
						onSample: (index, sample) => rows[index].update(sample),
					},
				);
				controller.signal.throwIfAborted();
				const { samples } = result;
				let { analysis } = result;
				// Cancellation skips SDK scoring, even for already completed replies.
				if (deadline.aborted && !analysis) {
					// SDK 0.4 marks even filled samples cancelled when a sibling times out.
					const finished = samples.filter(s => s.state === "complete" || s.state === "truncated" ||
						(s.state === "cancelled" && s.count >= s.expected_count));
					if (finished.length) analysis = detector.analyze(finished);
				}
				if (!analysis?.prediction) {
					const status = samples.find(s => s.error?.includes("HTTP"))?.error?.match(/\bHTTP\s+[45]\d\d\b/i)?.[0];
					let reason = status ?? "请求失败，未获得有效样本";
					if (analysis?.decision === "not_model") reason = "数字序列不符合模型特征";
					else if (deadline.aborted) reason = `120 秒超时（各样本收到 ${samples.map(s => s.count).join(" / ")} 个数字）`;
					else if (!status && samples.some(s => s.count)) reason = "返回的有效数字不足";
					return ui.notify(`${target} · 无法判断：${reason}。`, "warning");
				}
				const confidence = analysis.probability == null ? "无置信度" : `库内置信度 ${(analysis.probability * 100).toFixed(1)}%`;
				const note = deadline.aborted ? "部分请求超时 · " : "";
				ui.notify(`${target} · ${note}有效样本 ${analysis.used_outputs}/3\n指纹最接近 ${analysis.prediction_name || analysis.prediction} · ${confidence}\n仅反映本轮抽样，不能证明实际路由。`, "info");
			} catch {
				if (controller.signal.aborted) return ui.notify("已取消指纹检测。", "info");
				// Provider errors can contain sensitive request details.
				ui.notify(`${target} · ${stage() || "请求模型或计算指纹"}失败。`, "error");
			} finally {
				clearInterval(timer);
				ui.setWidget("omp-fp", undefined);
				active = undefined;
			}
		},
	});
}
