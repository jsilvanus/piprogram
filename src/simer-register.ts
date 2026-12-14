/**
 * Self-registration with the media relay (Simer). The Pi registers on start and then heartbeats, so Simer lists
 * it in Tunnus discovery as "Pi - Program <Venue> (<Org>)" and Canva finds it there. Off unless SIMER_REGISTER_URL is set.
 *
 * Env: SIMER_REGISTER_URL (e.g. https://kehitys.riihimaenseurakunta.fi/relay/api/v1/systems/register),
 * SIMER_REGISTRATION_TOKEN (bearer), SIMER_SYSTEM_ID (default "keskuskirkko"), SIMER_VENUE (default "Keskuskirkko"),
 * SIMER_CANVA_TUNNEL_URL (the relay's Canva tunnel for this Pi), SIMER_HEARTBEAT_SECONDS (default 60).
 */

export type PiKind = "program" | "graphics";

export type SimerRegistration = {
  registerUrl: string;
  token?: string | undefined;
  systemId: string;
  venue: string;
  kind: PiKind;
  canvaUrl?: string | undefined;
  heartbeatSeconds: number;
};

const KIND_LABEL: Record<PiKind, string> = { program: "Program", graphics: "Graphics" };

/** The Simer system name for a Pi component, before Simer adds the organization. */
export function piSystemLabel(kind: PiKind, venue: string): string {
  return `Pi - ${KIND_LABEL[kind]} ${venue}`;
}

export function simerRegistrationFromEnv(env: NodeJS.ProcessEnv, kind: PiKind): SimerRegistration | undefined {
  const registerUrl = env.SIMER_REGISTER_URL?.trim();
  if (!registerUrl) return undefined;
  const heartbeat = Number(env.SIMER_HEARTBEAT_SECONDS ?? 60);
  return {
    registerUrl,
    token: env.SIMER_REGISTRATION_TOKEN?.trim() || undefined,
    systemId: (env.SIMER_SYSTEM_ID?.trim() || "keskuskirkko") + (kind === "graphics" ? "-graphics" : ""),
    venue: env.SIMER_VENUE?.trim() || "Keskuskirkko",
    kind,
    canvaUrl: env.SIMER_CANVA_TUNNEL_URL?.trim() || undefined,
    heartbeatSeconds: Number.isFinite(heartbeat) && heartbeat > 0 ? heartbeat : 60,
  };
}

/** Body for POST /api/v1/systems/register. */
export function buildRegistrationBody(reg: SimerRegistration): Record<string, unknown> {
  return {
    id: reg.systemId,
    name: piSystemLabel(reg.kind, reg.venue),
    kind: reg.kind,
    venue: { name: reg.venue },
    ...(reg.canvaUrl ? { canva: reg.canvaUrl } : {}),
    metadata: { kind: reg.kind },
  };
}

/** Heartbeat URL: the register URL with /systems/<id>/heartbeat in place of /systems/register. */
export function heartbeatUrl(reg: SimerRegistration): string {
  return reg.registerUrl.replace(/\/systems\/register\/?$/, `/systems/${encodeURIComponent(reg.systemId)}/heartbeat`);
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number }>;

function headers(reg: SimerRegistration): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(reg.token ? { Authorization: `Bearer ${reg.token}` } : {}),
  };
}

/** Registers the Pi once. Returns the HTTP status (0 on a network error). */
export async function registerWithSimer(reg: SimerRegistration, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<number> {
  try {
    const res = await fetchImpl(reg.registerUrl, { method: "POST", headers: headers(reg), body: JSON.stringify(buildRegistrationBody(reg)) });
    return res.status;
  } catch {
    return 0;
  }
}

/**
 * Registers now and then heartbeats. A failure is logged and retried on the next tick, so a relay that is down
 * at start does not stop the Pi.
 */
export function startSimerRegistration(
  reg: SimerRegistration,
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void },
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): { stop: () => void } {
  const beat = async (): Promise<void> => {
    const status = await registerWithSimer(reg, fetchImpl);
    if (status >= 200 && status < 300) {
      log.info({ systemId: reg.systemId, kind: reg.kind, status }, "registered with media relay");
    } else {
      log.warn({ systemId: reg.systemId, status }, "media relay registration failed; retrying");
    }
    // Heartbeat keeps the system online between full registrations.
    if (status >= 200 && status < 300) {
      try {
        await fetchImpl(heartbeatUrl(reg), { method: "POST", headers: headers(reg), body: "{}" });
      } catch {
        log.warn({ systemId: reg.systemId }, "media relay heartbeat failed");
      }
    }
  };
  void beat();
  const timer = setInterval(() => void beat(), reg.heartbeatSeconds * 1000);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
