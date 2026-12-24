/**
 * How long a run has been on its present step. Batches cost half, but an answer may take up to a
 * day; the user's rule (2026-12-23): no step waits more than 30 minutes, then the full price.
 */
export class StepClock {
  private step = '';
  private since: number;

  constructor(
    private readonly limitMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.since = now();
  }

  /** Called with every progress line: a new step starts the clock again, more of the same doesn't. */
  at(step: string): void {
    if (step === this.step) return;
    this.step = step;
    this.since = this.now();
  }

  late(): boolean {
    return this.now() - this.since >= this.limitMs;
  }
}
