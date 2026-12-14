# overleaf-mcp

Ein MCP-Server für **Overleaf Community Edition**, der als Zusatzcontainer
neben einer Installation mit dem [Overleaf Toolkit](https://github.com/overleaf/toolkit)
läuft. Damit können Claude und andere MCP-Clients die Projekte eines
Overleaf-Kontos lesen, bearbeiten und kompilieren.

Änderungen an Dokumenten laufen über denselben Weg wie die Eingaben im
Editor. Wer das Projekt gerade im Browser offen hat, sieht sie sofort, wie
bei einer Person, die mitschreibt. Umgekehrt liest der Server immer den
aktuellen Stand, auch ungespeicherte Eingaben aus offenen Editoren.

Getestet mit Overleaf CE 6.3.4 (Toolkit-Version 6.3.4).

## Werkzeuge

| Werkzeug | Zweck |
| --- | --- |
| `list_projects` | Projekte des Kontos, zuletzt geänderte zuerst, optional nach Name gefiltert |
| `list_files` | Ordner, Dokumente und Binärdateien eines Projekts, dazu das Hauptdokument |
| `read_file` | Dokument als Text, optional nur bestimmte Zeilen und mit Zeilennummern; Bilder bis 1 MB als Bild |
| `search_project` | Text oder regulären Ausdruck in allen Dokumenten suchen |
| `edit_file` | Textstellen ersetzen; jede Stelle muss genau einmal vorkommen |
| `write_file` | Textdatei anlegen oder komplett ersetzen; fehlende Ordner werden angelegt |
| `upload_file` | Binärdatei (Bild, PDF-Grafik …) als Base64 hochladen |
| `delete_file` | Datei oder Ordner löschen |
| `create_project` | Neues Projekt anlegen, optional mit Inhalt für `main.tex` |
| `set_main_document` | Hauptdokument festlegen |
| `compile` | Kompilieren; liefert Status, Fehler mit Datei und Zeile, Warnungen, Overfull/Underfull-Boxen und einen PDF-Link |
| `get_compile_log` | Rohes LaTeX-Log des letzten Laufs, optional gefiltert oder nur das Ende |
| `get_download_link` | Eine Stunde gültiger Link auf das Projekt als ZIP oder auf die PDF |

Der Server arbeitet nur mit Projekten, auf die das eingestellte Konto
Zugriff hat. Projekte, die es nur lesen darf, kann es auch über den Server
nur lesen.

## Wie es funktioniert

Die internen Dienste von Overleaf CE (Document-Updater, Compile-Dienst,
Filestore …) lauschen im Container `sharelatex` nur auf `127.0.0.1`. Der
MCP-Container teilt sich deshalb den Netzwerk-Namespace mit `sharelatex`
(`network_mode: service:sharelatex`) und erreicht sie so, ohne dass
Overleaf selbst verändert wird.

| Aufgabe | Weg |
| --- | --- |
| Projekte und Dateibäume | MongoDB (nur lesen, Ausnahme: Hauptdokument setzen) |
| Dokumente lesen und ändern | Document-Updater, wie der Editor |
| Dateien anlegen, ersetzen, löschen | interne Web-API (dieselbe Schnittstelle wie die Dropbox-Synchronisierung) |
| Neue Projekte, ZIP-Export | interne Web-API |
| Kompilieren | Compile-Dienst (CLSI), Ausgabe über dessen internen Nginx |

Die interne Web-API verlangt das Passwort `WEB_API_PASSWORD`. Overleaf CE
erzeugt es bei jedem Neuerstellen des Containers neu, außer es ist
zusammen mit vier weiteren Geheimnissen fest eingestellt. Schritt 2 der
Installation erledigt das.

## Installation

Die Pfade gehen davon aus, dass das Toolkit in `/srv/overleaf-toolkit`
liegt. Passe sie an deine Installation an. Wichtig ist nur, dass dieses
Repository **neben** dem Toolkit-Ordner liegt (siehe Schritt 1).

### 1. Repository neben das Toolkit legen

```bash
cd /srv
git clone <URL dieses Repositorys> overleaf-mcp
```

Ergebnis: `/srv/overleaf-toolkit` und `/srv/overleaf-mcp` im selben Ordner.

### 2. Overleaf-Geheimnisse festschreiben

Füge die Zeilen aus [`deploy/variables.env.snippet`](deploy/variables.env.snippet)
an `/srv/overleaf-toolkit/config/variables.env` an und fülle sie mit
Zufallswerten:

```bash
openssl rand -hex 24
```

`STAGING_PASSWORD` und `V1_HISTORY_PASSWORD` müssen **denselben** Wert
haben, sonst funktioniert der Versionsverlauf nicht mehr.

Nebenwirkung: Beim nächsten Neustart werden alle Nutzer einmal abgemeldet,
weil `CRYPTO_RANDOM` die Sitzungen signiert (sofern kein
`OVERLEAF_SESSION_SECRET` gesetzt ist). Das passiert bisher bei jedem
Upgrade ohnehin. Danach bleiben Sitzungen auch über Neustarts erhalten.

### 3. MCP-Server konfigurieren

```bash
cp /srv/overleaf-mcp/deploy/overleaf-mcp.env.example /srv/overleaf-toolkit/config/overleaf-mcp.env
chmod 600 /srv/overleaf-toolkit/config/overleaf-mcp.env
```

Dann in `config/overleaf-mcp.env` eintragen:

- `MCP_TOKEN`: neues Geheimnis, z. B. `openssl rand -hex 32`
- `OVERLEAF_USER_EMAIL`: E-Mail-Adresse deines Overleaf-Kontos
- `WEB_API_PASSWORD`: derselbe Wert wie in `variables.env`
- `PUBLIC_URL`: öffentliche Adresse des MCP-Servers, z. B. `https://mcp.tex.example.org`

### 4. Compose-Override einbinden

```bash
cp /srv/overleaf-mcp/deploy/docker-compose.override.yml /srv/overleaf-toolkit/config/
```

Falls dort schon eine `docker-compose.override.yml` liegt, füge die beiden
Abschnitte von Hand ein.

### 5. Starten

> **Vorher prüfen: zusätzlich installierte TeX-Pakete.** Dieser Schritt
> erstellt den Container `sharelatex` neu. Alles, was nachträglich mit
> `tlmgr install` im laufenden Container installiert wurde (z. B.
> `scheme-full`), geht dabei verloren, wenn es nicht in ein eigenes Image
> übernommen wurde. Das Standard-Image enthält nur eine Minimal-Installation
> (ohne `acmart`, `xkeyval` usw.). Prüfe mit
> `docker exec sharelatex kpsewhich xkeyval.sty`. Gibt der Befehl einen Pfad
> aus und nutzt `config/version` noch das Standard-Image, sichere den Stand
> zuerst als eigenes Image, wie in der Toolkit-Doku `doc/ce-upgrading-texlive.md`
> beschrieben (`docker commit sharelatex sharelatex/sharelatex:<version>-with-texlive-full`
> und diesen Tag in `config/version` eintragen).

```bash
cd /srv/overleaf-toolkit && bin/up -d
```

Der Container `sharelatex` wird dabei neu erstellt (kurze Unterbrechung),
und `overleaf-mcp` wird gebaut und gestartet. Prüfen:

```bash
curl http://127.0.0.1:8090/health
```

```bash
docker logs overleaf-mcp
```

Erwartet: `{"ok":true}` und `overleaf-mcp listening on 0.0.0.0:8090 for <deine E-Mail>`.

### 6. Reverse Proxy mit TLS

Der Port 8090 ist nur auf `127.0.0.1` veröffentlicht. Leite eine eigene
Subdomain darauf. Eine Subdomain ist besser als ein Pfad unter der
Overleaf-Domain, weil sich die Pfade sonst mit Overleaf überschneiden können.

Caddy:

```
mcp.tex.example.org {
    reverse_proxy 127.0.0.1:8090
}
```

Nginx (Zertifikat z. B. über certbot):

```nginx
server {
    listen 443 ssl;
    server_name mcp.tex.example.org;
    # ssl_certificate ...; ssl_certificate_key ...;
    client_max_body_size 80m;
    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_set_header Host $host;
        proxy_read_timeout 300s;   # lange Kompilierläufe
    }
}
```

### 7. Testen

Der Smoke-Test legt ein Projekt „overleaf-mcp smoke test …“ an, arbeitet
darin und lässt es stehen, damit du es dir ansehen kannst. Lösche es
danach in Overleaf.

```bash
docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs
```

Der Token wird aus der Konfiguration des Containers genommen. Um auch den
Weg über den Reverse Proxy zu prüfen, setze stattdessen
`MCP_URL=https://mcp.tex.example.org/mcp`.

Führe ihn auch nach jedem Overleaf-Upgrade aus, weil der Server interne
Schnittstellen nutzt, die Overleaf ändern kann.

## Verbinden

### Claude Code

```bash
claude mcp add --transport http overleaf https://mcp.tex.example.org/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

### claude.ai (eigener Connector)

Eigene Connectors in claude.ai können keinen festen Authorization-Header
senden. Setze dafür `ALLOW_TOKEN_IN_PATH=true` und trage als URL
`https://mcp.tex.example.org/mcp/<MCP_TOKEN>` ein. Wer diese URL kennt,
hat Zugriff auf alle Projekte des Kontos. Behandle sie wie ein Passwort.

## Wichtig zu wissen

- **Der Token ist ein Generalschlüssel** für alle Projekte des eingestellten
  Kontos. Wer ihn hat, kann lesen, ändern und löschen.
- **Verlauf:** Änderungen an bestehenden Dokumenten erscheinen im
  Versionsverlauf als „You (via Git)“, neue und gelöschte Dateien als
  Änderung des Kontos. Grund: Overleaf zeigt bei Änderungen über die interne
  Schnittstelle allen, die das Dokument offen haben, den Dialog „Document
  Updated Externally“ und unterdrückt ihn nur für die Git-Bridge. Der Server
  gibt sich deshalb als Git-Bridge aus. Mit
  `SUPPRESS_EXTERNAL_UPDATE_NOTICE=false` erscheint der Dialog wieder, und die
  Änderungen werden nicht mehr als „via Git“ markiert.
- **Gleichzeitiges Tippen:** `edit_file` liest das Dokument und schreibt es
  sofort zurück. Overleaf übernimmt nur den Unterschied, Eingaben anderer
  bleiben also erhalten. Tippt jemand genau in den Millisekunden zwischen
  Lesen und Schreiben, kann dieser eine Tastendruck verloren gehen.
  `write_file` ersetzt bewusst den ganzen Inhalt.
- **Ignorierte Dateinamen:** Overleaf nimmt über diese Schnittstelle keine
  Hilfsdateien wie `.aux`, `.log`, `.bbl` oder versteckte Dateien an. Der
  Server meldet das als Fehler.
- **Kompilieren:** Der Server kompiliert in einem eigenen Arbeitsordner des
  Compile-Dienstes. PDFs, die Nutzer im Editor erzeugen, bleiben unberührt.
  Die PDF des letzten Laufs hält der Server nur im Speicher fest; nach einem
  Neustart muss erneut kompiliert werden.
- **Hauptdokument:** `set_main_document` ändert den Eintrag in MongoDB so
  wie Overleaf selbst. Wer das Projekt offen hat, sieht es nach dem Neuladen.
- **Upgrades:** Der Server nutzt interne Schnittstellen von Overleaf. Nach
  einem Upgrade den Smoke-Test ausführen.

## Entwicklung

```bash
npm install
```

```bash
MCP_TOKEN=... OVERLEAF_USER_EMAIL=... WEB_API_USER=overleaf WEB_API_PASSWORD=... node src/server.js
```

Der Server muss dabei im Netzwerk-Namespace eines laufenden
`sharelatex`-Containers laufen, z. B.:

```bash
docker run --rm --network container:sharelatex -v "$PWD":/app -w /app --env-file .env node:22-alpine node src/server.js
```
