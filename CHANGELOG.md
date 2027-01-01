# Changelog

## Unreleased

- Tracked changes of the review panel: `list_tracked_changes` shows them with
  file, line, text, author and time; `accept_tracked_changes` and
  `reject_tracked_changes` decide on them. Rejecting works as in Overleaf's
  editor, so the marks disappear with the text. Owners and editors only. A
  list that is out of date changes nothing.
- New setting `GUEST_URL`: visitors who are not logged in and click the menu
  entry "AI & Tools" go to this page (e.g. one that explains the server)
  instead of the Overleaf login. Links deeper into `/mcp/tools` still lead to
  the login.

## 1.9.0

- New tool `check_submission`: checks a paper before submitting it, in one
  pass and without compiling: word count and abstract length against the
  limit, template and class options, anonymity (class option, visible author
  names, names of project members in the text, first-person self-citations,
  revealing links and e-mails, acknowledgments, PDF metadata), open items
  (`\todo`, placeholders, `TODO`, `??`, missing figures of own image
  commands), references (citations without entry, `\ref` without `\label`,
  missing files, incomplete entries) and alt texts of figures. Lists what a
  program cannot judge, so the assistant looks at it.
- New tool `venue_profile` and conference profiles for CHI 2027, CSCW 2027 and
  ICRS 2027 in `src/venues/`: dates, format, length, anonymity, accessibility,
  how papers are reviewed and how they are usually written, each with sources,
  the date they were checked and what no official page confirms.
  `VENUES_DIR` adds or replaces profiles without a new release.
- Comments of the review panel: `list_comments` shows them with file, line,
  commented text and replies; `add_comment` attaches one to a passage without
  changing the text; `reply_to_comment` answers one; `resolve_comment` marks
  one as resolved or opens it again. Open editors show the changes right away.
  Writing needs `TRACK_CHANGES=true`, as for tracked changes. Rights follow
  Overleaf: reviewers may comment, and resolve only comments they started.
  A comment that Overleaf refuses to store is reported, and its message is
  taken back. Tested with Overleaf Community Edition 6.4.2 and the
  `track-changes` module.
- Review mode: `start_review` hands the assistant the procedure of a
  reviewer (read everything, one comment per problem on the shortest passage,
  weighted major, minor or note, no change to the text, a report at the end),
  the files of the project and, with `venue`, how that conference reviews
  and how its papers are typically written. Conventions the profile marks as
  unconfirmed are used to judge but not cited as rules. Without comment
  rights the review goes to the conversation instead.
- New tool `create_diff_pdf`: a PDF that marks what changed between two
  versions of a project, for reviewers and co-authors (latexdiff: added text
  blue and underlined, deleted text red and struck out; styles `color` and
  `changebar` too). Versions are numbers from `list_history` or label names,
  the newer one is the current content by default. Changes in `\input` and
  `\include` files are marked, deleted figures still appear. The result is
  compiled like the project in a work folder of its own, so the normal PDF
  stays as it is. If it does not compile, it is made again with safer markup
  (in colours only where TeX Live lacks `ulem`, as in the standard image).
  Comes with a download link (`/mcp/download/…/changes.pdf`), and `save_as`
  stores the PDF in the project. Counts as a compile for `COMPILE_LIMIT`.
- The image now contains Perl and latexdiff 1.3.4 (about 47 MB more).
- Word files for co-authors without LaTeX, through pandoc in a container of
  its own (`pandoc/minimal`, optional; the image of this server stays the
  same size). Set `PANDOC_URL` and uncomment the `pandoc` service in the
  override.
  - `export_docx`: the project as `.docx`, with equations as Word equations,
    PDF figures as pictures, cross-references and citations formatted from the
    `.bib` (optionally with a `.csl` style and a Word template for the
    styles). Returns a download link and the LaTeX that was skipped.
  - `read_docx`: a `.docx` in the project as Markdown with Word's tracked
    changes and comments marked, so an assistant can carry a co-author's
    edits over as suggestions.
  - `import_docx`: a `.docx` as LaTeX, with its images and, for Zotero or
    Mendeley citations, a `.bib`.
  - Overleaf refuses `.docx` files through its interface, so
    `create_upload_link` keeps a Word file in MongoDB for these tools for 7
    days instead of putting it into the project.
  - The status page shows whether pandoc answers.

