import type { ResponseCreateParamsStreaming } from "openai/resources/responses/responses.js";
import type { Model, ProviderEnv, SimpleStreamOptions, StreamFunction, StreamOptions } from "../types.js";
export { getOpenAICodexRequestDiagnostics, type OpenAICodexRequestDiagnostic } from "./codex-request-diagnostics.js";
export interface OpenAICodexResponsesOptions extends StreamOptions {
    reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    reasoningSummary?: "auto" | "concise" | "detailed" | "off" | "on" | null;
    serviceTier?: ResponseCreateParamsStreaming["service_tier"];
    textVerbosity?: "low" | "medium" | "high";
    toolChoice?: "auto" | "none" | "required";
}
export declare const stream: StreamFunction<"openai-codex-responses", OpenAICodexResponsesOptions>;
export declare const streamSimple: StreamFunction<"openai-codex-responses", SimpleStreamOptions>;
export interface OpenAICodexWebSocketDebugStats {
    requests: number;
    connectionsCreated: number;
    connectionsReused: number;
    cachedContextRequests: number;
    storeTrueRequests: number;
    fullContextRequests: number;
    deltaRequests: number;
    lastInputItems: number;
    lastDeltaInputItems?: number;
    lastPreviousResponseId?: string;
    websocketFailures: number;
    sseFallbacks: number;
    websocketFallbackActive?: boolean;
    lastWebSocketError?: string;
    websocketRetryAt?: number;
    lastRequestBytes?: number;
    lastFullRequestBytes?: number;
    lastLatencyMs?: number;
    lastRetries?: number;
    lastCacheRead?: number;
    lastUncachedInput?: number;
}
export declare function getOpenAICodexWebSocketDebugStats(sessionId: string): OpenAICodexWebSocketDebugStats | undefined;
export declare function resetOpenAICodexWebSocketDebugStats(sessionId?: string): void;
export declare function closeOpenAICodexWebSocketSessions(sessionId?: string): void;
export declare function cancelOpenAICodexPreconnect(sessionId?: string): void;
export declare function preconnectOpenAICodexWebSocket(model: Model<"openai-codex-responses">, options: {
    apiKey: string;
    sessionId: string;
    tier: "default" | "priority" | "ultrafast";
    env?: ProviderEnv;
}): Promise<boolean>;
