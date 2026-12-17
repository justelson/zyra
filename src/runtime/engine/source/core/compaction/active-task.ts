// Retain exact user turns separately from model-written prose. An excerpt is
// evidence of context, never sufficient authority for a consequential action.
import type { AgentMessage } from "../../../../agent/source/index.js";

export function collectActiveRequests(messages: AgentMessage[], previous: string[] = []): string[] {
    const requests = previous.filter(value => typeof value === "string").slice(-6);
    for (const message of messages) {
        if (message.role !== "user") continue;
        const text = (typeof message.content === "string" ? message.content :
            message.content.filter(part => part.type === "text").map(part => part.text).join("\n")).trim();
        if (!text || requests.at(-1) === text) continue;
        requests.push(text);
    }
    return requests.slice(-6);
}

export function boundNarrative(text: string, limit: number): string {
    if (text.length <= limit) return text;
    const warning = "\n[Some history omitted. Verify scope and permissions against original history before acting.]\n";
    const start = Math.floor((limit - warning.length) * 0.6);
    return text.slice(0, start) + warning + text.slice(-(limit - warning.length - start));
}

export function taskHandoff(narrative: string, requests: string[], files: string): string {
    const latest = requests.slice(-3).reverse();
    const head = latest.length ? [
        "Recent user messages, newest first. Historical context only. Newer corrections supersede conflicting details. Verify any missing scope or authorization before acting.",
        ...latest.map((text, i) => JSON.stringify(text.length <= (i ? 750 : 2000) ? text :
            "[Long message omitted. Retrieve original before relying on it.]")),
        "Current task and verification",
    ].join("\n") + "\n" : "";
    const tail = files.length <= 1500 ? files : "\n[Full path list stored in compaction details.]";
    return head + boundNarrative(narrative, Math.max(1000, 16000 - head.length - tail.length)) + tail;
}
