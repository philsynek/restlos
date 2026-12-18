# Restlos – Was kochen wir nächste Woche?

Schlanker, selbst gehosteter Essensplaner fürs Mittagessen. Der Wochenplan (Mo–So) wird einmal pro Woche gemacht. Die App erkennt **Reste-Ketten**: Bolognese → Lasagne, KaBroFi → Pizza (Brokkoli). Die Einkaufszutaten gehen per Auswahl an **Bring!**.

## Funktionen

| Bereich | Was es kann |
|---|---|
| Woche | Gericht pro Tag wählen. Gerichte, die die Reste vom Vortag verwerten, stehen oben („♻ Passt zu Resten“). Am Vortag erscheint der Hinweis „👉 Mehr kochen: morgen Lasagne“. „Leere Tage füllen“ wählt per Zufall und bevorzugt Ketten und lange nicht Gekochtes. |
| Board zurücksetzen | Archiviert die Woche für die Statistik, leert den Plan und springt zur nächsten Woche. Wird dieselbe Woche zweimal zurückgesetzt, ersetzt der neue Archiveintrag den alten. |
| Gerichte | Anlegen, ändern, löschen. Pro Gericht: Einkauf, hinterlässt Reste, verwertet Reste, Notiz. Details zu einer Zutat stehen in Klammern dahinter, z. B. `Sahne (vegan)` oder `Hackfleisch (gemischt)`. |
| Einkauf | Zutaten der Woche, zusammengefasst als Checkliste. Abgewählt wird, was schon da ist; das Kästchen „Alle“ oben hakt alle Zutaten an oder ab. Der Rest geht an Bring!. Zutaten mit gleichem Namen werden zusammengefasst, die Details aus den Klammern und die Anzahl kommen als Spezifikation mit (z. B. „Sahne“ mit „vegan, 3×“). Die Gerichte stehen nur in der App („für Bolognese, Lasagne“). |
| Drucken | Wochenplan als A4 und Karten im Visitenkartenformat (85 × 55 mm, 10 pro A4, Rückseite mit Einkaufsliste; Duplex über die lange Kante). |
| Statistik | Verlauf der archivierten Wochen mit Löschen (z. B. Testwochen), Wochen, Mittagessen, Reste-Quote, wie oft und wann zuletzt pro Gericht, häufigste Einkäufe. Grundlage ist das Archiv: Als gekocht zählt, was im Plan stand. |

**Reste-Logik:** Ein Gericht *hinterlässt* Reste (Schlagworte) und *verwertet* Reste. Gericht B passt nach Gericht A, wenn ein Rest von A in „verwertet“ von B steht. Groß- und Kleinschreibung spielt keine Rolle.

## Aufbau

```
restlos/
├── app/
│   ├── server.py          # HTTP-Server + API + SQLite, nur Python-Standardbibliothek
│   └── static/            # index.html, app.js, style.css, icon.svg (kein Build-Schritt)
├── compose.yaml           # TrueNAS Custom App
└── README.md
```

Es gibt keine Abhängigkeiten und kein eigenes Image. Der Container ist das offizielle `python:3.13-alpine`, der Code wird nur lesend eingebunden.

## Installation (TrueNAS 25.10)

1. **Code:** Repo auf den Server klonen, z. B. nach `/mnt/<pool>/restlos`. Der Container bindet daraus nur den Ordner `app/` lesend ein.
2. **Daten-Dataset** anlegen, z. B. `<pool>/apps/restlos`. Besitzer ist `apps` (568:568), damit der Container hineinschreiben darf. Am besten getrennt vom Code und von Arbeitsbereichen für KI-Agenten.
3. **Home Assistant** (optional, für Bring!):
   - Bring!-Integration einrichten (Einstellungen → Geräte & Dienste → Bring!) und Entitäts-ID der Einkaufsliste nachsehen (z. B. `todo.einkauf`).
   - Eigenen HA-Benutzer `restlos` anlegen (kein Admin, nur lokal anmelden) und als dieser einen **Long-Lived Access Token** erstellen.
   - Token in eine Env-Datei außerhalb des Repos legen (`HA_TOKEN=…`, nur root lesbar, 600).
   - In `compose.yaml` `HA_URL`, `BRING_ENTITY` und `env_file` einkommentieren.
4. **App installieren:** Platzhalter in `compose.yaml` anpassen, dann Apps → Discover Apps → ⋮ → *Install via YAML* → Inhalt einfügen.
5. Aufrufen unter `http://<truenas-ip>:8095`. Auf dem Tablet über *Zum Home-Bildschirm* ablegen.

Beim ersten Start legt die App die vier Startgerichte an (Bolognese, Lasagne, KaBroFi, Pizza). Das passiert nur einmal, auch wenn später alle Gerichte gelöscht werden.

## Konfiguration

| Variable | Bedeutung | Standard |
|---|---|---|
| `RESTLOS_PORT` | Port im Container | `8080` |
| `RESTLOS_DB` | SQLite-Datei | `/data/restlos.db` |
| `HA_URL` | Home-Assistant-URL ohne `/` am Ende | – |
| `HA_TOKEN` | Token, per `env_file` aus einer Datei außerhalb des Repos | – |
| `HA_TOKEN_FILE` | alternativ: Datei mit dem Token | – |
| `BRING_ENTITY` | To-do-Entität der Bring!-Liste | – |

Ohne HA-Konfiguration läuft alles außer „An Bring! senden“.

## Update

`git pull` im Repo, danach die App **immer neu starten**: Die Oberfläche ist sofort neu, der Server erst nach dem Neustart. Die Datenbank bleibt dabei erhalten; das Schema wird beim Start angelegt, falls es fehlt. Die Oberfläche wird mit `Cache-Control: no-cache` ausgeliefert, damit Browser nach einem Update nicht die alte Fassung zeigen. Normales Neuladen reicht.

## Backup

Alles Wichtige steht in `restlos.db` im Daten-Dataset. Das Dataset sichern die regulären ZFS-Snapshots bzw. das Backup mit. Vor riskanten Änderungen:

```
sudo zfs snapshot <pool>/apps/restlos@vor-<zweck>-$(date +%Y-%m-%d_%H-%M)
```

## Sicherheit

- **Kein Login.** Die App ist nur fürs LAN gedacht, Port nicht nach außen freigeben. Für Zugriff von unterwegs: hinter einen Reverse Proxy mit Authentifizierung oder per VPN.
- Container: nur lesendes Root-Dateisystem, Code nur lesend, ohne Root, keine Capabilities, `no-new-privileges`.
- Der HA-Token liegt außerhalb des Repos (nur root lesbar) und gehört einem eigenen HA-Benutzer nur für Restlos.

## API

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/api/dishes` | alle Gerichte |
| POST / PUT / DELETE | `/api/dishes[/id]` | Gericht anlegen / ändern / löschen |
| GET / PUT | `/api/plan` | Wochenplan `{week_start, days[7]}` |
| POST | `/api/plan/reset` | archivieren + leeren |
| GET | `/api/stats` | Statistik |
| GET | `/api/history` | archivierte Wochen |
| DELETE | `/api/history/id` | archivierte Woche löschen |
| POST | `/api/bring` | `{items:[{name, description}]}` → HA `todo.add_item` |
| GET | `/api/config` | `{bring: true/false}` |

## Lokal testen

```
RESTLOS_DB=./test.db python app/server.py   # dann http://localhost:8080
```

## Nicht enthalten (bewusst)

Mengen und Portionen, Vorrat bzw. Grocy, Rezeptschritte, Login.
