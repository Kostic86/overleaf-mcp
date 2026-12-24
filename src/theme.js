// Light and dark colours of the web pages. Pages follow the system setting;
// the button in the header overrides it for this browser.

import { t } from './i18n.js'

const LIGHT = `color-scheme: light;
    --text: #1b222c; --muted: #5d6879; --line: #d9dde3; --bg: #f4f5f6; --surface: #fff; --hover: #fafbfc; --code: #eef0f2;
    --header: #1b222c; --link: #0b5cad; --button: #138a07; --button-hover: #0b6a03;
    --green: #107606; --green-line: #b7e1b1; --green-bg: #f3fbf2; --ok-bg: #e7f6e5;
    --red: #b42318; --red-line: #f1b0aa; --red-bg: #fdecea; --red-soft: #fff8f7;
    --amber: #8a5a00; --amber-line: #f0d9a8; --amber-bg: #fff8e6; --blue-line: #b5d0f3; --blue-bg: #eaf2fd;`

const DARK = `color-scheme: dark;
    --text: #e4e8ee; --muted: #a3adbb; --line: #38424f; --bg: #12171d; --surface: #1b222b; --hover: #222a34; --code: #28313c;
    --header: #0b0f14; --link: #7ab8f5; --button: #137f08; --button-hover: #0f6b06;
    --green: #6ccb62; --green-line: #2f6b2a; --green-bg: #17281a; --ok-bg: #17301a;
    --red: #ff9d94; --red-line: #7d342d; --red-bg: #3a1c1a; --red-soft: #2c1d1f;
    --amber: #f0c264; --amber-line: #6e5520; --amber-bg: #322812; --blue-line: #2f5480; --blue-bg: #16283d;`

export const THEME_STYLE = `
  :root { ${LIGHT} }
  @media (prefers-color-scheme: dark) { :root:not([data-theme=light]) { ${DARK} } }
  :root[data-theme=dark] { ${DARK} }
  button.theme { background: none; border: 0; padding: 0; color: #fff; text-decoration: underline; font: inherit; cursor: pointer; }
`

/** For the head, before anything is painted: use the colours chosen earlier. */
export function themeHead(nonce) {
  return `<script nonce="${nonce}">
  try {
    var theme = localStorage.getItem('overleaf-mcp-theme')
    if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme
  } catch (e) {}
</script>`
}

/** The switch, shown once its script runs. */
export function themeButton() {
  return `<button type="button" class="theme" hidden data-dark="${t('Dunkles Design')}" data-light="${t('Helles Design')}"></button>`
}

export const THEME_SCRIPT = `
  (function () {
    var root = document.documentElement
    var button = document.querySelector('button.theme')
    var system = window.matchMedia('(prefers-color-scheme: dark)')
    function isDark() { return root.dataset.theme ? root.dataset.theme === 'dark' : system.matches }
    function label() { button.textContent = isDark() ? button.dataset.light : button.dataset.dark }
    button.addEventListener('click', function () {
      var dark = !isDark()
      // Back to what the system uses: follow it again from now on
      if (dark === system.matches) delete root.dataset.theme
      else root.dataset.theme = dark ? 'dark' : 'light'
      try {
        if (root.dataset.theme) localStorage.setItem('overleaf-mcp-theme', root.dataset.theme)
        else localStorage.removeItem('overleaf-mcp-theme')
      } catch (e) {}
      label()
    })
    system.addEventListener('change', label)
    label()
    button.hidden = false
  })();
`
