import type { ChatProvider, ProviderEvent, ProviderInput } from "./types";

/** Scripted provider for tests, previews and local dev. Replays one script per call, in order. */
export class FakeProvider implements ChatProvider {
  readonly kind = "fake" as const;
  calls: ProviderInput[] = [];
  constructor(private scripts: ProviderEvent[][] = [[{ type: "text", delta: "Hello from the preview assistant." }, { type: "done" }]]) {}

  async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
    this.calls.push(input);
    const script = this.scripts[Math.min(this.calls.length - 1, this.scripts.length - 1)] ?? [];
    for (const ev of script) yield ev;
  }
}
