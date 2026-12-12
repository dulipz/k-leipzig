import type { APIRoute } from 'astro';
import { mailEnv, mailsSenden, type Mail } from '../../lib/mail';
import { turnstilePruefen } from '../../lib/turnstile';
import { getEnv, plaetzeBuchen, ZuWenigPlaetze, type Buchung } from '../../lib/sinahamala';

export const prerender = false;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });


/** Text bereinigen und kürzen (keine Zeilenumbrüche in einzeiligen Feldern) */
const f = (v: unknown, max = 120) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const lang = (v: unknown, max = 1000) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const mailOk = (m: string) => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i.test(m);

/**
 * Kartenbestellung und Gutschein-Anfrage.
 * Schickt die Anfrage nur an kontakt@ („Antworten“ geht direkt an den Kunden).
 * Die Bestätigung an den Kunden verschickt die Komödie selbst.
 *
 * Kartenbestellungen über die Website ziehen die Tickets automatisch vom
 * Platz-Zähler (/sinahamala) ab – bei 0 wird die Vorstellung ausverkauft.
 * Telefon- und E-Mail-Bestellungen pflegt die Kasse weiter manuell (+ / −).
 */
export const POST: APIRoute = async ({ request, locals }) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ fehler: 'Nicht erlaubt.' }, 403);

  let b: any;
  try { b = await request.json(); } catch { return json({ fehler: 'Ungültige Anfrage.' }, 400); }

  // Spam-Falle: unsichtbares Feld, das nur Bots ausfüllen
  if (f(b?.website)) return json({ ok: true });

  const name = f(b?.name, 80);
  const email = f(b?.email, 120);
  const tel = f(b?.tel, 40);
  if (!name) return json({ fehler: 'Bitte geben Sie Ihren Namen an.' }, 400);
  if (!mailOk(email)) return json({ fehler: 'Bitte geben Sie eine gültige E-Mail-Adresse an.' }, 400);
  if (b?.typ !== 'karten' && b?.typ !== 'gutschein') return json({ fehler: 'Ungültige Anfrage.' }, 400);

  // Bot-Schutz (Cloudflare Turnstile) – VOR dem Abziehen von Plätzen und dem Mailversand
  const pruefung = await turnstilePruefen(locals, request, b?.turnstile, b.typ);
  if (!pruefung.ok) return json({ fehler: pruefung.fehler }, 403);

  const env = mailEnv(locals);
  let anUns: Mail;
  // Für Kartenbestellungen: abgezogene Plätze (zum Zurückgeben, falls die Mail scheitert)
  let rueckgabe: (() => Promise<unknown>) | null = null;

  if (b?.typ === 'karten') {
    const stueck = f(b.stueck), datum = f(b.datum, 60), uhrzeit = f(b.uhrzeit, 10), ort = f(b.ort, 120);
    const anzahl = f(b.anzahl, 20), strasse = f(b.strasse), plz = f(b.plz, 10), stadt = f(b.stadt, 80);
    const msg = lang(b.msg, 1000);
    if (!stueck || !datum) return json({ fehler: 'Bitte wählen Sie eine Vorstellung aus.' }, 400);
    if (!strasse || !plz || !stadt) return json({ fehler: 'Bitte geben Sie Ihre vollständige Anschrift an.' }, 400);

    // --- Plätze automatisch abziehen ---
    const key = f(b.key, 300);
    const n = /^\d{1,3}$/.test(anzahl) ? Number(anzahl) : null; // "mehr als 10" → manuell
    let platzInfo = '';
    if (!key) {
      platzInfo = '⚠ Plätze bitte manuell in /sinahamala abziehen (Vorstellung nicht eindeutig).';
    } else if (n === null || n < 1) {
      platzInfo = `⚠ Plätze bitte manuell in /sinahamala abziehen (Anzahl „${anzahl}“).`;
    } else {
      const sh = getEnv(locals);
      let buchung: Buchung;
      try {
        buchung = await plaetzeBuchen(sh, key, n, stueck);
      } catch (e) {
        if (e instanceof ZuWenigPlaetze) return json({ fehler: e.message }, 409);
        // Speicher (GitHub) nicht erreichbar → Bestellung trotzdem annehmen, Kasse zieht ab
        console.error('Plätze konnten nicht abgezogen werden:', e);
        buchung = { gezaehlt: false };
        platzInfo = `⚠ Plätze konnten NICHT automatisch abgezogen werden – bitte ${n} Platz/Plätze manuell in /sinahamala abziehen.`;
      }
      if (buchung.gezaehlt) {
        platzInfo = `✔ ${n} Platz/Plätze automatisch abgezogen (vorher ${buchung.vorher}, jetzt ${buchung.nachher} frei)` +
          (buchung.status === 'ausverkauft' ? ' – Vorstellung ist jetzt AUSVERKAUFT.' : '.') +
          ' Bitte NICHT noch einmal manuell abziehen.';
        rueckgabe = () => plaetzeBuchen(sh, key, -n, stueck);
      } else {
        if (!platzInfo) platzInfo = 'ℹ Für diese Vorstellung ist kein Platz-Zähler aktiv – nichts abgezogen.';
      }
    }

    const details =
      `Stück: ${stueck}\nDatum: ${datum}\nUhrzeit: ${uhrzeit} Uhr\nSpielort: ${ort || '-'}\nAnzahl Tickets: ${anzahl}\n\n` +
      `Name: ${name}\nE-Mail: ${email}\nTelefon: ${tel || '-'}\n\n` +
      `Anschrift für den Ticketversand:\n${name}\n${strasse}\n${plz} ${stadt}\n\nNachricht: ${msg || '-'}`;

    anUns = {
      to: env.MAIL_TO,
      replyTo: email,
      subject: `Kartenbestellung: ${stueck} am ${datum} (${anzahl} × ${name})`,
      text: `Neue Kartenbestellung über die Website:\n\n${platzInfo}\n\n${details}\n\n– „Antworten“ geht direkt an ${email}.`,
    };
  } else if (b?.typ === 'gutschein') {
    const betrag = f(b.betrag, 20), anzahl = f(b.anzahl, 10), gesamt = f(b.gesamt, 30), zustellung = f(b.zustellung, 80);
    const fuer = f(b.fuer, 80), von = f(b.von, 80), text = lang(b.text, 300);
    const strasse = f(b.strasse), ortZeile = f(b.ort, 100);
    if (!betrag) return json({ fehler: 'Bitte wählen Sie einen Gutscheinwert.' }, 400);

    const details =
      `Gutscheinwert: ${betrag}\nAnzahl: ${anzahl}\nGesamtbetrag: ${gesamt}\nZustellung: ${zustellung}\n\n` +
      `Für: ${fuer || '-'}\nVon: ${von || '-'}\nWunsch-/Glückwunschtext:\n${text || '-'}\n\n` +
      `Name: ${name}\nE-Mail: ${email}\nTelefon: ${tel || '-'}` +
      (strasse || ortZeile ? `\nAnschrift: ${strasse}, ${ortZeile}` : '');

    anUns = {
      to: env.MAIL_TO,
      replyTo: email,
      subject: `Gutschein-Anfrage: ${anzahl} × ${betrag} (${name})`,
      text: `Neue Gutschein-Anfrage über die Website:\n\n${details}\n\n– „Antworten“ geht direkt an ${email}.`,
    };
  } else {
    return json({ fehler: 'Ungültige Anfrage.' }, 400);
  }

  try {
    await mailsSenden(env, [anUns]);
    return json({ ok: true });
  } catch (e) {
    console.error('Mailversand fehlgeschlagen:', e);
    // Bestellung ist nicht angekommen → abgezogene Plätze zurückgeben
    if (rueckgabe) await rueckgabe().catch((err) => console.error('Plätze-Rückgabe fehlgeschlagen:', err));
    return json({ fehler: 'Die Anfrage konnte gerade nicht gesendet werden.' }, 502);
  }
};
