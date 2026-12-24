import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "../../../providers/src/index.js";
/** Async credential store overlay for non-persistent runtime API keys. */
export declare class RuntimeCredentials implements CredentialStore {
    private readonly store;
    private readonly overrides;
    private readonly availability;
    constructor(store: CredentialStore);
    setRuntimeApiKey(providerId: string, apiKey: string): void;
    removeRuntimeApiKey(providerId: string): void;
    hasRuntimeApiKey(providerId: string): boolean;
    /** Share reads only inside one all-provider availability pass. A private
     * signal keeps concurrent sends and checks using the caller's signal live. */
    withAvailabilitySnapshot(signal: AbortSignal, check: (pass: AbortSignal) => Promise<void>): Promise<void>;
    read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined>;
    list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]>;
    modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined>;
    delete(providerId: string, options?: AuthOperationOptions): Promise<void>;
}
