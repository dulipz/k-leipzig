// Cloudflare Turnstile – Server-Prüfung der Formular-Tokens.
//
// Cloudflare → Workers & Pages → k-leipzig → Settings → Variables and Secrets:
//   TURNSTILE_SECRET_KEY – Secret Key des Turnstile-Widgets (als Secret!)
// Solange der Key fehlt, wird NICHT geprüft (nur Warnung im Log) – so bricht nichts,
// bevor Turnstile im Dashboard eingerichtet ist.

export type Pruefung = { ok: true } | { ok: false; fehler: string };

export async function turnstilePruefen(locals: any, request: Request, token: unknown, action: string): Promise<Pruefung> {
  const rt = (locals?.runtime?.env ?? {}) as Record<string, string | undefined>;
  const secret = rt.TURNSTILE_SECRET_KEY ?? (import.meta.env as any).TURNSTILE_SECRET_KEY;
  if (!secret) {
    if (!import.meta.env.DEV) console.warn('TURNSTILE_SECRET_KEY fehlt – Bot-Schutz ist AUS.');
    return { ok: true };
  }
  const t = String(token ?? '');
  if (!t || t.length > 2048) return { ok: false, fehler: 'Die Sicherheitsprüfung fehlt. Bitte laden Sie die Seite neu und versuchen Sie es noch einmal.' };

  const body = new FormData();
  body.append('secret', secret);
  body.append('response', t);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) body.append('remoteip', ip);

  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const j: any = await res.json();
    if (j.success && (!j.action || j.action === action)) return { ok: true };
    console.warn('Turnstile abgelehnt:', j['error-codes']);
  } catch (e) {
    console.error('Turnstile nicht erreichbar:', e);
  }
  return { ok: false, fehler: 'Die Sicherheitsprüfung ist fehlgeschlagen. Bitte laden Sie die Seite neu und versuchen Sie es noch einmal.' };
}
