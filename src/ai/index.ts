/**
 * Placeholder for future AI integration (Claude, internal LLM gateway, etc).
 *
 * The wizard and validators can call into an AiAssistant to get
 * suggestions — column descriptions, test inference, alternative SQL.
 * No implementation today: the only registered provider is the
 * NoopAiAssistant, which returns empty results so the rest of the
 * extension stays deterministic and offline.
 *
 * When the team is ready to ship a real provider, drop a new class in
 * here that talks to the internal gateway and register it in
 * extension.ts. The contract below intentionally returns Promises and
 * cancellable tokens so a real provider can stream/abort.
 */
export interface AiAssistant {
  /** Suggest a description for a given dbt model or column. */
  suggestDescription(opts: AiDescriptionRequest): Promise<string | undefined>;

  /** Suggest tests for a column based on its name and the model context. */
  suggestTests(opts: AiTestRequest): Promise<string[]>;

  /** Whether this provider is configured and able to respond. */
  isAvailable(): boolean;
}

export interface AiDescriptionRequest {
  modelName: string;
  columnName?: string;
  /** Optional surrounding SQL/YAML context. */
  context?: string;
}

export interface AiTestRequest {
  modelName: string;
  columnName: string;
  context?: string;
}

/** Default implementation. Always offline. */
export class NoopAiAssistant implements AiAssistant {
  async suggestDescription(): Promise<undefined> {
    return undefined;
  }
  async suggestTests(): Promise<string[]> {
    return [];
  }
  isAvailable(): boolean {
    return false;
  }
}
