# Mini-Bloomberg – Aktien-Watchlist (PWA)

Statische Web-App, kein eigener PC/Server nötig. Kurse werden direkt im Browser geladen.

## Datenquellen

| Quelle | Wofür | Gratis-Limit | Einrichtung |
|---|---|---|---|
| **Twelve Data** | US-Aktien/ETFs, Gold/Silber/Platin, EUR/USD | 800 Credits/Tag, 8/Minute | Schlüssel: https://twelvedata.com/register → Dashboard → *API Keys* |
| **Yahoo Finance** über eigenen **Cloudflare Worker** | Xetra und andere europäische Börsen, ca. 15 Min. verzögert | Cloudflare: 100.000 Abrufe/Tag | siehe unten |
| Alpha Vantage (optional, alt) | Xetra nur Schlusskurse | 25 Abrufe/Tag | nicht mehr nötig |

- Gold/Silber in EUR = XAU/USD ÷ EUR/USD.
- ASML, SAP, Novo Nordisk laufen in der Start-Watchlist über die US-Notierung (USD). Wer sie lieber
  in EUR an Xetra will: im Editor suchen (z. B. „SAP") und den Eintrag `SAP.DE · XETRA` hinzufügen.
- Yahoo ist keine offizielle Schnittstelle. Fällt sie mal aus, zeigt die App die zuletzt gespeicherten Kurse.

## Cloudflare Worker einrichten (einmalig, ca. 10 Minuten)

1. Auf https://dash.cloudflare.com/sign-up ein kostenloses Konto anlegen und die E-Mail bestätigen.
2. Links im Menü **Compute (Workers)** → **Workers & Pages** öffnen
   (bei manchen Konten heißt es nur „Workers & Pages").
3. **Create** (bzw. *Create application*) → **Start with Hello World!** → Namen eingeben, z. B. `kurse` → **Deploy**.
   Cloudflare fragt beim ersten Mal nach einer eigenen Subdomain (z. B. `saxmartl`) – frei wählbar.
4. Danach **Edit code** anklicken. Links ist die Datei `worker.js` offen.
   Den gesamten Inhalt löschen und den Inhalt von [`worker/worker.js`](worker/worker.js) aus diesem Ordner einfügen.
5. Oben rechts **Deploy** klicken.
6. Die Adresse des Workers steht oben, z. B. `https://kurse.saxmartl.workers.dev`.
   Zum Prüfen im Browser öffnen: `https://kurse.saxmartl.workers.dev/ping` → `{"ok":true,...}`.
7. In der App **⚙** → Feld **Yahoo-Proxy-Adresse** → Adresse einfügen → **Proxy testen** → **Speichern**.

Optional, wenn die App auf GitHub Pages läuft: In `worker.js` ganz oben bei `ALLOWED_ORIGINS`
die eigene Adresse eintragen, damit nur deine App den Proxy benutzen kann, z. B.
`const ALLOWED_ORIGINS = ['https://DEINNAME.github.io', 'http://localhost:8765'];` → erneut **Deploy**.

## Lokal testen

```
python -m http.server 8765 --directory watchlist
```
→ http://localhost:8765

## Auf GitHub Pages veröffentlichen

1. Auf github.com ein neues Repository anlegen, z. B. `watchlist` (öffentlich).
2. Den Inhalt dieses Ordners hochladen (*Add file → Upload files*).
3. *Settings → Pages → Source: Deploy from a branch → main / (root)* → Speichern.
4. Nach 1–2 Minuten läuft die App unter `https://<benutzername>.github.io/watchlist/`.
5. Am Handy in Chrome öffnen → Menü ⋮ → *App installieren* / *Zum Startbildschirm*.

Schlüssel und Proxy-Adresse stehen nicht im Code. Sie werden in der App eingegeben und nur im Browser
gespeichert (pro Gerät einmal eingeben). Watchlist zwischen PC und Handy übertragen:
Einstellungen → Exportieren / Importieren.

## Nach Änderungen

In `sw.js` die `VERSION` hochzählen (z. B. `wl-v4`), sonst zeigt die installierte App noch die alte Version.
Nach einem Update die App zweimal neu laden.