## 1.8.1

- A tracked change that Overleaf refuses to store (more than 2000 tracked
  changes in a document, or more than 3 MB of them) was reported as done.
  document-updater announces the change before it stores it; the server now
  waits until it is stored and otherwise reports the refusal, with the reason.
- `write_file` with many scattered changes in a long document (from a few
  hundred changed lines on) sent one replacement of the whole range, which as
  a tracked change was a single suggestion of almost the whole document. Lines
  that occur once on both sides now keep the changes apart.

## 1.8.0

- `edit_file` and `write_file` take `track_changes`: the change is recorded as
  a suggestion that people accept or reject in Overleaf's review panel. Needs
  an Overleaf with track changes (Server Pro, or a Community Edition with the
  `track-changes` module) and `TRACK_CHANGES=true`; otherwise the call is
  refused and nothing changes.
- Without the option, all tools that change text (also `add_reference`,
  `complete_references`, `import_from_zotero` and `restore_file`) follow the
  mode the account has set for the project: Editing or Reviewing.

## 1.7.0

- New tool `compare_with_zotero`: compares the `.bib` files of a project with
  the Zotero library or one collection and lists which works are already
  there, which are missing (optionally with the start of the abstract, to
  judge what fits), which entries are not in Zotero, and which citations have
  no entry. Looks at up to 5,000 works, not only one page of search results.
- `search_zotero` takes a `project` and marks the works already in it.
- `/mcp/tools/zotero` marks works that are already in the project (with their
  citation key) and can show only what the project is missing.
- The menu entry in Overleaf is now called "AI & Tools" and leads to
  `/mcp/tools`. `deploy/install.sh` renames its earlier entry and leaves names
  you chose yourself alone.
- `edit_file` builds the change from the replacements themselves instead of
  comparing the whole document. Replacing a long passage took seconds before
  (25,000 characters: 40 s against Overleaf 6.3.4), during which the server answered nobody
  else; it now takes 0.2 s. Other changes sent as operations
  (`add_reference`, `complete_references`, Zotero import) compare by lines
  first and spend at most 0.1 s on it.
- `check_bibliography`, `complete_references`, `lint_latex`, the Zotero import
  and the same checks on `/mcp/tools` read the project's documents one after
  another again. Document-updater answers several requests for one project
  at once much more slowly: with 41 documents a check took 2.5 to 4.5 s, now
  about 0.1 s.
- A compile with a missing main file or an unknown compiler is refused before
  the documents are read.
- Tested with Overleaf Community Edition 6.4.2 (smoke test, self-check and
  update from 6.4.1).
- Compiles no longer fail with "HTTP 423" when another one of the same
  project is running, for example when an assistant calls `compile`,
  `word_count` and `view_pdf` at once. Compiles of one project through this
  server wait for each other; when the compile service is still busy, the
  server waits and asks again for up to a minute.
- pdf.js 6 for `view_pdf` (pdf.js 5 has a security advisory, GHSA-hq66-cqwq-w95j, about opening
  malicious PDFs). It needs Node.js 22.13 or newer; the Docker image already
  has it, Node.js 20 is no longer supported. Smaller updates of the MCP SDK,
  MongoDB driver and nodemailer.

## 1.6.1

- The bibliography check recognises citation commands that a project defines
  itself, such as `\newcommand{\source}[1]{\cite{#1}}`, also when they are in
  a `.sty` file or build on each other. Their entries no longer show up as
  "never cited".

## 1.6.0

- Tools in the browser at `/mcp/tools`, for everybody and without AI: check
  the bibliography and fill gaps from DOIs, check the LaTeX, add works from
  Zotero, start a project from a template. `WEB_TOOLS=false` turns it off.

