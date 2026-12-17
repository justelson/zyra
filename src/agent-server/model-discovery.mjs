// One catalog probe per server. Never discard a worker with text generation in flight.
export class ModelDiscovery {
  constructor(server, now = Date.now) {
    this.server = server;
    this.now = now;
    this.failures = 0;
    this.retryAt = 0;
  }

  refresh(params) {
    const key = [params.forceRefresh === true, params.skipAvailability === true].join('/');
    if (this.pending) {
      if (this.key === key) return this.pending;
      return this.pending.then(() => this.refresh(params));
    }
    if (this.now() < this.retryAt) {
      return Promise.reject(Object.assign(new Error('Model discovery temporarily unavailable. Using cached models.'), { code: 'AGENT_SERVER_TIMEOUT' }));
    }
    this.key = key;
    const worker = this.server.getUtilityWorker();
    this.pending = worker.request('warmup', {
      forceRefresh: params.forceRefresh === true,
      skipAvailability: params.skipAvailability === true,
      serverOwnedHarness: true,
    }, { timeoutMs: 60_000 }).then(result => {
      this.failures = this.retryAt = 0;
      return result;
    }).catch(error => {
      if (error?.code === 'AGENT_SERVER_TIMEOUT') {
        this.retryAt = this.now() + Math.min(900_000, 60_000 * 2 ** Math.min(4, this.failures++));
        if (this.failures >= 2) this.retireWhenIdle(worker);
      }
      throw error;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  retireWhenIdle(worker) {
    if (worker !== this.server.utilityWorker || this.server.updateMaintenance) return;
    this.unhealthy = worker;
    if (worker.pending?.size || this.generating) return;
    this.unhealthy = this.server.utilityWorker = null;
    worker.dispose('Model discovery stopped responding.');
  }

  async generate(params, timeoutMs) {
    const worker = this.server.getUtilityWorker();
    this.generating = (this.generating || 0) + 1;
    try {
      return await worker.request('generate_text', params, { timeoutMs });
    } catch (error) {
      if (error?.code === 'AGENT_SERVER_TIMEOUT') this.unhealthy = worker;
      throw error;
    } finally {
      this.generating--;
      if (this.unhealthy === worker) this.retireWhenIdle(worker);
    }
  }
}
