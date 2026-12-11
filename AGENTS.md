# AGENTS.md – Regeln für KI-Agenten in diesem Repo

Gilt für Claude Code, OpenCode, Codex & Co. Projektdoku: `README.md`.

## Projekt
Restlos ist ein selbst gehosteter Essensplaner fürs Mittagessen: ein Wochenplan Mo–So mit Reste-Ketten (Gerichte *hinterlassen* und *verwerten* Reste) und optionaler Übertragung des Einkaufs an Bring! über Home Assistant (`todo.add_item`).

## Arbeitsweise (verbindlich)
1. **Erst Konzept, dann Code:** Idee und Vorgehen kurz beschreiben und auf das Okay des Maintainers warten. Nicht einfach loslegen.
2. **Nichts raten:** Pfade, Entitäts-IDs, Netzwerkadressen und Dataset-Namen nachfragen oder nachsehen, nie annehmen.
3. **Schlank bleiben:** nur Python-Standardbibliothek und Vanilla-JS, kein Framework, kein Build-Schritt, keine neuen Abhängigkeiten ohne Absprache.
4. **Dokumentieren:** Jede Änderung an Verhalten, Konfiguration oder Setup kommt in `README.md`.
5. **Minimale Rechte:** eigener HA-Benutzer und Token nur für Restlos, keine geteilten Keys.
6. **Das Repo ist öffentlich:** keine Namen, keine persönlichen Daten, keine konkreten Pfade, IPs, Hostnamen oder Details der Infrastruktur, keine Geheimnisse, auch nicht in Commit-Nachrichten. Stattdessen Platzhalter wie `<pool>` oder `<ha-ip>`.
7. Commit-Nachrichten auf Deutsch, kurz und beschreibend.

## Betrieb
- Container `python:3.13-alpine`, Code nur lesend unter `/app`, Daten unter `/data`, siehe `compose.yaml`.
- Update: `git pull`, danach **immer** App neu starten.
- Agenten haben keinen Zugriff auf die App-Daten.

## Testen
```
RESTLOS_DB=/tmp/test.db python app/server.py   # http://localhost:8080
```
Vor jedem Commit: Server starten, betroffene API-Aufrufe per curl prüfen, `node --check app/static/app.js`.
