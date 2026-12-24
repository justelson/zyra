// Zyra-maintained runtime. Derived from MIT-licensed Pi; see ../LICENSE and provenance.json.
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "../../../providers/source/index.js";

type AvailabilityCredentials = ReadonlyMap<string, Credential>;
interface AvailabilityStore extends CredentialStore {
	readAvailabilitySnapshot?(options: AuthOperationOptions): Promise<AvailabilityCredentials>;
}

/** Async credential store overlay for non-persistent runtime API keys. */
export class RuntimeCredentials implements CredentialStore {
	private readonly store: AvailabilityStore;
	private readonly overrides = new Map<string, string>();
	private readonly availability = new WeakMap<AbortSignal, AvailabilityCredentials>();

	constructor(store: CredentialStore) {
		this.store = store;
	}

	setRuntimeApiKey(providerId: string, apiKey: string): void {
		this.overrides.set(providerId, apiKey);
	}

	removeRuntimeApiKey(providerId: string): void {
		this.overrides.delete(providerId);
	}

	hasRuntimeApiKey(providerId: string): boolean {
		return this.overrides.has(providerId);
	}

	/** Share reads only inside one all-provider availability pass. A private
	 * signal keeps concurrent sends and checks using the caller's signal live. */
	async withAvailabilitySnapshot(signal: AbortSignal, check: (pass: AbortSignal) => Promise<void>): Promise<void> {
		if (!this.store.readAvailabilitySnapshot) return check(signal);
		signal.throwIfAborted();
		const pass = AbortSignal.any([signal]);
		const snapshot = await this.store.readAvailabilitySnapshot({ signal: pass });
		pass.throwIfAborted();
		this.availability.set(pass, snapshot);
		try {
			await check(pass);
		} finally {
			this.availability.delete(pass);
		}
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const override = this.overrides.get(providerId);
		if (override) return { type: "api_key", key: override };
		const snapshot = options?.signal && this.availability.get(options.signal);
		return snapshot ? structuredClone(snapshot.get(providerId)) : this.store.read(providerId, options);
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		const snapshot = options?.signal && this.availability.get(options.signal);
		const stored = snapshot
			? Array.from(snapshot, ([providerId, credential]) => ({ providerId, type: credential.type }))
			: await this.store.list(options);
		const entries = new Map(stored.map((entry) => [entry.providerId, entry]));
		options?.signal?.throwIfAborted();
		for (const providerId of this.overrides.keys()) {
			entries.set(providerId, { providerId, type: "api_key" });
		}
		return [...entries.values()];
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		return this.store.modify(providerId, fn, options);
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		await this.store.delete(providerId, options);
		this.overrides.delete(providerId);
	}
}
