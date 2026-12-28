/**
 * The snapshot the web app writes to the HOSTNAMES KV and the edge reads before serving anything.
 * One definition, used by both sides. The edge fails closed on a missing or non-live snapshot.
 */
export interface AgentGate {
  agentId: string;
  slug: string;
  ownerName: string;
  role?: string;
  photoUrl?: string;
  status: "preview" | "live" | "paused";
  entitlementActive: boolean;
  /** When access ends by date alone (ms). Enforced here because a gate can outlive the period it was built for. */
  entitlementUntil?: number;
  providerKind: "hosted" | "hermes";
  providerHealthy: boolean;
  accent: string;
  /** Colours, corners and font style read from the owner's website, for the standalone page. */
  siteTheme?: { bg: string; ink: string; accent: string; onAccent: string; radius: number; font: "sans" | "serif" | "mono" };
  /** The address visitors and owners actually reach, when it is not {slug}.example.com. */
  publicHost?: string;
  allowedOrigins: string[];
  hostnameVerified: boolean;
  /** Bump on every change so the edge refreshes cached integration tokens. */
  configRevision: number;
  integrations?: IntegrationConfig;
}

/** Sealed tokens only. The integrations Worker is the sole code that can open them. */
export interface IntegrationConfig {
  calendar?:
    | { kind: "google"; integrationId: string; encryptedToken: string; calendarId?: string }
    | { kind: "calcom"; eventLink: string };
  telegramChatId?: number;
  ownerEmail?: string;
}
