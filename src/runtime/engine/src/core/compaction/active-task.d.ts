import type { AgentMessage } from "../../../../agent/src/index.js";
export declare function collectActiveRequests(messages: AgentMessage[], previous?: string[]): string[];
export declare function boundNarrative(text: string, limit: number): string;
export declare function taskHandoff(narrative: string, requests: string[], files: string): string;
