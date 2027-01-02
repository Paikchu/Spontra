import type { Message } from "@earendil-works/pi-ai";
import type { ProgressCaption, UserAgentProgress, UserToolProgress } from "./contract.ts";
import type { InquiryPhase } from "./inquiry.ts";

const inquiryTitles = {
  planning: "规划研究", collecting: "查找研究资料", analyzing: "分析研究证据",
  drafting: "撰写研究报告", reviewing: "审阅研究报告", revising: "修订研究报告",
} satisfies Record<InquiryPhase, string>;

export function inquiryProgress(phase: InquiryPhase): UserAgentProgress {
  const compactTitle = inquiryTitles[phase];
  return { phase, title: "正在" + compactTitle, compactTitle };
}

const stage = (phase: UserAgentProgress["phase"], action: string): UserAgentProgress =>
  ({ phase, title: "正在" + action, compactTitle: action });

const processing = stage("waiting", "处理");
const preparingTool = stage("preparing", "准备执行操作");
const layout = stage("layout", "整理图表");

// One per HTTP turn, never stored in chat history or in the model context.
// Only captions chosen by the host can cross the wire.
export class TurnProgress {
  private readonly tools = new Map<string, ProgressCaption>();
  private readonly observations = new Map<string, ProgressCaption>();
  private generation?: { id: number; analysis?: ProgressCaption; armed: boolean; accepted: boolean };
  private current = processing;
  private last?: UserAgentProgress;
  private layouts = 0;
  private readonly publish: (value: UserAgentProgress) => void;

  constructor(publish: (value: UserAgentProgress) => void) {
    this.publish = publish;
  }

  private flush() {
    const action = Array.from(this.tools.values()).at(-1);
    const next = action ? { phase: "tool" as const, ...action }
      : this.layouts ? layout : this.current;
    const { phase, title, compactTitle } = next;
    if (this.last?.phase === phase && this.last.title === title && this.last.compactTitle === compactTitle) return;
    this.last = { phase, title, compactTitle };
    this.publish(this.last);
  }

  show(phase: UserAgentProgress["phase"], action: string | ProgressCaption) {
    this.current = typeof action === "string" ? stage(phase, action) : { phase, ...action };
    this.flush();
  }

  tool(status: "running" | "done" | "error", step: UserToolProgress) {
    if (status === "running") {
      this.tools.set(step.callId, { title: step.title, compactTitle: step.compactTitle });
    } else {
      if (!this.tools.delete(step.callId)) return;
      if (status === "done" && step.analysis) this.observations.set(step.callId, step.analysis);
      this.current = processing;
    }
    this.flush();
  }

  // Match successful observations against the tool results actually restored
  // into this generation. Neither a completed tool nor a historical receipt suffices.
  prepare(id: number, messages: readonly Message[]) {
    const subjects = new Map<string, ProgressCaption>();
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      // Pi also appends the current system instructions after tool results.
      if (msg?.role === "system") continue;
      if (msg?.role !== "toolResult") break;
      const subject = this.observations.get(msg.toolCallId);
      if (!subject || msg.isError || !msg.content.some(part => part.type === "text" && part.text.trim())) continue;
      subjects.set(subject.title, subject);
    }
    const analysis = subjects.size > 1 ? stage("analyzing", "综合分析资料") : subjects.values().next().value;
    this.generation = { id, analysis, armed: false, accepted: false };
  }

  arm(id: number) {
    if (this.generation?.id === id) this.generation.armed = true;
  }

  // A granted budget does not mean the provider has accepted this request.
  requesting() {
    const generation = this.generation;
    if (!generation?.armed) return;
    generation.armed = false;
    generation.accepted = false;
    this.show("requesting", generation.analysis ? "提交分析请求" : "处理问题");
    return () => {
      if (this.generation !== generation) return;
      generation.accepted = true;
      if (generation.analysis) this.show("analyzing", generation.analysis);
    };
  }

  partial(id: number | undefined, message: unknown) {
    const generation = this.generation;
    if (!generation?.accepted || id !== generation.id || !message || typeof message !== "object") return;
    const blocks = (message as { content?: unknown }).content;
    const tail = Array.isArray(blocks) ? blocks.at(-1) : undefined;
    // Never copy a reasoning block, signature, or even a snippet into a caption.
    if (tail?.type === "thinking" && !tail.redacted && typeof tail.thinking === "string" && tail.thinking.trim()) {
      if (generation.analysis) this.show("analyzing", generation.analysis);
      else this.show("thinking", "思考");
    } else if (tail?.type === "text" && typeof tail.text === "string" && tail.text.trim()) {
      this.show("writing", "生成内容");
    } else if (tail?.type === "toolCall") {
      this.show("preparing", preparingTool);
    }
  }

  response(id: number, reason: string, hasText: boolean) {
    if (this.generation?.id !== id) return;
    this.generation = undefined;
    if (reason === "toolUse") {
      this.observations.clear();
      this.current = preparingTool;
    } else {
      this.current = hasText && (reason === "stop" || reason === "length") ? stage("finishing", "整理回复") : processing;
    }
    this.flush();
  }

  async withLayout<T>(work: () => Promise<T>) {
    this.layouts++;
    this.flush();
    try { return await work(); }
    finally {
      this.layouts--;
      this.flush();
    }
  }
}