## 1.5.1

- Clearer bar at the top of all pages: buttons for going to Overleaf, for
  switching between the own keys and the admin pages, and for light or dark.
  The admin sections have their own row. "Register users" moved to the user
  list.

## 1.5.0

- Dark mode for the keys page and the admin pages. They follow the system
  setting; a link at the top switches and is remembered in the browser.
- A website for the project in `site/`: one static page in English and German.

## 1.4.0

- Templates: admins offer projects as templates at `/mcp/admin/templates`;
  everybody can start a project from one (`list_templates`, and `template` in
  `create_project`).
- Notifications by ntfy, e-mail or webhook when a backup fails or is overdue, a
  service is down, the self-check fails, a disk is nearly full or there is a
  new Overleaf. Off until set up; the status page sends a test message.

## 1.3.0

- Zotero: people connect their own Zotero key on `/mcp/keys`; assistants search
  their libraries (`list_zotero_libraries`, `search_zotero`) and take works
  over into a `.bib` file (`import_from_zotero`). The key is stored encrypted.
- `check_bibliography` finds citations without an entry, unused entries,
  duplicates, missing fields and syntax problems. `complete_references` fills
  in missing fields from the DOI.
- `lint_latex` finds common LaTeX mistakes without compiling.
- Limits per key: 60 tool calls and 10 compiles per minute (`RATE_LIMIT`,
  `COMPILE_LIMIT`, `0` = no limit).
- The status page says when there is a newer Overleaf (`UPDATE_CHECK=false`
  turns the daily look-up off).
- Admin log at `/mcp/admin/log`: who changed admin rights, revoked keys or
  created password links (`ADMIN_LOG_DAYS`, default 365).
- DOI look-ups wait and try again when the registry is busy.
- The user list on the admin page also counts projects shared with an account
  (as collaborator, reviewer, read-only or by link), below the number of own
  projects. The CSV export has a new column for them. Before, an account that
  only had shared projects showed 0.

## 1.2.0

- New tool `create_upload_link`: a link, valid for 15 minutes, that takes one
  binary file by `PUT` (`curl --upload-file`). Images no longer have to pass
  through the model as Base64, which fails for anything but small files. The
  path is part of the signature, and the user's write access is checked again
  when the file arrives.
- `edit_file` and `add_reference` send their change as an operation on the
  version they read, like the editor does for keystrokes. Text that others
  type at the same moment is no longer lost. Falls back to writing the whole
  document if Overleaf does not take operations this way; `OT_EDITS=false`
  turns it off. These edits now appear in the history as the account's own
  edits instead of "via Git".
- The last compile of each project is kept in MongoDB (`mcpLastCompiles`), so
  `get_compile_log`, `view_pdf` and PDF download links work after a restart.
  If the compile service has cleaned up the PDF, they compile again.
- `add_reference` accepts arXiv identifiers (`arXiv:1706.03762`) and arxiv.org
  links.

## 1.1.0

- The web pages (`/mcp/keys` and the admin pages) are now in English and
  German. Each visitor gets their browser's language, English for any other;
  `UI_LANGUAGE=de` or `UI_LANGUAGE=en` sets one for everybody.
- Dates and numbers follow the page language.

## 1.0.0

First public release. Tested with Overleaf Community Edition 6.3.4 and 6.4.0.

- MCP server with 28 tools: read, search, edit and write files, upload and
  delete, create, copy, rename and trash projects, compile with parsed errors,
  PDF pages as images, project chat, version history with diff and restore,
  word count, moving files, BibTeX from DOIs, download links.
- Live editing through Overleaf's document updater; open editors see changes
  at once.
- Personal keys for every Overleaf user at `/mcp/keys`, optionally read-only,
  limited to selected projects or with an expiry date.
- Admin pages at `/mcp/admin`: users with details and actions, projects, a
  log of all MCP calls, and a status page with self-check.
- `deploy/install.sh` for the Overleaf Toolkit and `deploy/backup.sh` for
  daily backups with rotation.
