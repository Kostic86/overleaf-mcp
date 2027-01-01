# overleaf-mcp

[English](README.md) · **Deutsch** · [Website](https://ovrlf.rky.sh/?lang=de)

> Inoffiziell: Dieses Projekt ist nicht mit Overleaf verbunden und wird nicht
> von Overleaf unterstützt. „Overleaf“ ist eine Marke von Digital Science.

**Lass Claude und ChatGPT in deinem eigenen Overleaf schreiben.** overleaf-mcp
ist eine kostenlose Erweiterung für die **selbst gehostete Overleaf Community
Edition**. Assistenten lesen, ändern und kompilieren deine LaTeX-Projekte,
während du zusiehst. Admins bekommen die Seiten, die in der Community Edition
fehlen. Es läuft als ein zusätzlicher Container neben einer Installation mit
dem [Overleaf Toolkit](https://github.com/overleaf/toolkit); Overleaf selbst
bleibt das offizielle, unveränderte Image.

- **Für alle auf dem Server:** Jede Person mit einem Overleaf-Konto erstellt
  sich unter `/mcp/keys` eigene Schlüssel, die mit ihren Rechten arbeiten,
  auf Wunsch nur lesend, nur für bestimmte Projekte oder mit Ablaufdatum.
  Sie sieht auch, was ihre Assistenten getan haben.
- **Live bearbeiten:** Änderungen laufen über denselben Weg wie die Eingaben
  im Editor. Wer das Projekt offen hat, sieht sie sofort. Der Server liest
  immer den aktuellen Stand, auch ungespeicherte Eingaben aus offenen Editoren.
- **Im Browser:** claude.ai und ChatGPT verbinden sich über eine Adresse,
  niemand installiert etwas auf dem eigenen Rechner. Claude Code und andere
  MCP-Clients gehen auch.
- **Literatur und Zotero:** Zitate prüfen, BibTeX über die DOI holen und ein
  Paper mit dem eigenen Zotero abgleichen.
- **Für Admins:** Listen der Nutzer und Projekte, Aktionen für Nutzer
  (Links zum Passwortsetzen, Admin-Rechte, Schlüssel sperren), ein Protokoll
  aller MCP-Aufrufe, eine Statusseite mit Selbsttest, Benachrichtigungen und
  tägliche Backups.

Getestet mit Overleaf CE 6.3.4, 6.4.0 und 6.4.2 (Overleaf Toolkit). Die Webseiten gibt es
auf Deutsch und Englisch: Jede Person sieht die Sprache ihres Browsers (bei
anderen Sprachen Englisch). `UI_LANGUAGE=de` in `config/overleaf-mcp.env` legt
Deutsch für alle fest, `UI_LANGUAGE=en` Englisch. Die MCP-Werkzeuge sind auf
Englisch.

Hell oder dunkel richtet sich nach dem System und lässt sich oben umschalten.

![Seite für persönliche Schlüssel](docs/keys.de.png)

## Worum du bitten kannst

| Du sagst | Was passiert |
| --- | --- |
| „Kompiliere das und behebe die Fehler.“ | Fehler kommen mit Datei und Zeile zurück. Der Assistent kann sich auch die fertigen PDF-Seiten ansehen. |
| „Ist mein Literaturverzeichnis vollständig?“ | Findet Zitate ohne Eintrag sowie ungenutzte und doppelte Einträge und ergänzt fehlende Felder über die DOI. |
| „Übernimm die Paper aus meiner Zotero-Sammlung.“ | Jede Person verbindet ihr eigenes Zotero. Der Server liest dort nur. |
| „Was aus meinem Zotero fehlt in diesem Paper noch und würde passen?“ | Gleicht die Literatur des Projekts mit der ganzen Bibliothek oder einer Sammlung ab, auch bei Tausenden Werken. |
| „Ist mein Paper bereit für CHI?“ | Prüft Länge, Vorlage, Anonymisierung, offene To-dos, Literatur und Alt-Texte in einem Durchgang gegen die Regeln der Konferenz. |
| „Begutachte mein Paper wie ein CSCW-Gutachter.“ | Konferenz-Profile sagen dem Assistenten, wie die Konferenz begutachtet und wie Paper dort üblicherweise geschrieben sind. |
| „Was hat sich seit Montag geändert? Stell Kapitel 2 wieder her.“ | Liest den Versionsverlauf, vergleicht Fassungen und stellt einzelne Dateien wieder her. Auch das lässt sich rückgängig machen. |
| „Mach für die Gutachter eine PDF mit allen Änderungen seit der eingereichten Fassung.“ | latexdiff markiert Neues blau und Gestrichenes rot durchgestrichen, auch in allen `\input`-Dateien. |
| „Leg meine Abschlussarbeit aus der Vorlage an.“ | Admins bieten Projekte als Vorlagen an, alle können damit anfangen. |
| „Schick David das Paper als Word-Datei. Hier ist seine Fassung zurück, übernimm seine Änderungen als Vorschläge.“ | Exportiert das Projekt als `.docx` und liest die zurückgeschickte Datei mit Word-Änderungen und Kommentaren (braucht [pandoc](#word-dateien)). |
| „Nur lesen, nichts ändern.“ | Schlüssel können nur lesen, nur für bestimmte Projekte gelten oder ablaufen. Du siehst, was deine Assistenten getan haben. |

Prüfungen, Zotero und Vorlagen gehen auch im Browser ganz ohne KI, siehe
[Werkzeuge im Browser](#werkzeuge-im-browser).

## Werkzeuge

40 Werkzeuge in sechs Gruppen. Der Server arbeitet nur mit Projekten, auf die
das Konto des Schlüssels Zugriff hat. Projekte, die es nur lesen darf, kann es
auch über den Server nur lesen. Schlüssel lassen sich weiter einschränken,
siehe [Persönliche Schlüssel](#persönliche-schlüssel-für-alle-nutzer).

<details>
<summary>Alle Werkzeuge zeigen</summary>

**Dateien**

| Werkzeug | Zweck |
| --- | --- |
| `list_projects` | Projekte des Kontos, zuletzt geänderte zuerst, optional nach Name gefiltert |
| `list_files` | Ordner, Dokumente und Binärdateien eines Projekts, dazu das Hauptdokument |
| `read_file` | Dokument als Text, optional nur bestimmte Zeilen und mit Zeilennummern; Bilder bis 1 MB als Bild |
| `search_project` | Text oder regulären Ausdruck in allen Dokumenten suchen |
| `edit_file` | Textstellen ersetzen; jede Stelle muss genau einmal vorkommen. Auf Wunsch als nachverfolgte Änderung |
| `write_file` | Textdatei anlegen oder komplett ersetzen; fehlende Ordner werden angelegt |
| `upload_file` | Binärdatei (Bild, PDF-Grafik …) als Base64 hochladen |
| `create_upload_link` | 15 Minuten gültiger Link, an den der Client eine Binärdatei per `curl --upload-file` schickt (kein Base64 durch das Modell) |
| `move_file` | Datei oder Ordner verschieben bzw. umbenennen |
| `delete_file` | Datei oder Ordner löschen |

**Projekte**

| Werkzeug | Zweck |
| --- | --- |
| `create_project` | Neues Projekt anlegen, optional mit Inhalt für `main.tex` oder aus einer Vorlage |
| `list_templates` | Vorlagen, die die Admins anbieten (siehe [Verwaltung](#verwaltung-für-admins)) |
| `copy_project` | Projekt mit allen Dateien kopieren |
| `rename_project` | Projekt umbenennen (nur Besitzer) |
| `set_main_document` | Hauptdokument festlegen |
| `trash_project` | Projekt in den eigenen Overleaf-Papierkorb verschieben (wiederherstellbar) |
| `restore_project` | Projekt aus dem Papierkorb zurückholen |

**Kompilieren und prüfen**

| Werkzeug | Zweck |
| --- | --- |
| `compile` | Kompilieren; liefert Status, Fehler mit Datei und Zeile, Warnungen, Overfull/Underfull-Boxen und einen PDF-Link |
| `view_pdf` | Seiten der kompilierten PDF als Bild, um das Layout zu prüfen (höchstens 5 pro Aufruf) |
| `get_compile_log` | Rohes LaTeX-Log des letzten Laufs, optional gefiltert oder nur das Ende |
| `lint_latex` | Häufige LaTeX-Fehler ohne Kompilieren finden: Verweise ins Leere, fehlende Dateien, offene Umgebungen, veraltete Befehle, Typografie |
| `word_count` | Wörter zählen wie Overleafs Wortzählung (texcount), mit ungespeicherten Änderungen |
| `check_submission` | Prüfung vor der Einreichung, auf Wunsch gegen ein Konferenz-Profil: Länge, Abstract, Vorlage und Klassenoptionen, Anonymisierung, Offenes (`\todo`, Platzhalter, `??`), Literatur und Alt-Texte |
| `venue_profile` | Konferenz-Profile (CHI, CSCW, ICRS): Termine, Regeln, Begutachtung und Kriterien und wie Paper dort üblicherweise geschrieben sind, mit Quellen |
| `get_download_link` | Eine Stunde gültiger Link auf das Projekt als ZIP oder auf die PDF |

**Literatur und Zotero**

| Werkzeug | Zweck |
| --- | --- |
| `add_reference` | BibTeX-Einträge zu DOIs (auch arXiv) holen und in die `.bib`-Datei schreiben |
| `check_bibliography` | Zitate ohne Eintrag, nie zitierte Einträge, Doppelte, fehlende Felder und Syntaxfehler, mit Datei und Zeile |
| `complete_references` | Fehlende Felder in `.bib`-Einträgen über die DOI ergänzen; vorhandene Felder bleiben, wie sie sind |
| `list_zotero_libraries`, `search_zotero` | In der Zotero-Bibliothek und den Gruppen der Person suchen (siehe [Zotero](#zotero)) |
| `compare_with_zotero` | Die `.bib`-Dateien eines Projekts mit Zotero (Bibliothek oder Sammlung) abgleichen: was schon da ist, was fehlt, was nicht in Zotero steht |
| `import_from_zotero` | Werke oder eine ganze Sammlung aus Zotero in die `.bib`-Datei übernehmen |

**Word-Dateien** (brauchen [pandoc](#word-dateien))

| Werkzeug | Zweck |
| --- | --- |
| `export_docx` | Das Projekt als Word-Datei für Mitautoren ohne LaTeX: ein Download-Link und dazu, was sich nicht übertragen ließ |
| `read_docx` | Eine `.docx` im Projekt als Text, mit markierten Word-Änderungen und Kommentaren, um die Änderungen von Mitautoren zu übernehmen |
| `import_docx` | Eine `.docx` in LaTeX umwandeln: `.tex`, Bilder und bei Zotero- oder Mendeley-Zitaten eine `.bib` |

**Versionen und Chat**

| Werkzeug | Zweck |
| --- | --- |
| `list_history` | Versionsverlauf: wer hat wann welche Dateien geändert, benannte Versionen |
| `read_file_version` | Datei so lesen, wie sie bei einer Version war |
| `diff_file` | Zwei Versionen einer Datei vergleichen (Unified Diff) |
| `create_diff_pdf` | PDF mit markierten Änderungen zwischen zwei Versionen (latexdiff), z. B. für Gutachter; Versionen per Nummer oder Label |
| `restore_file` | Datei auf eine frühere Version zurücksetzen (als neue Änderung, also wieder rückgängig zu machen) |
| `label_version` | Version benennen, z. B. vor größeren Änderungen |
| `read_chat` | Projekt-Chat lesen, z. B. Bitten oder Notizen von Mitautoren |
| `post_chat_message` | In den Projekt-Chat schreiben, z. B. Anmerkungen statt direkter Änderungen; erscheint sofort in offenen Editoren |
| `list_comments` | Kommentare der Review-Leiste mit Datei, Zeile, kommentiertem Text und Antworten |
| `add_comment` | Einen Kommentar an eine Textstelle hängen, ohne den Text zu ändern |
| `reply_to_comment`, `resolve_comment` | Einen Kommentar beantworten; als erledigt markieren oder wieder öffnen |
| `list_tracked_changes` | Offene Vorschläge (Track Changes) mit Datei, Zeile, Text, Autor und Zeit |
| `accept_tracked_changes`, `reject_tracked_changes` | Vorschläge annehmen oder ablehnen, einzeln oder mehrere auf einmal (Besitzer und Bearbeiter) |
| `start_review` | Review-Modus: das Paper wie ein Gutachter lesen, auf Wunsch für eine Konferenz (ihre Kriterien und wie ihre Paper geschrieben sind), und Kommentare hinterlassen statt den Text zu ändern |

</details>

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
| Papierkorb | direkt in Mongo, wie Overleaf selbst (Liste `trashed` am Projekt) |
| Kompilieren | Compile-Dienst (CLSI), Ausgabe über dessen internen Nginx |
| Versionsverlauf | Project-History-Dienst (lesen, Versionen benennen) |
| Wortzählung | Compile-Dienst (texcount), mit dem aktuellen Inhalt |
| Projekt-Chat | Chat-Dienst; neue Nachrichten meldet der Server wie Overleaf selbst über Redis an offene Editoren |

Die interne Web-API verlangt das Passwort `WEB_API_PASSWORD`. Overleaf CE
erzeugt es bei jedem Neuerstellen des Containers neu, außer es ist
zusammen mit vier weiteren Geheimnissen fest eingestellt. Das
Installationsskript erledigt das.

## Installation

Voraussetzungen: Overleaf Community Edition mit dem
[Overleaf Toolkit](https://github.com/overleaf/toolkit), Docker, ein
Reverse Proxy mit TLS davor (z. B. Caddy) und ein Overleaf-Konto, mit dem
der Server arbeiten soll. Die Beispiele gehen davon aus, dass das Toolkit in
`/srv/overleaf-toolkit` liegt.

### 1. Code auf den Server holen

```bash
git clone https://github.com/Kostic86/overleaf-mcp.git /srv/overleaf-mcp
```

Der Ordner kann irgendwo liegen; das Installationsskript trägt den Pfad ein.

### 2. Installationsskript ausführen

```bash
sudo /srv/overleaf-mcp/deploy/install.sh /srv/overleaf-toolkit --email du@example.org --public-url https://tex.example.org
```

`--public-url` ist die Adresse, unter der Overleaf erreichbar ist (ohne
`/mcp`). Für claude.ai zusätzlich `--token-in-path` angeben (siehe
[Verbinden](#verbinden)).

Das Skript fragt vor jedem Neustart nach und macht Folgendes:

1. Es prüft das Toolkit und ob es das Overleaf-Konto gibt.
2. Es vergleicht die TeX-Live-Pakete im laufenden Container mit dem Image.
   Wurden nachträglich Pakete mit `tlmgr` installiert, gingen sie beim
   Neuerstellen des Containers verloren. Das Skript sichert sie dann als
   eigenes Image (`docker commit`) und trägt es in `config/version` ein,
   wie in der Toolkit-Doku `doc/ce-upgrading-texlive.md` beschrieben.
3. Es sichert `config/` nach `config.backup-<Zeitstempel>`.
4. Es schreibt die fünf Overleaf-Geheimnisse in `config/variables.env` fest
   (siehe [Wie es funktioniert](#wie-es-funktioniert)). Vorhandene Werte
   bleiben. Nebenwirkung beim ersten Mal: Alle Nutzer werden einmal
   abgemeldet.
5. Es legt `config/overleaf-mcp.env` mit einem neuen Token an und schreibt
   `config/docker-compose.override.yml`. Gibt es dort schon ein eigenes
   Override, bricht es ab und sagt, was von Hand zu ergänzen ist.
6. Es baut `overleaf-mcp` und startet die Container neu (etwa eine Minute
   Unterbrechung).
7. Mit `--backup-dir /var/backups/overleaf` richtet es tägliche Backups
   ein (siehe [Backups](#backups)).
8. Es prüft, ob der Server antwortet, und gibt die Zeile für den Reverse
   Proxy und den Befehl zum Verbinden aus, mit Token.

Das Skript lässt sich gefahrlos erneut ausführen, z. B. nach einem
`git pull`. Token und Einstellungen bleiben dabei erhalten. Es baut das Image
aus dem Checkout. Veröffentlichte Versionen gibt es auch fertig als
`ghcr.io/kostic86/overleaf-mcp` (amd64 und arm64): dafür in
`config/docker-compose.override.yml` die Zeile `build:` durch
`image: ghcr.io/kostic86/overleaf-mcp:1` ersetzen.

### 3. Reverse Proxy

Der Server lauscht auf Port 8090 an der Adresse aus `OVERLEAF_LISTEN_IP`
(Standard `127.0.0.1`). Alle seine Pfade beginnen mit `/mcp`; Overleaf
selbst nutzt diesen Pfad nicht. Deshalb genügt eine Zeile im
**bestehenden** Eintrag für die Overleaf-Domain. Eine eigene Subdomain ist
nicht nötig.

Caddy (Caddy wertet Regeln mit Pfad vor der allgemeinen Regel aus, die
Reihenfolge im Block ist also egal):

```
tex.example.org {
    reverse_proxy /mcp* 127.0.0.1:8090
    reverse_proxy 127.0.0.1:8080        # bestehende Zeile für Overleaf
}
```

```bash
sudo systemctl reload caddy
```

Nginx:

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host $host;
    client_max_body_size 80m;
    proxy_read_timeout 300s;   # lange Kompilierläufe
}
```

Prüfen, von irgendwo:

```bash
curl https://tex.example.org/mcp/health
```

Erwartet: `{"ok":true}`.

### 4. Testen

Der Smoke-Test legt ein Projekt „overleaf-mcp smoke test …“ an, arbeitet
darin und lässt es stehen, damit du es dir ansehen kannst. Lösche es
danach in Overleaf.

```bash
docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs
```

Führe ihn auch nach jedem Overleaf-Upgrade aus, weil der Server interne
Schnittstellen nutzt, die Overleaf ändern kann.

### Ohne Skript

Die Bausteine liegen in `deploy/`: [`variables.env.snippet`](deploy/variables.env.snippet)
für `config/variables.env` (`STAGING_PASSWORD` und `V1_HISTORY_PASSWORD`
müssen gleich sein), [`overleaf-mcp.env.example`](deploy/overleaf-mcp.env.example)
als `config/overleaf-mcp.env` und
[`docker-compose.override.yml`](deploy/docker-compose.override.yml) nach
`config/`, mit dem Pfad zu diesem Repository unter `build:`. Danach
`bin/up -d` im Toolkit.

## Persönliche Schlüssel für alle Nutzer

Unter `https://tex.example.org/mcp/keys` kann jede Person, die in Overleaf
angemeldet ist, eigene Schlüssel erstellen und widerrufen. Die Seite zeigt
den neuen Schlüssel einmal an und setzt ihn gleich in die Anleitungen für
claude.ai und Claude Code ein. Das Installationsskript fügt in Overleaf
den Menüpunkt „AI & Tools“ ein, der zu den Werkzeugen und von dort zu den
Schlüsseln führt. Für einen anderen Namen den Text in `OVERLEAF_HEADER_EXTRAS`
in `config/variables.env` ändern und `bin/up -d` ausführen.
Wer nicht angemeldet ist, landet beim Klick darauf auf der Overleaf-Anmeldung;
mit `GUEST_URL` stattdessen auf einer anderen Seite, etwa einer, die den
Server erklärt.

- Ein Schlüssel arbeitet mit den Rechten der Person, die ihn erstellt hat:
  eigene Projekte und mit ihr geteilte, schreibgeschützte bleiben
  schreibgeschützt.
- Beim Erstellen lässt sich ein Schlüssel weiter einschränken:
  - **Nur lesen:** Der Assistent sieht nur Werkzeuge, die nichts ändern
    (lesen, suchen, kompilieren, PDF ansehen, Verlauf, Wortzählung), und
    der Server lehnt Änderungen mit diesem Schlüssel auch sonst ab.
  - **Nur ausgewählte Projekte:** Andere Projekte sind für den Schlüssel
    unsichtbar, auch über den Namen. Neue Projekte anlegen oder kopieren
    geht damit nicht.
  - **Ablaufdatum:** 7, 30, 90 oder 365 Tage, oder unbegrenzt. Abgelaufene
    Schlüssel bleiben in der Liste, funktionieren aber nicht mehr.
- Jede Person sieht auf der Seite die letzten 50 Aktionen ihrer
  Assistenten (siehe [Protokoll](#protokoll-der-ki-nutzung)).
- Gespeichert wird nur ein SHA-256-Hash, in der MongoDB-Sammlung
  `mcpAccessKeys`. Widerrufene Schlüssel gelten sofort nicht mehr.
- Die Anmeldung prüft die Seite, indem sie Overleaf mit dem Sitzungs-Cookie
  des Browsers fragt, wer angemeldet ist. Der Server kennt keine
  Overleaf-Passwörter oder Sitzungsgeheimnisse.
- Formulare von fremden Seiten werden abgelehnt (Origin-Prüfung und
  Formular-Token).
- Pro Schlüssel und Minute sind 60 Werkzeug-Aufrufe und 10 Kompilierläufe
  erlaubt, damit ein Assistent, der in einer Schleife hängt, den Server nicht
  lahmlegt. Ändern mit `RATE_LIMIT` und `COMPILE_LIMIT` (`0` = ohne Grenze).
- Abschalten mit `USER_KEYS=false` in `config/overleaf-mcp.env`.

### Zotero

Die Community Edition hat keine Zotero-Anbindung. Hier verbindet jede Person
auf `/mcp/keys` ihr eigenes Zotero mit einem Zotero-API-Schlüssel (die Seite
verlinkt auf das passende Formular bei zotero.org). Assistenten können dann in
der Bibliothek und den Gruppen suchen und Werke in die `.bib`-Datei eines
Projekts übernehmen, je nach Projekt als BibTeX oder biblatex. In Zotero oder
mit Better BibTeX festgelegte Zitierschlüssel bleiben erhalten. Außerdem
können sie ein Projekt mit Zotero abgleichen, etwa: „Was aus meiner
Zotero-Sammlung fehlt in diesem Paper noch und würde passen?“

- Der Server liest nur aus Zotero; ein Zotero-Schlüssel mit Leserecht genügt.
- Der Zotero-Schlüssel liegt verschlüsselt in MongoDB (`mcpZotero`), mit einem
  aus `MCP_TOKEN` abgeleiteten Schlüssel. Wird `MCP_TOKEN` geändert, muss jede
  Person Zotero neu verbinden.
- Alle MCP-Schlüssel einer Person können deren Zotero lesen, auch solche für
  ausgewählte Projekte.
- Der Server braucht Zugang zu `https://api.zotero.org`. `ZOTERO=false`
  schaltet die Anbindung ab.

## Werkzeuge im Browser

Unter `https://tex.example.org/mcp/tools` kann jede Person, die in Overleaf
angemeldet ist, einige Werkzeuge ohne Assistenten benutzen, also ohne KI und
deren Kosten:

- **Literatur prüfen:** Zitate ohne Eintrag, Doppelte, fehlende Felder;
  ergänzt fehlende Felder mit einem Klick über die DOI.
- **LaTeX prüfen:** Verweise ins Leere, fehlende Dateien, veraltete Befehle,
  Typografie.
- **Zotero:** Werke oder eine ganze Sammlung auswählen und in ein Projekt
  übernehmen. Was schon im Projekt steht, ist markiert; „Nur was im Projekt
  fehlt“ gleicht bis zu 1.000 Werke ab und zeigt den Rest.
- **Vorlagen:** ein Projekt aus einer Vorlage anlegen.

Alle sehen und ändern nur, was sie auch in Overleaf dürfen.
`WEB_TOOLS=false` schaltet die Seiten ab.

## Verwaltung für Admins

![KI-Nutzung](docs/usage.de.png)

Overleaf Community Edition hat keine Nutzer- und Projektlisten; das gibt es
nur in Server Pro. Der MCP-Server bringt deshalb unter
`https://tex.example.org/mcp/admin` eigene Seiten mit:

- **Nutzer** (`/mcp/admin/users`): alle Konten mit Status („Aktiv“ oder
  „Noch nie angemeldet“), Registrierung, letzter Aktivität, Logins, eigenen
  und geteilten Projekten und MCP-Schlüsseln. Suche, Filter, Sortieren, CSV-Export.
- **Nutzer-Details** (Klick auf einen Namen): eigene und geteilte Projekte,
  MCP-Schlüssel, offene Links zum Passwortsetzen. Aktionen:
  - *Link zum Passwortsetzen erzeugen*, eine Woche gültig, wie die Links von
    „Register new users“. Für Konten, die sich nie angemeldet haben, öffnet er
    die Aktivierungsseite, sonst die Seite zum Zurücksetzen. Overleaf
    verschickt ihn nicht; du gibst ihn selbst weiter. Praktisch, wenn kein
    E-Mail-Versand eingerichtet ist.
  - *Zum Admin machen* bzw. *Admin-Rechte entziehen* (nicht für dich selbst).
  - *MCP-Schlüssel widerrufen*, einzeln oder alle.
- **Projekte** (`/mcp/admin/projects`): alle Projekte mit Besitzer,
  Mitgliedern, Link-Freigabe, Zahl der Dateien, Größe (aktuell und mit
  Versionsverlauf), letzter Änderung und letztem Öffnen. Filter für geteilte,
  lange unveränderte, archivierte und gelöschte Projekte, CSV-Export.
- **KI-Nutzung** (`/mcp/admin/usage`): alle Aufrufe über MCP mit Konto,
  Schlüssel, Aktion, Projekt und Ergebnis, filterbar nach Konto, Aktion und
  Fehlern. Die Nutzer-Detailseite zeigt die letzten Aktionen des Kontos und
  die Einschränkungen seiner Schlüssel.
- **System** (`/mcp/admin/status`): erreichbare Overleaf-Dienste, Versionen
  (Overleaf, TeX Live, MongoDB, Redis), Speicherplatz, Backups und ein
  Selbsttest. Oben steht entweder „Alles in Ordnung“ oder, was zu prüfen ist,
  und ob es eine neuere Overleaf-Version gibt, mit Release-Notes.
- **Vorlagen** (`/mcp/admin/templates`): Projekte als Vorlagen anbieten, etwa
  für Abschlussarbeiten, Paper oder Briefe. Alle Nutzer können ihren
  Assistenten daraus ein Projekt anlegen lassen, auch ohne Zugriff auf das
  Vorlagenprojekt; dessen Inhalt ist damit für alle lesbar. Änderungen am
  Projekt gelten für neue Kopien.
- **Admin-Protokoll** (`/mcp/admin/log`): wer wann wem Admin-Rechte gegeben
  oder entzogen, Schlüssel widerrufen oder Links zum Passwortsetzen erzeugt
  hat, durchsuchbar.

Nur Konten mit `isAdmin` in Overleaf sehen die Seiten; alle anderen bekommen
403. Die Anmeldung läuft wie bei `/mcp/keys` über die Overleaf-Sitzung im
Browser. Formulare sind gegen fremde Seiten geschützt. Aktionen stehen 365
Tage in der MongoDB-Sammlung `mcpAdminLog` (`ADMIN_LOG_DAYS`, `0` = aus) und
außerdem im Log des Containers. Admins finden
auf `/mcp/keys` oben einen Link „Alle Nutzer“. Abschalten mit
`ADMIN_PAGE=false` in `config/overleaf-mcp.env`.

### Protokoll der KI-Nutzung

Jeder Werkzeug-Aufruf über MCP landet in der MongoDB-Sammlung `mcpUsage`:
Zeit, Konto, Schlüssel (oder Server-Token), Werkzeug, Projekt, Dateinamen
und Versionsnummern, Erfolg oder Fehlermeldung, Dauer. Inhalte von Dateien,
Änderungen, Suchmuster und Chat-Nachrichten werden nicht gespeichert.
Einträge löscht MongoDB nach 90 Tagen von selbst; die Dauer stellt
`USAGE_LOG_DAYS` ein, `USAGE_LOG_DAYS=0` schaltet das Protokoll ab.

Wofür: Wer einen Schlüssel verloren hat oder sich über eine Änderung
wundert, sieht auf `/mcp/keys`, was mit den eigenen Schlüsseln passiert ist.
Admins sehen alles unter `/mcp/admin/usage`.

### Statusseite und Selbsttest

![Statusseite](docs/status.de.png)

Der Selbsttest prüft nur lesend, ob die internen Schnittstellen, die der
MCP-Server benutzt, noch so antworten wie erwartet: alle Dienste, MongoDB,
Redis, die Zugangsdaten für die interne Web-API, Docstore, Verlauf, Chat,
und er kompiliert ein kleines Testdokument (daher die TeX-Live-Version). Er
läuft eine Minute nach jedem Start, dann alle 6 Stunden, und auf Knopfdruck.
`SELF_CHECK=false` schaltet die automatischen Läufe ab.

Einmal am Tag liest der Server, welche Version das Overleaf Toolkit empfiehlt
(eine öffentliche Datei auf GitHub; über deinen Server wird nichts gesendet),
und die Seite sagt, wenn sie neuer ist als deine. Abschalten mit
`UPDATE_CHECK=false`.

Die Overleaf-Version liest der Server aus `config/version` des Toolkits (das
Override bindet die Datei ein) und aus der neuesten Datenbank-Migration.
Ändert sich eins davon, also nach einem Overleaf-Update, steht auf der Seite
„Overleaf wurde aktualisiert …“, bis ein Selbsttest bestanden ist. Da die
Container beim Update neu starten, passiert das meist von allein. Gründlicher
ist danach der vollständige Test, der ein Testprojekt anlegt und bearbeitet:

```bash
docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs
```

### Benachrichtigungen

Der Server kann sich melden, wenn ein Backup fehlgeschlagen oder älter als 36
Stunden ist, ein Dienst ausfällt, der Selbsttest scheitert, ein Datenträger zu
über 90 % voll ist oder es ein neues Overleaf gibt. Dafür eine oder mehrere
dieser Zeilen in `config/overleaf-mcp.env` eintragen:

- **ntfy** (Push aufs Handy): die App [ntfy](https://ntfy.sh) installieren, dort
  ein Thema mit langem, nicht erratbarem Namen abonnieren (wer ihn kennt, kann
  mitlesen) und `NOTIFY_NTFY=https://ntfy.sh/<thema>` setzen.
  `NOTIFY_NTFY_TOKEN` ist für geschützte Themen oder einen eigenen ntfy-Server.
- **E-Mail:** `NOTIFY_EMAIL=du@example.org` (mehrere mit Komma), dazu die Zeilen
  `OVERLEAF_EMAIL_FROM_ADDRESS` und `OVERLEAF_EMAIL_SMTP_…`, die du aus
  `config/variables.env` von Overleaf kopieren kannst. Schlüssel für Amazon SES
  gehen hier nicht, dessen SMTP-Zugang schon.
- **Webhook** für Slack, Mattermost oder Discord: `NOTIFY_WEBHOOK=https://…`

Mit `NOTIFY_LANGUAGE=de` kommen die Nachrichten auf Deutsch. Danach im
Toolkit-Ordner den Container neu anlegen:

```bash
bin/docker-compose up -d --force-recreate overleaf-mcp
```

Die Statusseite zeigt, was eingerichtet ist, und verschickt eine
Testnachricht. Gemeldet werden Probleme, die etwa 5 Minuten bestehen, dann alle
3 Tage wieder und einmal, wenn sie behoben sind. Dass der ganze Server
ausgefallen ist, kann er nicht melden; dafür hilft ein Dienst von außen, der
`https://tex.example.org/mcp/health` abfragt.

## Backups

`deploy/backup.sh` sichert Overleaf im laufenden Betrieb:

| Datei | Inhalt |
| --- | --- |
| `mongo.archive.gz` | die ganze MongoDB: Konten, Projekte, Dokumente, Chat |
| `redis.rdb` | Redis: gerade offene Dokumente, Warteschlange des Verlaufs |
| `overleaf-data.tar.gz` | `/var/lib/overleaf/data` ohne Kompilate und Caches: hochgeladene Dateien und Versionsverlauf |
| `toolkit-config.tar.gz` | `config/` des Toolkits, mit den Secrets |

Vorher schreibt es offene Dokumente aus Redis in die Datenbank. Jeder Lauf
legt einen Ordner `JJJJ-MM-TT_HHMMSS` an. Behalten werden das neueste Backup
jedes der letzten 7 Tage und jeder der letzten 4 Wochen (`--keep-daily`,
`--keep-weekly`). Einrichten, täglich um 03:17 per systemd-Timer:

```bash
deploy/install.sh /pfad/zum/toolkit --backup-dir /var/backups/overleaf
```

Das bindet den Ordner außerdem schreibgeschützt in den MCP-Container ein,
damit die Statusseite das letzte Backup zeigt und warnt, wenn es
fehlgeschlagen oder älter als 36 Stunden ist. Von Hand:

```bash
sudo /srv/overleaf-mcp/deploy/backup.sh --dest /var/backups/overleaf --toolkit /pfad/zum/toolkit
```

```bash
journalctl -u overleaf-backup
```

Der Backup-Ordner enthält alle Daten und Secrets und ist nur für root lesbar.
Er liegt auf demselben Server: Gegen den Verlust des Servers hilft nur eine
Kopie woanders, z. B. mit `restic` oder `rsync` auf einen anderen Rechner.

### Wiederherstellen

Im Toolkit-Ordner, mit `B=/var/backups/overleaf/<ordner>`. Die Pfade
`data/overleaf` und `data/redis` sind die Vorgaben aus `config/overleaf.rc`
(`OVERLEAF_DATA_PATH`, `REDIS_DATA_PATH`; ältere Installationen:
`data/sharelatex`).

```bash
cd $B && sha256sum -c SHA256SUMS && cd -
```

```bash
bin/stop
```

```bash
tar -xzf $B/overleaf-data.tar.gz -C data/overleaf
```

```bash
cp $B/redis.rdb data/redis/dump.rdb
```

```bash
bin/docker-compose up -d mongo
```

```bash
docker exec -i mongo mongorestore --drop --archive --gzip < $B/mongo.archive.gz
```

```bash
bin/up -d
```

`toolkit-config.tar.gz` braucht es nur auf einem neuen Server: vor dem
ersten Start nach `config/` entpacken, damit die Secrets dieselben sind.

## Verbinden

Am einfachsten über einen persönlichen Schlüssel von `/mcp/keys`; die Seite
zeigt die fertigen Anleitungen für claude.ai, ChatGPT und Claude Code.
claude.ai und ChatGPT können keinen eigenen Header senden und brauchen
deshalb `ALLOW_TOKEN_IN_PATH=true` (Schlüssel in der URL). Eigene
MCP-Server gibt es laut OpenAI in ChatGPT Business, Enterprise und Edu. Daneben gibt es den Server-Token aus
`config/overleaf-mcp.env` (`MCP_TOKEN`). Er arbeitet als das Konto aus
`OVERLEAF_USER_EMAIL` und signiert außerdem Download-Links und die
Formulare auf `/mcp/keys`. Wird er geändert, verlieren offene Formulare
und Download-Links ihre Gültigkeit, persönliche Schlüssel nicht.

### Claude Code

```bash
claude mcp add --transport http overleaf https://tex.example.org/mcp --header "Authorization: Bearer <MCP_TOKEN>"
```

### claude.ai (eigener Connector)

Eigene Connectors in claude.ai können keinen festen Authorization-Header
senden. Installiere dafür mit `--token-in-path` (oder setze
`ALLOW_TOKEN_IN_PATH=true` und führe das Skript erneut aus) und trage als
URL `https://tex.example.org/mcp/<MCP_TOKEN>` ein. Wer diese URL kennt,
hat Zugriff auf alle Projekte des Kontos. Behandle sie wie ein Passwort.

## Wichtig zu wissen

- **Schlüssel und Token sind so viel wert wie ein Passwort** für das
  jeweilige Konto. Wer sie hat, kann lesen, ändern und löschen.
- **Gleichzeitiges Tippen:** `edit_file` und `add_reference` schicken ihre
  Änderung so an Overleaf, wie der Editor Tastendrücke schickt: als Operation
  auf die Version, die sie gelesen haben. Overleaf führt sie mit dem zusammen,
  was andere inzwischen getippt haben. Dabei geht nichts verloren, und offene
  Editoren zeigen die Änderung wie das Tippen eines Mitautors. Dafür nutzt der
  Server die interne Warteschlange von Overleaf in Redis (Stand Overleaf 6.3).
  Klappt das nicht (andere Overleaf-Version, Redis nicht erreichbar), schreibt
  der Server stattdessen das ganze Dokument und vermerkt das im Log; dann kann
  ein Tastendruck genau im selben Moment verloren gehen. Mit `OT_EDITS=false`
  schreibt er immer ganze Dokumente. `write_file` ersetzt bewusst den ganzen
  Inhalt.
- **Verlauf:** Änderungen mit `edit_file` und `add_reference` erscheinen im
  Versionsverlauf als Änderung des Kontos, wie Tippen im Editor. Ganze
  Dokumente (`write_file`, `restore_file`) erscheinen als „You (via Git)“, neue
  und gelöschte Dateien als Änderung des Kontos. Grund: Overleaf zeigt allen,
  die das Dokument offen haben, den Dialog „Document Updated Externally“, wenn
  ein ganzes Dokument über die interne Schnittstelle ersetzt wird, und
  unterdrückt ihn nur für die Git-Bridge. Der Server gibt sich dort deshalb als
  Git-Bridge aus. Mit `SUPPRESS_EXTERNAL_UPDATE_NOTICE=false` erscheint der
  Dialog wieder, und diese Änderungen werden nicht mehr als „via Git“
  markiert.
- **Ignorierte Dateinamen:** Overleaf nimmt über diese Schnittstelle keine
  Hilfsdateien wie `.aux`, `.log`, `.bbl` oder versteckte Dateien an. Der
  Server meldet das als Fehler.
- **Kompilieren:** Der Server kompiliert in einem eigenen Arbeitsordner des
  Compile-Dienstes. PDFs, die Nutzer im Editor erzeugen, bleiben unberührt.
  Den letzten Lauf jedes Projekts merkt sich der Server in MongoDB (Sammlung
  `mcpLastCompiles`, 30 Tage), sodass `get_compile_log`, `view_pdf` und
  Download-Links auch nach einem Neustart funktionieren. Die PDF selbst liegt
  beim Compile-Dienst; hat der sie schon aufgeräumt, kompilieren `view_pdf`
  und der Download-Link neu.
- **PDF mit Änderungen:** `create_diff_pdf` lässt latexdiff im MCP-Container
  laufen (das Image bringt Perl und latexdiff 1.3.4 mit) und den Compile-Dienst
  daraus eine PDF machen, in einem eigenen Arbeitsordner. Die PDF im Editor und
  die von `compile` bleiben also, wie sie sind. Änderungen in Dateien, die mit
  `\input` und `\include` eingebunden sind, werden markiert; das
  Literaturverzeichnis entsteht aus den aktuellen `.bib`-Dateien und ist nicht
  markiert. Lässt sich das markierte Dokument nicht kompilieren, entsteht es
  ein zweites Mal mit geänderten Formeln als Ganzes markiert und Abbildungen
  ohne Markierung (und nur farbig, wenn TeX Live kein `ulem` hat wie das
  Standard-Image von Overleaf). Der Download-Link geht, solange der Compile-Dienst die PDF
  hat; mit `save_as` landet eine Kopie im Projekt.
- **Hauptdokument:** `set_main_document` ändert den Eintrag in MongoDB so
  wie Overleaf selbst. Wer das Projekt offen hat, sieht es nach dem Neuladen.
- **Änderungsverfolgung („Track changes“)** gehört zu Server Pro; in der
  Community Edition blendet der Editor sie aus. Wo sie nachgerüstet ist (zum
  Beispiel mit dem Modul `track-changes` aus
  [overleaf-cep](https://github.com/yu-i-i/overleaf-cep)), setzt du
  `TRACK_CHANGES=true`. Dann nehmen `edit_file` und `write_file` die Option `track_changes: true` und tragen ihre Änderung
  als Vorschlag ein, den man im Review-Panel annimmt oder ablehnt. Ohne die
  Option folgen alle Werkzeuge, die Text ändern, dem Modus, den das Konto im
  Projekt eingestellt hat (Bearbeiten oder Überprüfen). Lässt sich eine
  Änderung nicht nachverfolgen, wird nichts geändert. Overleaf hält höchstens
  2000 Vorschläge je Dokument; eine Änderung darüber hinaus wird mit diesem
  Grund abgelehnt. Eine Kopie des Projekts (auch mit `copy_project`) enthält
  den Text, als wären alle Vorschläge angenommen, ohne Markierungen und
  Kommentare.
- **Kommentare** der Review-Leiste brauchen dasselbe: Mit `TRACK_CHANGES=true`
  lesen, setzen, beantworten und erledigen die Kommentar-Werkzeuge sie, unter
  dem Konto, für das der Server arbeitet, und offene Editoren zeigen sie
  sofort. Ohne die Einstellung lassen sie sich lesen, aber nicht schreiben;
  dann bleibt der Projekt-Chat. Wer kommentieren oder erledigen darf, folgt
  Overleaf: Reviewer erledigen nur Kommentare, die sie selbst begonnen haben.
- **Word-Dateien** <a id="word-dateien"></a>: `export_docx`, `read_docx` und
  `import_docx` wandeln mit [pandoc](https://pandoc.org) um. pandoc läuft als
  eigener kleiner Container (`pandoc/minimal`, amd64 und arm64, etwa 180 MB),
  damit das Image dieses Servers für alle, die Word nicht brauchen, so bleibt,
  wie es ist. Dazu den Dienst `pandoc` in `config/docker-compose.override.yml`
  einkommentieren (siehe
  [`deploy/docker-compose.override.yml`](deploy/docker-compose.override.yml)),
  `PANDOC_URL=http://pandoc:3030` setzen und `bin/up -d` ausführen. Im
  Servermodus liest pandoc keine Dateien und baut keine Verbindungen auf; der
  Server schickt ihm alles, was eine Umwandlung braucht. Der Export behält Text,
  Überschriften, Listen, Tabellen, Fußnoten, Formeln (als Word-Formeln),
  Abbildungen (PDF-Abbildungen als Bild ihrer ersten Seite), Querverweise und
  Zitate (aus der `.bib` gesetzt, standardmäßig Chicago Autor-Jahr, oder mit
  einer `.csl` aus dem Projekt). Das Layout der Dokumentklasse kommt nicht mit;
  eine Zusammenfassung vor `\begin{document}` (acmart) wird in den Text
  übernommen. Die Formatvorlagen einer Word-Vorlage, etwa eines Journals, gibt
  `reference_doc` vor. Formelnummern gehen verloren. Word-Änderungen und
  Kommentare kommen über `read_docx` zurück; ein Assistent kann dann jede
  Änderung mit `edit_file` als Vorschlag eintragen.
  Overleaf nimmt `.docx`-Dateien über die Schnittstelle, über die dieser
  Server schreibt, nicht an. Eine Word-Datei, die über `create_upload_link`
  kommt, hebt der Server deshalb 7 Tage selbst auf (MongoDB-Sammlung
  `mcpWordFiles`) statt im Projekt; eine im Editor hochgeladene liegt im
  Projekt. `import_docx` schreibt ein vollständiges Dokument mit pandocs
  Präambel; die braucht Pakete wie `xcolor`, die dem kleinen TeX Live des
  Standard-Images von Overleaf fehlen (`tlmgr install`).
- **Verschieben:** Overleaf hat dafür keine interne Schnittstelle.
  `move_file` legt die Datei deshalb neu an und löscht danach die alte. Im
  Verlauf steht das als neue Datei; offene Editoren schließen den Tab der
  alten. Der Verlauf der alten Datei bleibt unter dem alten Namen erhalten.
- **Lint:** `lint_latex` liest nur die Quelltexte und ersetzt das Kompilieren
  nicht. Er ist eingebaut, weil dem Image der Community Edition `chktex` fehlt.
- **DOIs:** `add_reference` fragt `https://doi.org`, das an die
  Registrierungsstelle weiterleitet (Crossref, oder `data.crosscite.org` für
  DataCite-DOIs wie die von arXiv). Der Server braucht dafür Internetzugang zu
  diesen Hosts. arXiv-Artikel gehen auch als `arXiv:1706.03762` oder als
  arxiv.org-Link.
- **Upgrades:** Der Server nutzt interne Schnittstellen von Overleaf. Nach
  einem Upgrade den Smoke-Test ausführen.

## Entwicklung

```bash
npm install
```

```bash
npm test
```

```bash
MCP_TOKEN=... OVERLEAF_USER_EMAIL=... WEB_API_USER=overleaf WEB_API_PASSWORD=... node src/server.js
```

Der Server muss dabei im Netzwerk-Namespace eines laufenden
`sharelatex`-Containers laufen, z. B.:

```bash
docker run --rm --network container:sharelatex -v "$PWD":/app -w /app --env-file .env node:22-alpine node src/server.js
```

## Konferenz-Profile

`check_submission` und `venue_profile` nutzen eine JSON-Datei je Konferenz in
[`src/venues/`](src/venues/): Format und Klassenoptionen, Länge,
Anonymisierung, Barrierefreiheit, wie begutachtet wird (`review`) und wie
Paper dort üblicherweise geschrieben sind (`writing`, Gepflogenheiten statt
Regeln). Jedes Profil nennt seine Quellen und das Datum der Prüfung
(`checked`); was keine offizielle Seite bestätigt, steht unter `unconfirmed`.
Die Regeln ändern sich jedes Jahr: Um eine Konferenz zu ergänzen oder zu
aktualisieren, ohne auf ein Release zu warten, legt man Dateien mit denselben
Feldern in einen Ordner, bindet ihn in den Container ein und setzt
`VENUES_DIR` darauf. Eine Datei mit derselben `id` ersetzt das mitgelieferte
Profil.

## Lizenz

GNU Affero General Public License v3.0 oder neuer, siehe [LICENSE](LICENSE).
Wer den Server verändert und anderen zur Verfügung stellt, muss ihnen den
Quellcode der veränderten Fassung anbieten. Die Seiten unter `/mcp` verlinken
dafür auf den Quellcode (`SOURCE_URL`).
