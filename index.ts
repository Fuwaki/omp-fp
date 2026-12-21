import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { jsx, signal } from "@oh-my-pi/pi-tui";
import { loadDetector, type Analysis, type DetectConfig, type Detector, type Sample } from "lmfpd-sdk";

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

function percent(value: number) {
	if (value < 0.001) return "<0.1%";
	if (value > 0.999) return ">99.9%";
	return `${(value * 100).toFixed(1)}%`;
}

function rankingRows(modelId: string, analysis: Analysis, mode: "preview" | "timeout" | "final") {
	const preview = mode === "preview";
	const { results, used_outputs, probability } = analysis;
	const requested = results.findIndex(item => item.model === modelId);
	const ranks = results.slice(0, 5).map((_, index) => index);
	if (requested >= ranks.length) ranks.push(requested);
	const summary = [preview && "临时排名", mode === "timeout" && "部分超时", `有效样本 ${used_outputs}/3`,
		probability == null ? "无置信度" : "库内置信度",
		requested < 0 && "库内无同名 ID"].filter(Boolean).join(" · ");
	return jsx("col", { children: [
			jsx("text", { text: summary, tone: "muted" }),
			...ranks.map(index => {
				const candidate = results[index];
				const name = candidate.display_name || candidate.model;
				const tone = index === 0 ? "accent" : "neutral";
				return jsx("row", { gap: "sm", children: [
					jsx("text", { text: `${index + 1}. ${name}${index === requested ? "（请求）" : ""}`, tone, grow: 1 }),
					jsx("text", { text: candidate.family_name || candidate.family, tone: "muted" }),
					probability != null && candidate.probability != null && jsx("text", { text: percent(candidate.probability), tone }),
				] });
			}),
			!preview && jsx("text", { text: "仅比较库内候选，不证明路由 · /fp close 收起", tone: "muted" }),
	] });
}

export default function fingerprint(pi: ExtensionAPI) {
	let detector: Detector | undefined;
	let active: AbortController | undefined;
	let showingResult = false;
	pi.on("session_shutdown", () => active?.abort());
	pi.on("before_agent_start", (_, ctx) => {
		if (!showingResult) return;
		showingResult = false;
		ctx.ui.setWidget("omp-fp", undefined);
	});
	pi.registerCommand("fp", {
		description: "实时检测当前模型指纹（3 次独立请求，可能计费）· /fp cancel 取消",
		async handler(args, ctx) {
			const { model, ui } = ctx;
			if (args.trim() === "cancel") {
				if (!active) return ui.notify("没有正在进行的指纹检测。", "info");
				active.abort();
				return;
			}
			if (args.trim() === "close" && !active) {
				showingResult = false;
				return ui.setWidget("omp-fp", undefined);
			}
			if (args.trim()) return ui.notify("/fp 检测当前模型 · /fp cancel 取消 · /fp close 收起结果", "info");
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
			showingResult = false;
			const stage = signal("读取模型认证");
			const started = Date.now();
			const elapsed = signal("0s");
			const rows = [0, 1, 2].map(sampleRow);
			const preview = signal<Analysis | null | undefined>(undefined);
			const finished: Sample[] = [];
			const timer = setInterval(() => elapsed.set(`${Math.floor((Date.now() - started) / 1000)}s`), 1000);
			try {
				ui.setWidget("omp-fp", () => jsx("card", {
					head: `模型指纹 · ${target}`, status: "running",
					children: jsx("col", { children: [
						() => stage() ? jsx("spinner", { label: stage(), tone: "accent" }) : rows.map(row => row.view),
						() => {
							const current = preview();
							if (current === undefined) return;
							return current?.prediction ? rankingRows(model.id, current, "preview")
								: jsx("text", { text: "暂时无法排名，等待其他样本", tone: "muted" });
						},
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
				const scorer = detector;
				const result = await scorer.detect(
					{ api, baseUrl: model.baseUrl, model: model.id, apiKey, count: 3 },
					{
						signal: AbortSignal.any([controller.signal, deadline]),
						onSample(index, sample) {
							rows[index].update(sample);
							if (sample.state !== "complete" && sample.state !== "truncated") return;
							finished[index] = sample;
							const replies = finished.filter(Boolean);
							// detect() scores the final trio. Keep previews in challenge order.
							if (replies.length === 3) return;
							// The SDK rethrows callback errors outside the detect promise.
							let temporary: Analysis | null;
							try {
								temporary = scorer.analyze(replies);
							} catch {
								temporary = null;
							}
							preview.set(temporary);
						},
					},
				);
				controller.signal.throwIfAborted();
				const { samples } = result;
				let { analysis } = result;
				// Cancellation skips SDK scoring, even for already completed replies.
				if (deadline.aborted && !analysis) {
					// SDK 0.4 marks even filled samples cancelled when a sibling times out.
					const retained = samples.filter(s => s.state === "complete" || s.state === "truncated" ||
						(s.state === "cancelled" && s.count >= s.expected_count));
					if (retained.length) analysis = scorer.analyze(retained);
				}
				if (!analysis?.prediction) {
					const status = samples.find(s => s.error?.includes("HTTP"))?.error?.match(/\bHTTP\s+[45]\d\d\b/i)?.[0];
					let reason = status ?? "请求失败，未获得有效样本";
					if (analysis?.decision === "not_model") reason = "数字序列不符合模型特征";
					else if (deadline.aborted) reason = `120 秒超时（各样本收到 ${samples.map(s => s.count).join(" / ")} 个数字）`;
					else if (!status && samples.some(s => s.count)) reason = "返回的有效数字不足";
					return ui.notify(`${target} · 无法判断：${reason}。`, "warning");
				}
				const ranking = analysis;
				const timedOut = deadline.aborted;
				ui.setWidget("omp-fp", () => jsx("card", {
					head: `指纹候选 · ${target}`, status: "done",
					children: rankingRows(model.id, ranking, timedOut ? "timeout" : "final"),
				}));
				showingResult = true;
			} catch {
				if (controller.signal.aborted) return ui.notify("已取消指纹检测。", "info");
				// Provider errors can contain sensitive request details.
				ui.notify(`${target} · ${stage() || "请求模型或计算指纹"}失败。`, "error");
			} finally {
				clearInterval(timer);
				if (!showingResult) ui.setWidget("omp-fp", undefined);
				active = undefined;
			}
		},
	});
}
