// Cloudflare Turnstile (Bot-Schutz) für die Bestell- und Gutscheinformulare – Browser-Seite.
// Läuft unsichtbar im Hintergrund; nur bei verdächtigen Besuchern erscheint ein Kästchen zum Anklicken.
// Das Skript wird erst geladen, wenn ein Formular geöffnet wird (keine Cookies, schnelle Seiten).
//
// SITE_KEY: Cloudflare-Dashboard → Turnstile → Widget „komoedie-leipzig.de“ → Site Key.
// Der Site Key ist öffentlich und darf im Code stehen. Der zugehörige SECRET Key gehört
// NUR als Secret TURNSTILE_SECRET_KEY in den Worker (siehe src/lib/turnstile.ts).
// '1x00000000000000000000AA' ist Cloudflares Test-Key (lässt immer durch).
export const SITE_KEY = '1x00000000000000000000AA';

declare global {
  interface Window { turnstile?: any; __tsBereit?: () => void }
}

let laden: Promise<any> | null = null;
function skriptLaden(): Promise<any> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  laden ??= new Promise((ok, fehler) => {
    window.__tsBereit = () => ok(window.turnstile);
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__tsBereit';
    s.async = true;
    s.onerror = () => { laden = null; fehler(new Error('Die Sicherheitsprüfung konnte nicht geladen werden.')); };
    document.head.appendChild(s);
  });
  return laden;
}

/** Bot-Schutz für ein Formular. container = leeres <div>, in das ggf. das Kästchen kommt. */
export function botSchutz(container: HTMLElement, action: string) {
  let id: string | null = null;
  let token = '';
  let warten: Array<(t: string) => void> = [];

  async function start() {
    if (id !== null) return;
    const ts = await skriptLaden();
    if (id !== null) return;
    id = ts.render(container, {
      sitekey: SITE_KEY,
      action,
      language: 'de',
      appearance: 'interaction-only', // Kästchen nur, wenn Cloudflare nachfragen muss
      callback: (t: string) => { token = t; warten.splice(0).forEach((f) => f(t)); },
      'expired-callback': () => { token = ''; },
    });
  }

  return {
    /** Beim Öffnen des Formulars aufrufen – die Prüfung läuft, während der Kunde tippt. */
    start: () => { start().catch(() => { /* Fehler zeigt token() beim Absenden */ }); },
    /** Token holen (wartet kurz, falls die Prüfung noch läuft). */
    async token(): Promise<string> {
      await start();
      if (token) return token;
      return new Promise((ok, nein) => {
        const f = (t: string) => { clearTimeout(timer); ok(t); };
        const timer = setTimeout(() => {
          warten = warten.filter((x) => x !== f);
          nein(new Error('Bitte bestätigen Sie kurz über dem Button, dass Sie kein Roboter sind, und senden Sie dann erneut.'));
        }, 20000);
        warten.push(f);
      });
    },
    /** Nach jedem Absenden: Token ist nur einmal gültig. */
    reset() {
      token = '';
      if (id !== null) window.turnstile?.reset(id);
    },
  };
}
