# overleaf-mcp

**English** · [Deutsch](README.de.md) · [Website](https://ovrlf.rky.sh)

> Unofficial: this project is not affiliated with or endorsed by Overleaf.
> "Overleaf" is a trademark of Digital Science.

**Let Claude and ChatGPT write in your own Overleaf.** overleaf-mcp is a free
add-on for **self-hosted Overleaf Community Edition**. Assistants read, edit
and compile your LaTeX projects while you watch, and admins get the pages the
Community Edition leaves out. It runs as one extra container next to an
[Overleaf Toolkit](https://github.com/overleaf/toolkit) installation; Overleaf
itself stays the official, unmodified image.

- **For everybody on the server:** each Overleaf user creates personal keys at
  `/mcp/keys`, optionally read-only, limited to some projects or with an
  expiry date, and sees what their assistants did.
- **Live editing:** changes go through the same path as typing in the editor,
  so people with the project open see them immediately. Reads always get the
  current text, including unsaved edits from open editors.
- **Works in the browser:** claude.ai and ChatGPT connect with a URL; nothing
  is installed on anybody's computer. Claude Code and other MCP clients work
  too.
- **Bibliography and Zotero:** check citations, fetch BibTeX by DOI, and
  compare a paper with your own Zotero library.
- **For admins:** lists of users and projects, user actions (password links,
  admin rights, revoking keys), a log of all MCP calls, a status page with a
  self-check, notifications and daily backups.

Tested with Overleaf CE 6.3.4, 6.4.0 and 6.4.2 (Overleaf Toolkit). The web pages are in English
and German: each visitor gets their browser's language (English for any other),
or `UI_LANGUAGE` sets one for everybody. The MCP tools are in English.

The pages follow the system's light or dark mode, with a button at the top.

![Personal keys page](docs/keys.png)

## What you can ask for

| You say | What happens |
| --- | --- |
| "Compile it and fix the errors." | Errors come back with file and line. The assistant can also look at the finished PDF pages. |
| "Is my bibliography complete?" | Finds citations without an entry, unused and duplicate entries, and fills in missing fields from the DOI. |
| "Add the papers from my Zotero collection." | Each person connects their own Zotero. The server only reads from it. |
| "What from my Zotero is still missing in this paper and would fit?" | Compares the project's bibliography with the whole library or one collection, also with thousands of works. |
| "Is my paper ready for CHI?" | Checks length, template, anonymity, open to-dos, references and alt texts against the conference's rules in one pass. |
| "Review my paper like a CSCW reviewer." | Conference profiles tell the assistant how the venue reviews and how papers there are usually written. |
| "What changed since Monday? Put chapter 2 back." | Reads the version history, compares versions and restores single files. That can be undone too. |
| "Make a PDF for the reviewers with everything changed since the submitted version." | latexdiff marks added text in blue and deleted text struck out in red, across all `\input` files. |
| "Start my thesis from the template." | Admins offer projects as templates; everybody can start from them. |
| "Send David the paper as a Word file. Here is his version back, carry over his changes as suggestions." | Exports the project as `.docx` and reads the returned file with Word's tracked changes and comments (needs [pandoc](#word-files)). |
| "Only read, don't change anything." | Keys can be read-only, limited to some projects, or expire. You see what your assistants did. |

Checks, Zotero and templates also work in the browser without any AI, see
[Tools in the browser](#tools-in-the-browser).

## Tools

40 tools in six groups. A key only reaches projects its user can access;
projects the user may only read stay read-only. Keys can be limited further,
see [Personal keys](#personal-keys).

<details>
<summary>Show all tools</summary>

**Files**

| Tool | Purpose |
| --- | --- |
| `list_projects` | The account's projects, most recently changed first, optionally filtered by name |
| `list_files` | Folders, documents and binary files of a project, plus the main document |
| `read_file` | A document as text, optionally a line range with line numbers; images up to 1 MB as images |
| `search_project` | Search all documents for text or a regular expression |
| `edit_file` | Replace pieces of text; each must occur exactly once. Optionally as tracked changes |
| `write_file` | Create or replace a text file; missing folders are created |
| `upload_file` | Upload a binary file (image, PDF figure …) as Base64 |
| `create_upload_link` | A link, valid for 15 minutes, to which the client sends one binary file with `curl --upload-file` (no Base64 through the model) |
| `move_file` | Move or rename a file or folder |
| `delete_file` | Delete a file or folder |

**Projects**

| Tool | Purpose |
| --- | --- |
| `create_project` | Create a project, optionally with content for `main.tex` or from a template |
| `list_templates` | The templates that admins offer (see [Admin pages](#admin-pages)) |
| `copy_project` | Copy a project with all files |
| `rename_project` | Rename a project (owner only) |
| `set_main_document` | Set the main document |
| `trash_project` | Move a project to the user's Overleaf trash (can be restored) |
| `restore_project` | Take a project out of the trash |

**Compiling and checking**

| Tool | Purpose |
| --- | --- |
| `compile` | Compile; returns the status, errors with file and line, warnings, over/underfull boxes and a PDF link |
| `view_pdf` | Pages of the compiled PDF as images, to check the layout (up to 5 per call) |
| `get_compile_log` | Raw LaTeX log of the last run, optionally filtered or only the end |
| `lint_latex` | Find common LaTeX mistakes without compiling: broken references, missing files, unbalanced environments, obsolete commands, typography |
| `word_count` | Count words like Overleaf's word count (texcount), including unsaved changes |
| `check_submission` | Check before submitting, optionally against a conference profile: length, abstract, template and class options, anonymity, open items (`\todo`, placeholders, `??`), references and alt texts |
| `venue_profile` | Conference profiles (CHI, CSCW, ICRS): dates, rules, review process and criteria, and how papers there are usually written, with sources |
| `get_download_link` | A link, valid for an hour, to the project as ZIP or to the PDF |

**Bibliography and Zotero**

| Tool | Purpose |
| --- | --- |
| `add_reference` | Fetch BibTeX for DOIs (arXiv too) and add it to the `.bib` file |
| `check_bibliography` | Citations without an entry, entries never cited, duplicates, missing fields and syntax problems, with file and line |
| `complete_references` | Fill in missing fields of `.bib` entries from their DOI; existing fields stay as they are |
| `list_zotero_libraries`, `search_zotero` | Look into the user's Zotero library and groups (see [Zotero](#zotero)) |
| `compare_with_zotero` | Compare a project's `.bib` files with Zotero (library or collection): what is already there, what is missing, what is not in Zotero |
| `import_from_zotero` | Add works or a whole collection from Zotero to the `.bib` file |

**Word files** (need [pandoc](#word-files))

| Tool | Purpose |
| --- | --- |
| `export_docx` | The project as a Word file for co-authors without LaTeX: a download link, plus the LaTeX that could not be carried over |
| `read_docx` | A `.docx` in the project as text, with Word's tracked changes and comments marked, to carry a co-author's edits over |
| `import_docx` | Turn a `.docx` into LaTeX: `.tex`, images and, for Zotero or Mendeley citations, a `.bib` |

**History and chat**

| Tool | Purpose |
| --- | --- |
| `list_history` | Version history: who changed which files when, named versions |
| `read_file_version` | Read a file as it was at a version |
| `diff_file` | Compare two versions of a file (unified diff) |
| `create_diff_pdf` | PDF with the changes between two versions marked (latexdiff), e.g. for reviewers; versions by number or label |
| `restore_file` | Restore a file to an earlier version (as a new change, so it can be undone) |
| `label_version` | Name a version, e.g. before larger changes |
| `read_chat` | Read the project chat, e.g. requests or notes from co-authors |
| `post_chat_message` | Write to the project chat, e.g. suggestions instead of direct changes; shows up live in open editors |
| `list_comments` | Comments of the review panel with file, line, commented text and replies |
| `add_comment` | Attach a comment to a passage without changing the text |
| `reply_to_comment`, `resolve_comment` | Answer a comment; mark it as resolved or open it again |
| `list_tracked_changes` | Open tracked changes with file, line, text, author and time |
| `accept_tracked_changes`, `reject_tracked_changes` | Accept or reject them, one by one or several at once (owners and editors) |
| `start_review` | Review mode: read the paper as a reviewer, optionally for a venue (its criteria and how its papers are written), and leave comments instead of changing the text |

</details>

## How it works

The internal services of Overleaf CE (document updater, compile service,
filestore …) listen on `127.0.0.1` inside the `sharelatex` container. The MCP
container therefore shares the network namespace of `sharelatex`
(`network_mode: service:sharelatex`) and reaches them without any change to
Overleaf.

| Task | How |
| --- | --- |
| Projects and file trees | MongoDB (read; exceptions: main document, trash, project name, as Overleaf itself does) |
| Reading and changing documents | Document updater, like the editor |
| Creating, replacing, deleting files | Internal web API (the interface the Dropbox sync uses) |
| New projects, ZIP export | Internal web API |
| Compiling | Compile service (CLSI), output through its internal nginx |
| Version history | Project history service (read, name versions) |
| Word count | Compile service (texcount) on the current content |
| Project chat | Chat service; new messages reach open editors through Redis, as in Overleaf |

The internal web API needs the password `WEB_API_PASSWORD`. Overleaf CE makes
a new one whenever the container is recreated unless it is set, together with
four other secrets. The install script does that.

## Installation

You need Overleaf Community Edition installed with the
[Overleaf Toolkit](https://github.com/overleaf/toolkit), Docker, a reverse
proxy with TLS in front of it (e.g. Caddy), and the Overleaf account the
server token should act as (usually your own admin account). The examples
assume the toolkit lives in `/srv/overleaf-toolkit`.

### 1. Get the code onto the server

```bash
git clone https://github.com/Kostic86/overleaf-mcp.git /srv/overleaf-mcp
```

Any folder works; the install script records the path.

### 2. Run the install script

```bash
sudo /srv/overleaf-mcp/deploy/install.sh /srv/overleaf-toolkit --email you@example.org --public-url https://tex.example.org --backup-dir /var/backups/overleaf
```

`--public-url` is the address of Overleaf (without `/mcp`). Add
`--token-in-path` for claude.ai and ChatGPT (see [Connecting](#connecting)).
`--backup-dir` is optional and sets up daily backups.

The script asks before every restart and:

1. Checks the toolkit and that the Overleaf account exists.
2. Compares the TeX Live packages in the running container with the image.
   Packages installed later with `tlmgr` would be lost when the container is
   recreated, so it saves them as an image (`docker commit`) and puts it into
   `config/version`, as the toolkit's `doc/ce-upgrading-texlive.md` describes.
3. Backs up `config/` to `config.backup-<timestamp>`.
4. Fixes the five Overleaf secrets in `config/variables.env` (see
   [How it works](#how-it-works)). Existing values are kept. Side effect the
   first time: everybody is logged out once.
5. Writes `config/overleaf-mcp.env` with a new token and
   `config/docker-compose.override.yml`. If you already have your own
   override, it stops and tells you what to add by hand.
6. Builds `overleaf-mcp` and recreates the containers (about a minute of
   downtime).
7. With `--backup-dir`, installs the daily backup (systemd timer).
8. Checks that the server answers and prints the reverse proxy line and the
   command to connect, with the token.

Running it again is safe, e.g. after a `git pull`; token and settings are
kept. The script builds the image from your checkout. Releases are also
published as `ghcr.io/kostic86/overleaf-mcp` (amd64 and arm64); to use that,
replace `build:` in `config/docker-compose.override.yml` with
`image: ghcr.io/kostic86/overleaf-mcp:1`. Updates that add no new mounts only need, in the toolkit folder:

```bash
bin/docker-compose up -d --build overleaf-mcp
```

### 3. Reverse proxy

The server listens on port 8090 at `OVERLEAF_LISTEN_IP` (default
`127.0.0.1`). All its paths start with `/mcp`, which Overleaf does not use, so
one line in the **existing** site for the Overleaf domain is enough.

Caddy (it matches path rules before the catch-all, so the order does not
matter):

```
tex.example.org {
    reverse_proxy /mcp* 127.0.0.1:8090
    reverse_proxy 127.0.0.1:8080        # the existing line for Overleaf
}
```

nginx:

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host $host;
    client_max_body_size 80m;
    proxy_read_timeout 300s;   # long compiles
}
```

Check from anywhere; it should answer `{"ok":true}`:

```bash
curl https://tex.example.org/mcp/health
```

### 4. Test

The smoke test creates a project "overleaf-mcp smoke test …", works in it and
leaves it in place for you to look at. Delete it in Overleaf afterwards.

```bash
docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs
```

Run it after every Overleaf upgrade too: the server uses internal interfaces
that Overleaf may change.

### Without the script

The pieces are in `deploy/`: [`variables.env.snippet`](deploy/variables.env.snippet)
for `config/variables.env` (`STAGING_PASSWORD` and `V1_HISTORY_PASSWORD` must
be equal), [`overleaf-mcp.env.example`](deploy/overleaf-mcp.env.example) as
`config/overleaf-mcp.env`, and
[`docker-compose.override.yml`](deploy/docker-compose.override.yml) into
`config/`, with the path of this repository under `build:`. Then `bin/up -d`
in the toolkit.

## Personal keys

At `https://tex.example.org/mcp/keys` everybody who is logged in to Overleaf
creates and revokes their own keys. The page shows a new key once and fills it
into the instructions for claude.ai, ChatGPT and Claude Code. The install
script adds a menu item "AI & Tools" to Overleaf that leads to the tools and
from there to the keys. To name it differently, change the text in
`OVERLEAF_HEADER_EXTRAS` in `config/variables.env` and run `bin/up -d`.
Visitors who are not logged in land on the Overleaf login when they click
it; with `GUEST_URL` they go to another page instead, e.g. one that explains
the server.

- A key acts as the user who made it, with that user's rights.
- A key can be limited when it is created:
  - **Read-only:** the assistant only sees tools that change nothing (read,
    search, compile, view the PDF, history, word count), and the server
    refuses changes with this key in any case.
  - **Selected projects only:** other projects are invisible to the key, also
    by name. Creating or copying projects is not possible with it.
  - **Expiry:** 7, 30, 90 or 365 days, or never. Expired keys stay listed but
    stop working.
- The page shows the last 50 actions of the user's assistants (see
  [Usage log](#usage-log)).
- Only a SHA-256 hash is stored, in the MongoDB collection `mcpAccessKeys`.
  Revoked keys stop working at once.
- The page checks who is logged in by asking Overleaf with the browser's
  session cookie. The server knows no Overleaf passwords or session secrets.
- Forms from other sites are refused (origin check and form token).
- Each key may make 60 tool calls and 10 compiles per minute, so that an
  assistant stuck in a loop cannot tie up the server. Change that with
  `RATE_LIMIT` and `COMPILE_LIMIT` (`0` = no limit).
- Turn the page off with `USER_KEYS=false` in `config/overleaf-mcp.env`.

### Zotero

The Community Edition has no Zotero integration. Here, people connect their
own Zotero on `/mcp/keys` with a Zotero API key (the page links to the right
form on zotero.org). Their assistants can then search the library and groups
and take works over into a project's `.bib` file, in BibTeX or biblatex as the
project needs. Citation keys pinned in Zotero or by Better BibTeX are kept.
They can also compare a project with Zotero, for example: "What from my
Zotero collection is still missing in this paper and would fit?"

- The server only reads from Zotero, and a read-only Zotero key is enough.
- The Zotero key is stored encrypted in MongoDB (`mcpZotero`) with a key
  derived from `MCP_TOKEN`. After changing `MCP_TOKEN`, people connect again.
- All MCP keys of a person can read that person's Zotero, including keys
  limited to some projects.
- The server needs access to `https://api.zotero.org`. `ZOTERO=false` turns
  the integration off.

## Tools in the browser

At `https://tex.example.org/mcp/tools` everybody who is logged in to Overleaf
can use some of the tools without an assistant, so without AI and its costs:

- **Check bibliography:** citations without an entry, duplicates, missing
  fields; fills in missing fields from the DOI with one click.
- **Check LaTeX:** broken references, missing files, obsolete commands,
  typography.
- **Zotero:** pick works or a whole collection and add them to a project.
  Works already in the project are marked; "Only what the project is missing"
  compares up to 1,000 works and lists the rest.
- **Templates:** start a project from a template.

People see and change only what they may in Overleaf. `WEB_TOOLS=false` turns
these pages off.

## Admin pages

The Community Edition has no user or project lists; those are part of Server
Pro. The server brings its own pages at `https://tex.example.org/mcp/admin`:

- **Users** (`/mcp/admin/users`): all accounts with status (active or never
  logged in), sign-up, last activity, logins, own and shared projects and MCP keys. Search,
  filters, sorting, CSV export.
- **User details**: own and shared projects, MCP keys with their limits, the
  last MCP actions, open password links. Actions:
  - *Create a password link*, valid for a week, like the links of "Register
    new users": the activation page for accounts that never logged in, the
    reset page otherwise. Overleaf does not send it; you pass it on. Handy
    without e-mail delivery.
  - *Grant or remove admin rights* (not for yourself).
  - *Revoke MCP keys*, one or all.
- **Projects** (`/mcp/admin/projects`): all projects with owner, members, link
  sharing, number of files, size (current and with history), last change and
  last opened. Filters for shared, long unchanged, archived and deleted
  projects, CSV export.
- **AI usage** (`/mcp/admin/usage`): every MCP call with account, key, action,
  project and result, filterable by account, action and errors.
- **System** (`/mcp/admin/status`): reachable Overleaf services, versions
  (Overleaf, TeX Live, MongoDB, Redis), disk space, backups and a self-check,
  topped by either "all fine" or what to look at. Says when there is a newer
  Overleaf, with release notes.
- **Templates** (`/mcp/admin/templates`): offer projects as templates, e.g. for
  theses, papers or letters. All users can have their assistant start a project
  from one, even without access to the template project, so its whole content is
  readable for everybody. Changing the project changes what new copies get.
- **Admin log** (`/mcp/admin/log`): who granted or removed admin rights,
  revoked keys or created password links, when and for whom; searchable.

Only accounts with `isAdmin` in Overleaf see these pages; everybody else gets
403. Login works through the Overleaf session as on `/mcp/keys`, forms are
protected against other sites. Actions are kept in the MongoDB collection
`mcpAdminLog` for 365 days (`ADMIN_LOG_DAYS`, `0` = off) and also written to
the container log. Turn the pages off with `ADMIN_PAGE=false`.

![AI usage page](docs/usage.png)

### Usage log

Every tool call over MCP is stored in the MongoDB collection `mcpUsage`: time,
account, key (or server token), tool, project, file names and version numbers,
success or error message, duration. File contents, edits, search patterns and
chat messages are not stored. MongoDB deletes entries after 90 days; set
`USAGE_LOG_DAYS` to change that, `USAGE_LOG_DAYS=0` turns the log off.

### Status page and self-check

The self-check makes sure, by reading only, that the internal interfaces the
server uses still answer as expected: all services, MongoDB, Redis, the
credentials for the internal web API, docstore, history and chat. It also
compiles a small test document, which yields the TeX Live version. It runs a
minute after every start, then every 6 hours, and on request.
`SELF_CHECK=false` turns the automatic runs off.

The server reads the Overleaf version from the toolkit's `config/version` (the
override mounts it) and from the newest database migration. When either
changes, i.e. after an Overleaf upgrade, the page says "Overleaf was updated
…" until a self-check has passed.

Once a day the server reads which version the Overleaf Toolkit recommends (a
public file on GitHub; nothing about your server is sent) and the page says
when that is newer than yours. `UPDATE_CHECK=false` turns this off.

![Status page](docs/status.png)

### Notifications

The server can tell you when a backup failed or is older than 36 hours, a
service is down, the self-check failed, a disk is over 90 % full, or there is
a new Overleaf. Set one or more of these in `config/overleaf-mcp.env`:

- **ntfy** (push to your phone): install the [ntfy](https://ntfy.sh) app,
  subscribe to a topic with a long, unguessable name (anybody who knows it can
  read the messages) and set `NOTIFY_NTFY=https://ntfy.sh/<topic>`.
  `NOTIFY_NTFY_TOKEN` is for protected topics or your own ntfy server.
- **E-mail:** `NOTIFY_EMAIL=you@example.org` (several with commas), plus the
  `OVERLEAF_EMAIL_FROM_ADDRESS` and `OVERLEAF_EMAIL_SMTP_…` lines; copy them
  from Overleaf's `config/variables.env`. Amazon SES keys do not work here,
  its SMTP access does.
- **Webhook** for Slack, Mattermost or Discord: `NOTIFY_WEBHOOK=https://…`

`NOTIFY_LANGUAGE=de` switches the messages to German. Then recreate the
container, in the toolkit folder:

```bash
bin/docker-compose up -d --force-recreate overleaf-mcp
```

The status page shows what is set up and sends a test message. Problems are
reported once they last about 5 minutes, again every 3 days, and once more
when they are over. The server cannot report that it is down as a whole; use
an outside service that polls `https://tex.example.org/mcp/health` for that.

## Backups

`deploy/backup.sh` backs up Overleaf while it keeps running:

| File | Contents |
| --- | --- |
| `mongo.archive.gz` | All of MongoDB: accounts, projects, documents, chat |
| `redis.rdb` | Redis: documents open right now, the history queue |
| `overleaf-data.tar.gz` | `/var/lib/overleaf/data` without compile output and caches: uploaded files and history |
| `toolkit-config.tar.gz` | The toolkit's `config/`, with the secrets |

First it writes open documents from Redis to MongoDB. Each run makes a folder
`YYYY-MM-DD_HHMMSS`; the newest backup of each of the last 7 days and of each
of the last 4 weeks is kept (`--keep-daily`, `--keep-weekly`). Set it up as a
daily systemd timer at 03:17:

```bash
deploy/install.sh /srv/overleaf-toolkit --backup-dir /var/backups/overleaf
```

This also mounts the folder read-only into the MCP container, so the status
page shows the last backup and warns when it failed or is older than 36
hours. By hand:

```bash
sudo /srv/overleaf-mcp/deploy/backup.sh --dest /var/backups/overleaf --toolkit /srv/overleaf-toolkit
```

The backup folder holds all data and secrets and is readable by root only. It
is on the same server: only a copy elsewhere, e.g. with `restic` or `rsync`,
protects against losing the server.

### Restoring

In the toolkit folder, with `B=/var/backups/overleaf/<folder>`. `data/overleaf`
and `data/redis` are the defaults from `config/overleaf.rc`
(`OVERLEAF_DATA_PATH`, `REDIS_DATA_PATH`; older installations use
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

`toolkit-config.tar.gz` is only needed on a new server: unpack it into
`config/` before the first start so the secrets are the same.

## Connecting

The easiest way is a personal key from `/mcp/keys`; the page shows
step-by-step instructions for claude.ai, ChatGPT and Claude Code. claude.ai
and ChatGPT cannot send their own header and need `ALLOW_TOKEN_IN_PATH=true`
(the key in the URL). According to OpenAI, custom MCP servers are available
in ChatGPT Business, Enterprise and Edu.

There is also the server token `MCP_TOKEN` in `config/overleaf-mcp.env`. It
acts as the account in `OVERLEAF_USER_EMAIL` and also signs download links and
forms. Changing it invalidates open forms and download links, not personal
keys.

```bash
claude mcp add --transport http overleaf https://tex.example.org/mcp --header "Authorization: Bearer <KEY>"
```

For claude.ai and ChatGPT the URL is `https://tex.example.org/mcp/<KEY>`.
Anyone who knows that URL has the key's access; treat it like a password.

## Good to know

- **Keys are as good as a password** for their account, within their limits.
- **Typing at the same time:** `edit_file` and `add_reference` send their
  change to Overleaf the way the editor sends keystrokes: as an operation on
  the version they read. Overleaf merges it with what others typed in the
  meantime, so nothing anybody types is lost, and open editors show the change
  like a collaborator's typing. This uses Overleaf's internal update queue in
  Redis (as of Overleaf 6.3). If that does not work (another Overleaf version,
  Redis not reachable), the server writes the whole document instead, where a
  keystroke typed in the very same moment can be lost, and logs it.
  `OT_EDITS=false` always writes whole documents. `write_file` replaces the
  whole content on purpose.
- **History:** edits with `edit_file` and `add_reference` appear in the
  history as edits of the account, like typing in the editor. Whole documents
  (`write_file`, `restore_file`) appear as "You (via Git)", new and deleted
  files as changes of the account. Overleaf shows everybody with the document
  open a "Document updated externally" dialog when a whole document is
  replaced over the internal interface and only skips it for the git bridge,
  so the server presents itself as the git bridge there. With
  `SUPPRESS_EXTERNAL_UPDATE_NOTICE=false` the dialog comes back and those
  changes are no longer marked "via Git".
- **Ignored file names:** Overleaf refuses auxiliary files like `.aux`,
  `.log`, `.bbl` and hidden files over this interface; the server reports it.
- **Compiling:** the server compiles in its own work folder of the compile
  service; PDFs that people make in the editor are untouched. It remembers the
  last compile of each project in MongoDB (collection `mcpLastCompiles`, kept
  30 days), so `get_compile_log`, `view_pdf` and download links still work
  after a restart. The PDF itself stays with the compile service; if that has
  cleaned it up, `view_pdf` and the download link compile again.
- **PDF with changes:** `create_diff_pdf` runs latexdiff in the MCP container
  (the image brings Perl and latexdiff 1.3.4) on the two versions and has the
  compile service turn the result into a PDF, in a work folder of its own, so
  neither the editor's PDF nor the one from `compile` changes. Changes inside
  `\input` and `\include` files are marked; the bibliography is built from
  the current `.bib` files and not marked. If the marked-up document does not
  compile, it is made a second time with changed formulas marked as a whole
  and figures unmarked (and in colours only if TeX Live has no `ulem`, as in
  the standard Overleaf image). The download link works while the compile service
  keeps the PDF; `save_as` puts a copy into the project.
- **Track changes** are part of Server Pro; the Community Edition editor hides
  them. Where they have been added (for example with the `track-changes` module
  of [overleaf-cep](https://github.com/yu-i-i/overleaf-cep)), set
  `TRACK_CHANGES=true`. Then `edit_file` and `write_file` take `track_changes: true` and record their change as a
  suggestion to accept or reject in the review panel. Without the option all
  tools that change text follow the mode the account has set for the project
  (Editing or Reviewing). If a change cannot be tracked, nothing is changed.
  Overleaf keeps at most 2000 tracked changes per document; a change that
  would go beyond that is refused with that reason. Copying a project (also
  with `copy_project`) takes over the text as if all suggestions were
  accepted, without marks or comments.
- **Comments** of the review panel need the same: with `TRACK_CHANGES=true`
  the comment tools read, add, answer and resolve them, under the account the
  server works for, and open editors show them right away. Without it they can
  be read but not written; the project chat is there instead. Who may comment
  or resolve follows Overleaf: reviewers resolve only comments they started.
- **Word files** <a id="word-files"></a>: `export_docx`, `read_docx` and
  `import_docx` convert with [pandoc](https://pandoc.org), which runs as its
  own small container (`pandoc/minimal`, amd64 and arm64, about 180 MB), so the
  image of this server stays as it is for everybody who does not need Word.
  Uncomment the `pandoc` service in `config/docker-compose.override.yml` (see
  [`deploy/docker-compose.override.yml`](deploy/docker-compose.override.yml)),
  set `PANDOC_URL=http://pandoc:3030` and run `bin/up -d`. pandoc's server
  mode reads no files and opens no connections; the server sends it what a
  conversion needs. The export keeps text, headings, lists, tables, footnotes,
  equations (as Word equations), figures (PDF figures as pictures of their
  first page), cross-references and citations (formatted from the `.bib`, by
  default in Chicago author-date, or with a `.csl` from the project); the layout
  of the document class does not come along, and an abstract given before
  `\begin{document}` (acmart) is moved into the text. A journal's Word template can
  give the styles (`reference_doc`). Equation numbers are not carried over.
  Word's tracked changes and comments come back through `read_docx`; an
  assistant can then make each change a suggestion with `edit_file`.
  Overleaf refuses `.docx` files on the interface this server writes through,
  so a Word file sent with `create_upload_link` is kept by the server for 7
  days (MongoDB collection `mcpWordFiles`) instead of in the project; one
  uploaded in the editor is in the project. `import_docx` writes a complete
  document with pandoc's preamble, which needs packages such as `xcolor`
  that the small TeX Live of the standard Overleaf image lacks (`tlmgr install`).
- **Moving files:** Overleaf has no internal interface for it, so `move_file`
  creates the file anew and then deletes the old one. The history shows a new
  file; the old file's history stays under its old name.
- **Lint:** `lint_latex` reads the sources only; it is no replacement for
  compiling. It is built in because the Community Edition image has no `chktex`.
- **DOIs:** `add_reference` asks `https://doi.org`, which forwards to the
  registry of the DOI (Crossref, or `data.crosscite.org` for DataCite DOIs
  such as arXiv's), so the server needs internet access to those hosts. arXiv
  papers can also be given as `arXiv:1706.03762` or an arxiv.org link.
- **Upgrades:** the server uses internal interfaces of Overleaf. Check the
  status page after an upgrade and run the smoke test.

## Conference profiles

`check_submission` and `venue_profile` use one JSON file per conference in
[`src/venues/`](src/venues/): format and class options, length, anonymity,
accessibility, how papers are reviewed (`review`) and how they are usually
written (`writing`, conventions rather than rules). Each profile names its
sources and the date it was `checked`; fields that no official page confirms
are listed under `unconfirmed`. Rules change every year: to add a
conference or update one without waiting for a release, put a file with the
same fields into a folder, mount it into the container and set `VENUES_DIR`
to it. A file with the same `id` replaces the shipped profile. Corrections
are welcome as pull requests.

## Configuration

All settings go into `config/overleaf-mcp.env`; see
[`deploy/overleaf-mcp.env.example`](deploy/overleaf-mcp.env.example).

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_TOKEN` | – | Server token, at least 32 characters |
| `OVERLEAF_USER_EMAIL` | – | Account the server token acts as |
| `WEB_API_USER`, `WEB_API_PASSWORD` | – | Must match Overleaf's `config/variables.env` |
| `PUBLIC_URL` | – | Public address without `/mcp`, for links |
| `ALLOW_TOKEN_IN_PATH` | `false` | Accept keys in the URL (claude.ai, ChatGPT) |
| `USER_KEYS` | `true` | Personal keys at `/mcp/keys` |
| `ADMIN_PAGE` | `true` | Admin pages at `/mcp/admin` |
| `RATE_LIMIT` | `60` | Tool calls per minute and key, `0` = no limit |
| `COMPILE_LIMIT` | `10` | Compiles per minute and key, `0` = no limit |
| `ZOTERO` | `true` | Zotero integration |
| `WEB_TOOLS` | `true` | Tools in the browser at `/mcp/tools` |
| `USAGE_LOG_DAYS` | `90` | Days to keep the usage log, `0` = off |
| `ADMIN_LOG_DAYS` | `365` | Days to keep the admin log, `0` = off |
| `UPDATE_CHECK` | `true` | Look once a day for a newer Overleaf |
| `NOTIFY_NTFY`, `NOTIFY_NTFY_TOKEN` | – | ntfy topic for [notifications](#notifications) |
| `NOTIFY_EMAIL`, `OVERLEAF_EMAIL_…` | – | Notifications by e-mail |
| `NOTIFY_WEBHOOK` | – | Notifications to Slack, Mattermost or Discord |
| `NOTIFY_LANGUAGE` | `UI_LANGUAGE`, else `en` | Language of the notifications: `de` or `en` |
| `SELF_CHECK` | `true` | Self-check after start and every 6 hours |
| `UI_LANGUAGE` | `auto` | Language of the web pages: `auto` (browser), `de` or `en` |
| `DISPLAY_TIMEZONE` | `Europe/Berlin` | Time zone on the web pages |
| `PANDOC_URL` | – | pandoc server for [Word files](#word-files), e.g. `http://pandoc:3030` |
| `PANDOC_TIMEOUT` | `120` | Seconds a Word conversion may take |
| `GUEST_URL` | – | Where the menu entry takes visitors who are not logged in (default: Overleaf login) |
| `SOURCE_URL` | this repository | Where the pages link to the source code (AGPL) |
| `VENUES_DIR` | – | Folder with more or newer [conference profiles](#conference-profiles) (JSON) |

## Development

```bash
npm install
```

```bash
npm test
```

The server has to run in the network namespace of a running `sharelatex`
container, for example:

```bash
docker run --rm --network container:sharelatex -v "$PWD":/app -w /app --env-file .env node:22-alpine node src/server.js
```

Issues and pull requests are welcome. For security problems see
[SECURITY.md](SECURITY.md).

## License

GNU Affero General Public License v3.0 or later, see [LICENSE](LICENSE). If
you change the server and let others use it, you have to offer them the
source code of your version. The pages under `/mcp` link to the source for
that (`SOURCE_URL`).
