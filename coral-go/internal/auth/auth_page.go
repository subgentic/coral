package auth

import (
	"bytes"
	"html"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// PageState says which screen the /auth page shows (#3948). The server decides it, so the page never asks an
// unauthenticated status question.
//
//   - PasswordSet: the sign-in form (password, "Keep me signed in on this browser"), "Forgot password?" and a way
//     to use an API key instead.
//   - not set, Local: "Create a password" (password, confirm, keep signed in); the page is on this computer, so
//     it needs nothing else.
//   - not set, not Local: the same, plus a setup code (printed on Coral's console where it was started, never in coral.log, and by coral setup-code on
//     the computer that runs Coral), so whoever reaches the port first cannot claim the install.
//
// Strict marks strict local auth: the app, the tray and `coral open` still sign in by themselves, and the page says so.
//
// HubSignin (#3966) says what the page offers beside the password, and only the server knows it:
//
//   - "ready": linked, connector up, the Hub advertised it, the local switch is on: a "Sign in with Coral Hub" button
//     (a plain form POST to /auth/hub/start).
//   - "unpaired": not linked: "Link this computer to Coral Hub and sign in", a step with the full-control sentence and
//     an unticked checkbox that only this page can tick, then the Hub's own page for the approval.
//   - "disabled_in_hub": the Hub says this machine's switch is off there: a note and a link to the Hub's own page, and
//     no sign-in action.
//   - "": no Hub UI at all (no dead button).
//
// Locked (#10094) says the person was sent here by a locked page (?locked=1): with no password yet, the page then says how to get in (a sign-in link from coral open, or the setup code). A flag only: the address
// is never echoed.
//
// HubURL is the Hub's own page (https, from the configured Hub host; the server checks it), shown only in the
// disabled note. The page never reads a Hub setting from its own address: ?hub=unavailable, failed or disabled only
// say what went wrong.
type PageState struct {
	PasswordSet bool
	Local       bool
	Strict      bool
	Locked      bool
	SignedOut   bool // this browser's session was ended by another browser's "Sign out other browsers" (#10431)
	// PeerUnavailable says Coral cannot tell which account on this computer opens a sign-in link (the peer check is lost, #12529): one line says so and what the link's limits are (#12546).
	PeerUnavailable bool
	// LocalOpen offers "Open Coral on this computer": this computer, Coral's account, and no password set yet (Routes.LocalOpenOffered).
	LocalOpen bool
	HubSignin string
	HubURL    string
}

// AuthPage renders the page for a state. The markup is fixed and has no user data; the behaviour lives in
// /static/auth_page.js (no inline script, so the dashboard's script-src 'self' policy would hold here too).
func AuthPage(s PageState) string {
	var b bytes.Buffer
	if err := authPageTmpl.Execute(&b, s); err != nil {
		return "<!DOCTYPE html><title>Coral</title><p>Could not render the sign-in page."
	}
	return b.String()
}

var authPageTmpl = template.Must(template.New("auth").Parse(`{{define "localopen"}}{{if .LocalOpen}}
    <form method="post" action="/auth/local" id="local-open-form" class="local-open">
      <div class="btnrow"><button type="submit" disabled data-needs-script class="btn{{if .PasswordSet}} btn-primary{{end}} wide" id="local-open">Open Coral on this computer</button></div>
      <p class="note" id="local-open-note">This browser is on the computer that runs Coral, in the same account, so it can open Coral from here.{{if not .PasswordSet}} Coral then asks you to create a password.{{end}}</p>
    </form>
{{end}}{{end}}{{define "hubwarn"}}
{{if or (eq .HubSignin "disabled_in_hub") (eq .HubSignin "ready")}}
    <div class="warn" id="hub-disabled" role="status"{{if eq .HubSignin "ready"}} hidden{{end}}><span style="font-size:1rem">&#9432;</span><span><b>Sign in with Coral Hub is off for this computer.</b> Turn on Sign in with Coral Hub for this machine in Coral Hub, then come back.{{if .HubURL}} <a class="link" href="{{.HubURL}}" target="_blank" rel="noopener noreferrer">Open Coral Hub</a>{{end}}</span></div>
{{end}}
{{end}}
{{define "hub"}}
{{if eq .HubSignin "ready"}}
    <div class="or">or</div>
    <form method="post" action="/auth/hub/start" id="hub-start-form"><button type="submit" class="btn hub" id="hub-btn"><span class="hubmark"></span>Sign in with Coral Hub</button></form>
    <p class="note" style="text-align:center">Uses your Coral Hub account, as the owner of this computer. Gives full control of it.</p>
{{else if eq .HubSignin "unpaired"}}
    <div class="or">or</div>
    <p class="hubquiet" style="text-align:center"><button type="button" class="link" id="hub-link-open">Link this computer to Coral Hub and sign in</button></p>
{{end}}
{{template "hubwarn" .}}
{{end}}
{{define "hubquiet"}}
{{if eq .HubSignin "ready"}}
    <form method="post" action="/auth/hub/start" id="hub-start-form" class="hubquiet"><button type="submit" class="link" id="hub-btn">Sign in with Coral Hub</button></form>
    <p class="note">Uses your Coral Hub account, as the owner of this computer. Gives full control of it.</p>
{{end}}
{{template "hubwarn" .}}
{{end}}<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="referrer" content="no-referrer">
<title>{{if .PasswordSet}}Sign in to Coral{{else}}Create a password for Coral{{end}}</title>
<link rel="icon" type="image/png" href="/static/favicon.png">
<link rel="stylesheet" href="/static/css/fonts.css">
<link rel="stylesheet" href="/static/css/variables.css">
<link rel="stylesheet" href="/static/css/base.css">
<link rel="stylesheet" href="/static/css/components.css">
<style>
  html { height: 100%; }
  body { min-height: 100%; } /* not a fixed height: a card taller than a short window (150% zoom, 853 x 533) grew past both edges of a centred body and its logo sat at the top edge, out of reach (walk 60, #17300) */
  body { margin: 0; background: var(--bg-primary); color: var(--text-primary); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  .card { width: 100%; max-width: 440px; background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 12px; padding: 32px 30px; box-sizing: border-box; }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 1.25rem; font-weight: 600; margin: 0 0 6px; }
  .brand img { width: 44px; height: 44px; border-radius: 10px; flex: none; display: block; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 6px; }
  .sub { color: var(--text-secondary); font-size: 0.875rem; line-height: 1.5; margin: 0 0 20px; }
  .err { display: flex; gap: 8px; align-items: flex-start; background: rgba(229, 83, 75, .12); border: 1px solid rgba(229, 83, 75, .5); border-radius: 8px; padding: 10px 12px; font-size: 0.8125rem; line-height: 1.45; margin: 0 0 16px; }
  .lock { display: flex; gap: 8px; align-items: flex-start; background: rgba(212, 167, 44, .13); border: 1px solid rgba(212, 167, 44, .55); border-radius: 8px; padding: 12px; font-size: 0.8125rem; line-height: 1.5; margin: 0 0 16px; }
  .lock .count { font-variant-numeric: tabular-nums; font-weight: 700; font-size: 1rem; }
  .ok { color: var(--text-secondary); font-size: 0.8125rem; margin: 12px 0 0; }
  .btnrow { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .btn.wide { flex: 1; padding: 10px 14px; font-size: 0.9375rem; justify-content: center; }
  .link { color: var(--accent); font-size: 0.8125rem; background: none; border: 0; padding: 0; cursor: pointer; text-decoration: none; }
  [data-theme="light"] .link { color: var(--accent-dim); }   /* the light theme's accent is 4.4:1 on the card: the dim accent passes AA */
  .hubquiet { margin: 14px 0 0; }
  .linkcol { flex-direction: column; align-items: flex-start; justify-content: flex-start; gap: 0; } /* the two quiet ways in are one short list under the form, on its left edge (#6042) */
  .linkcol .link { padding-left: 0; text-align: left; }
  @media (pointer: fine) and (min-width: 768px) { .linkcol .link { min-height: 28px; } } /* a mouse needs no 44 px row; touch keeps its own rule */
  .linkrow { margin-top: 16px; font-size: 0.8125rem; color: var(--text-secondary); display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .check { display: flex; align-items: flex-start; gap: 9px; font-size: 0.875rem; margin: 4px 0 18px; }
  .check input { margin-top: 3px; width: 16px; height: 16px; flex: none; padding: 0; appearance: auto; -webkit-appearance: checkbox; background: none; accent-color: var(--accent); }
  .check small { display: block; color: var(--text-secondary); font-size: 0.75rem; margin-top: 2px; }
  .code { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: 8px; padding: 10px 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.875rem; margin: 0 0 16px; }
  ol.steps { margin: 0 0 18px 18px; padding: 0; font-size: 0.875rem; line-height: 1.6; }
  ol.steps li { margin-bottom: 8px; }
  .note { font-size: 0.75rem; color: var(--text-secondary); line-height: 1.5; margin: 14px 0 0; }
  #panel-signin #err { min-height: calc(1.45em + 22px); }
  #panel-signin #err[hidden] { display: flex; visibility: hidden; }
  .panel[hidden], .err[hidden], .lock[hidden], .warn[hidden] { display: none; }
  .or { display: flex; align-items: center; gap: 10px; color: var(--text-secondary); font-size: 0.75rem; margin: 18px 0; }
  .or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--border); }
  .warn { display: flex; gap: 8px; align-items: flex-start; background: rgba(212, 167, 44, .13); border: 1px solid rgba(212, 167, 44, .55); border-radius: 8px; padding: 12px; font-size: 0.8125rem; line-height: 1.5; margin: 0 0 16px; }
  .btn.hub { display: inline-flex; align-items: center; justify-content: center; width: 100%; padding: 10px 14px; font-size: 0.9375rem; }
  .hubmark { width: 18px; height: 18px; margin-right: 8px; border-radius: 5px; background: linear-gradient(135deg, #3b82f6, #8b5cf6); display: inline-block; flex: none; }
  .verify { text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.625rem; letter-spacing: .18em; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: 8px; padding: 14px; margin: 0 0 14px; }
  .spin { display: inline-block; width: 12px; height: 12px; border: 2px solid var(--border-light); border-top-color: var(--accent); border-radius: 50%; animation: sp 1s linear infinite; vertical-align: -2px; margin-right: 6px; }
  @keyframes sp { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
  #live:not(:empty) { margin: 12px 0 0; font-size: 0.9375rem; color: var(--text-secondary); }   /* "Signed in. Opening Coral…": the only thing on the card while Coral opens */
  .otherways { margin: 18px 0 0; font-size: 0.8125rem; color: var(--text-secondary); }
  .otherways > summary { cursor: pointer; font-weight: 500; color: var(--text-secondary); padding: 4px 0; }
  .otherways[open] > summary { margin-bottom: 8px; }
  .otherways .how { margin: 0 0 12px; line-height: 1.5; }
  .otherways .how b { color: var(--text-primary); }
  .otherways .local-open { margin: 0 0 12px; }
  .otherways .btn.wide { flex: none; width: 100%; }
  .pw-strength .pw-meter { height: 4px; margin: 0 0 4px; }
  .pw-strength .pw-hint { min-height: 1.45em; margin: 0 0 12px; font-size: 0.75rem; }   /* one line of advice, not the two-line reserve the dialogs keep: the page had an empty gap under the bar */
  .pw-input.bad { border-color: #e5534b; }
  .setup-input { padding-right: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; }
  @media (max-width: 480px) { .card { padding: 24px 18px; } }
  .btn.wide, .btn.hub { white-space: normal; text-align: center; line-height: 1.3; }   /* a long label wraps inside its button, not to both edges of it */
  .pw-input[aria-invalid="true"] { border-color: #e5534b; }
  @media (max-width: 767px), (pointer: coarse) {   /* every control a touch target (44 px) */
    .btn, .link, .pw-toggle, .pw-input, .btn.wide, .btn.hub { min-height: 2.75rem; }
    .link { display: inline-flex; align-items: center; padding: 0 .25rem; }
    .pw-toggle { min-width: 2.75rem; }
    .check { min-height: 2.75rem; align-items: center; }
  }
</style>
<script src="/static/theme_init.js"></script>
</head>
<body data-password-set="{{.PasswordSet}}" data-local="{{.Local}}" data-strict="{{.Strict}}">
<main class="card">
  <div class="brand"><img src="/static/icon-192.png" alt="" width="44" height="44">Coral</div>
  <div id="live" class="panel" role="status" aria-live="polite"></div>
  <div id="hub-flash" class="err" role="alert" hidden></div>
{{if .PeerUnavailable}}  <p class="note" id="peer-unavailable" role="status"><b>This computer does not let Coral check which account opens a sign-in link.</b> A link works for whoever opens it, once and for ten minutes: open it yourself, and do not leave it where others can read it.</p>
{{end}}{{if .PasswordSet}}
  <section id="panel-signin" class="panel">
    <h1>Sign in</h1>
    <p class="sub">Enter the password you made for Coral on this computer.</p>
{{if .SignedOut}}    <p class="note" id="signed-out-why" role="status"><b>You were signed out.</b> Another browser chose Sign out other browsers. Sign in again to continue.</p>
{{end}}{{template "localopen" .}}    <div id="err" class="err" role="alert" hidden></div>
    <div id="lock" class="lock" role="status" hidden><span>&#9202;</span><span><b>Sign-in is paused.</b> Too many wrong passwords. It opens again in <span class="count" id="count">0:00</span>.</span></div>
    <form id="signin-form" autocomplete="on">
      <input type="text" name="username" value="coral" autocomplete="username" hidden aria-hidden="true" readonly tabindex="-1">
      <label class="pw-field" for="password"><span class="pw-label">Password</span><span class="pw-input-row"><input class="pw-input" id="password" name="password" type="password" autocomplete="current-password" spellcheck="false" autocapitalize="off" autofocus><button type="button" class="pw-toggle" data-toggle="password" aria-pressed="false" aria-label="Show password">Show</button></span></label>
      <label class="check"><input type="checkbox" id="keep"><span>Keep me signed in on this browser<small>For 30 days. Leave it off on a shared computer.</small></span></label>
      <div class="btnrow"><button type="submit" disabled data-needs-script id="submit" class="btn btn-primary wide">Sign in</button></div>
    </form>
{{template "hub" .}}
    <div class="linkrow"><a class="link" id="show-forgot" href="/static/password-reset.html" target="_blank" rel="noopener">Forgot password?</a><button type="button" class="link" id="show-key">Use an API key instead</button></div>
  </section>
{{else}}
  <section id="panel-create" class="panel">
    <h1>Create a password</h1>
    <p class="sub">{{if .Local}}A password keeps other people and other devices out of Coral when it is opened in a web browser.{{else}}Coral has no password yet. Choose one to open it in this browser, with the setup code from the computer that runs Coral.{{end}}</p>
    <div id="err" class="err" role="alert" hidden></div>
    <div id="lock" class="lock" role="status" hidden><span>&#9202;</span><span><b>Setup is paused.</b> Too many wrong attempts. It opens again in <span class="count" id="count">0:00</span>.</span></div>
    <form id="create-form" autocomplete="on">
      <input type="text" name="username" value="coral" autocomplete="username" hidden aria-hidden="true" readonly tabindex="-1">
{{if not .Local}}
      <label class="pw-field" for="setup-code"><span class="pw-label">Setup code</span><span class="pw-input-row"><input class="pw-input setup-input" id="setup-code" name="setup-code" type="text" autocomplete="off" spellcheck="false" autocapitalize="characters" inputmode="text" maxlength="16" autofocus></span></label>
      <p class="note" style="margin:-4px 0 14px">In Coral on that computer, open <b>Settings &rsaquo; Coral Hub and remote access</b> (or the tray menu).</p>
{{end}}
      <label class="pw-field" for="password"><span class="pw-label">Password</span><span class="pw-input-row"><input class="pw-input" id="password" name="new-password" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"{{if .Local}} autofocus{{end}} aria-describedby="strength"><button type="button" class="pw-toggle" data-toggle="password" aria-pressed="false" aria-label="Show password">Show</button></span></label>
      <div class="pw-strength" id="meter" data-level="empty"><div class="pw-meter" role="img" aria-label="Strength"><i></i></div><p class="pw-hint" id="strength" aria-live="polite"></p></div>
      <label class="pw-field" for="confirm"><span class="pw-label">Confirm password</span><span class="pw-input-row"><input class="pw-input" id="confirm" name="confirm-password" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"><button type="button" class="pw-toggle" data-toggle="confirm" aria-pressed="false" aria-label="Show confirm password">Show</button></span></label>
      <label class="check"><input type="checkbox" id="keep"><span>Keep me signed in on this browser<small>For 30 days. Leave it off on a shared computer.</small></span></label>
      <div class="btnrow"><button type="submit" disabled data-needs-script id="submit" class="btn btn-primary wide">Create password and open Coral</button></div>
    </form>
    <p class="note">{{if not .Local}}A password keeps other people and other devices out of Coral when it is opened in a web browser. {{end}}Your password manager can save it.</p>
    <details class="otherways" id="other-ways">
      <summary>Other ways in</summary>
{{if or .Locked (not .Local)}}
{{if .Local}}
      <p class="how"><b>Sign in from this computer.</b> Open the Coral app on this computer. It opens Coral signed in, then asks you to create a password. <a class="link" href="/static/password-reset.html#other-ways" target="_blank" rel="noopener">Other sign-in options in Docs</a>.</p>
{{else}}
      <p class="how"><b>Sign in on the computer.</b> On the computer that runs Coral, open the Coral app. For another device, see <a class="link" href="/static/password-reset.html#other-ways" target="_blank" rel="noopener">sign-in options in Docs</a>.</p>
{{end}}
{{end}}
{{template "localopen" .}}{{template "hubquiet" .}}
      <div class="linkrow linkcol">{{if eq .HubSignin "unpaired"}}<button type="button" class="link" id="hub-link-open">Link this computer to Coral Hub and sign in</button>{{end}}<button type="button" class="link" id="show-key">Use an API key instead</button></div>
    </details>
  </section>
{{end}}
{{if eq .HubSignin "unpaired"}}
  <section id="panel-hublink" class="panel" hidden>
    <h1>Link this computer to Coral Hub</h1>
    <p class="sub">Link it once, then sign in here with your Coral Hub account instead of a password. You will finish in Coral Hub and come back here.</p>
    <div id="hub-link-err" class="err" role="alert" hidden></div>
    <form id="hub-link-form" autocomplete="off">
      <label class="pw-field" for="hub-setup-code" id="hub-setup-field"{{if .Local}} hidden{{end}}><span class="pw-label">Setup code</span><span class="pw-input-row"><input class="pw-input setup-input" id="hub-setup-code" name="setup-code" type="text" autocomplete="off" spellcheck="false" autocapitalize="characters" maxlength="16"></span>
      <span class="note" style="display:block;margin:6px 0 14px">In Coral on that computer, open <b>Settings &rsaquo; Coral Hub and remote access</b> (or the tray menu).</span></label>
      <div class="warn"><span style="font-size:1rem">&#9888;</span><span><b>Coral Hub can then sign you in here with full control of this computer.</b> A Coral Hub account that is signed in can run commands on this computer, like your password can.</span></div>
      <label class="check" style="margin-top:0"><input type="checkbox" id="hub-enable"><span>Let Coral Hub sign me in here<small>Off unless you tick it. You can change it later in Settings, Browser sign-in.</small></span></label>
      <div class="btnrow"><button type="submit" disabled data-needs-script id="hub-link-go" class="btn btn-primary wide">Link this computer to Coral Hub and sign in</button></div>
      <div class="btnrow" style="margin-top:10px"><button type="button" class="btn wide" data-back="main">Not now, use a password</button></div>
    </form>
  </section>
  <section id="panel-hubwait" class="panel" hidden>
    <h1>Finish in Coral Hub</h1>
    <p class="sub">Coral Hub is open in a new tab. Check that it shows this code, then approve linking this computer.</p>
    <div class="verify" id="hub-code" aria-label="Code to check"></div>
    <p class="sub" style="margin-bottom:14px" role="status"><span class="spin"></span>Waiting for you to approve in Coral Hub…</p>
    <div id="hub-wait-err" class="err" role="alert" hidden></div>
    <div class="btnrow"><button type="button" class="btn wide" id="hub-reopen">Open Coral Hub again</button><button type="button" class="btn wide" id="hub-cancel">Cancel</button></div>
    <p class="note">Nothing is linked until you approve. This page signs you in by itself when you do.</p>
  </section>
{{end}}
  <section id="panel-key" class="panel" hidden>
    <h1>Use an API key</h1>
    <p class="sub">Paste the key from Settings in the Coral app, or from the file ~/.coral/api_key on the computer that runs Coral.</p>
    <div id="key-err" class="err" role="alert" hidden></div>
    <form id="key-form" autocomplete="off">
      <label class="pw-field" for="api-key"><span class="pw-label">API key</span><span class="pw-input-row"><input class="pw-input" id="api-key" name="api-key" type="password" autocomplete="off" spellcheck="false" style="padding-right:11px"></span></label>
      <div class="btnrow"><button type="submit" disabled data-needs-script id="key-submit" class="btn btn-primary wide">Connect</button></div>
    </form>
    <div class="linkrow"><button type="button" class="link" data-back="main">Back</button></div>
  </section>
{{if .Strict}}  <p class="note">The Coral app signs in by itself; this page is for a browser.</p>
{{end}}</main>
<script type="module" src="/static/auth_page.js"></script>
</body>
</html>`))

// linkUsedPage is what a used or expired sign-in link gets (#9961, the beta tester on a phone: it was one line of
// monospace on a black page). The markup is fixed and has no user data (the token is never echoed): the sign-in
// page's own card, what happened, the one command that fixes it, and the way to the sign-in page.
const linkPageTemplate = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="referrer" content="no-referrer">
<title>{{TITLE}}</title>
<link rel="icon" type="image/png" href="/static/favicon.png">
<link rel="stylesheet" href="/static/css/fonts.css">
<link rel="stylesheet" href="/static/css/variables.css">
<link rel="stylesheet" href="/static/css/base.css">
<link rel="stylesheet" href="/static/css/components.css">
<style>
  html, body { height: 100%; }
  body { margin: 0; background: var(--bg-primary); color: var(--text-primary); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  .card { width: 100%; max-width: 440px; background: var(--bg-secondary); border: 1px solid var(--border); border-radius: 12px; padding: 32px 30px; box-sizing: border-box; }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 1.25rem; font-weight: 600; margin: 0 0 6px; }
  .brand img { width: 44px; height: 44px; border-radius: 10px; flex: none; display: block; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 6px; }
  .sub { color: var(--text-secondary); font-size: 0.875rem; line-height: 1.5; margin: 0 0 20px; }
  .code { display: block; background: var(--bg-primary); border: 1px solid var(--border-light); border-radius: 8px; padding: 10px 12px; margin: 0 0 20px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9375rem; }
  .btn.wide { display: flex; width: 100%; padding: 10px 14px; font-size: 0.9375rem; justify-content: center; text-decoration: none; box-sizing: border-box; }
  @media (max-width: 480px) { .card { padding: 24px 18px; } }
  @media (max-width: 767px), (pointer: coarse) { .btn.wide { min-height: 2.75rem; align-items: center; } }
</style>
<script src="/static/theme_init.js"></script>
</head>
<body>
<main class="card">
  <div class="brand"><img src="/static/icon-192.png" alt="" width="44" height="44">Coral</div>
  <h1>{{TITLE}}</h1>
  <p class="sub">{{SUB}}</p>
  <code class="code">coral open</code>
  <a class="btn btn-primary wide" href="/auth">Go to the sign-in page</a>
</main>
</body>
</html>
`

// linkRetryMax is how many times a sign-in link is retried when whose connection it is could not be told (#385); linkRetryParam counts them.
const (
	linkRetryMax   = 5
	linkRetryParam = "link_retry"
)

func linkRetryNumber(r *http.Request) int {
	n, err := strconv.Atoi(r.URL.Query().Get(linkRetryParam))
	if err != nil || n < 0 {
		return 0
	}
	return n
}

// writeLinkRetry answers a sign-in link whose opener could not be attributed yet: 503 with Retry-After, and a page that opens the same link again after a second (a browser needs
// nothing from the person). The link is not used up. try is the number of this retry, in the link_retry parameter.
func writeLinkRetry(w http.ResponseWriter, r *http.Request, try int) {
	q := r.URL.Query()
	q.Set(linkRetryParam, strconv.Itoa(try))
	next := (&url.URL{Path: r.URL.Path, RawPath: r.URL.RawPath, RawQuery: q.Encode()}).String()
	next = "/" + strings.TrimLeft(next, "/\\")
	page := strings.Replace(linkUsedPage, "</head>", `<meta http-equiv="refresh" content="1;url=`+html.EscapeString(next)+`"></head>`, 1)
	page = strings.Replace(page, linkUsedTitle, "Signing you in", 1)
	page = strings.Replace(page, `<p class="sub">`+linkUsedSub+`</p>
  <code class="code">coral open</code>`, `<p class="sub">One moment. This page tries again by itself.</p>`, 1)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Retry-After", "1")
	h.Set("Content-Security-Policy", authPageCSP)
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = w.Write([]byte(page))
}

// The two texts of the sign-in link page. Fixed words, no user data. A used or expired link and one that is not a link at all say the same thing, so a visitor learns nothing about which (#9961); a link
// opened by ANOTHER USER of this computer gets its own, because that refusal is decided before the link is looked at (the peer check runs first): it says nothing about the token, only who asked, and it names
// the fix a service user needs (#11463 F5, coral-hub's walk: Coral run as root, a browser tunnel arriving as another user, every fresh link "used").
const (
	linkUsedTitle = "This sign-in link did not work"
	linkUsedSub   = "A sign-in link works once, and for 10 minutes: this one was already used, has run out, or was not copied whole. To get a new one, run this in a terminal on the computer that runs Coral:"

	linkOtherUserTitle = "This sign-in link was opened by a different user"
	linkOtherUserSub   = "A sign-in link only works from the user account that runs Coral, and this one was opened from another account on this computer, or by a connection Coral could not tell the user of (for example a browser tunnelled in as a different user). Run this as the user that runs Coral, then open the link it prints from that same account:"
)

var (
	linkUsedPage      = linkPage(linkUsedTitle, linkUsedSub)
	linkOtherUserPage = linkPage(linkOtherUserTitle, linkOtherUserSub)
)

func linkPage(title, sub string) string {
	return strings.NewReplacer("{{TITLE}}", html.EscapeString(title), "{{SUB}}", html.EscapeString(sub)).Replace(linkPageTemplate)
}

// writeLinkUsed answers a sign-in link that was used, expired or never made: the same page for all of them, so it says nothing about which (#9961).
func writeLinkUsed(w http.ResponseWriter) { writeLinkPage(w, linkUsedPage) }

// writeLinkOtherUser answers a sign-in link opened by another user of this computer (see above).
func writeLinkOtherUser(w http.ResponseWriter) { writeLinkPage(w, linkOtherUserPage) }

// linkSignedInPage is the answer to a sign-in link that worked: the session cookie is set with it, and the page goes on to target at once by itself (task #24664: a
// same-origin navigation, so the browser sends the Strict cookie even when the link was opened from another program's page). target is a same-origin path with no token.
func linkSignedInPage(target string) string {
	esc := html.EscapeString(target)
	page := strings.Replace(linkPage("Opening Coral", "One moment. You are signed in and Coral opens by itself."), "</head>", `<meta http-equiv="refresh" content="0;url=`+esc+`"></head>`, 1)
	return strings.Replace(page, `<code class="code">coral open</code>
  <a class="btn btn-primary wide" href="/auth">Go to the sign-in page</a>`, `<a class="btn btn-primary wide" href="`+esc+`">Open Coral</a>`, 1)
}

// writeLinkSignedIn answers a sign-in link that worked (200), with the headers of the sign-in pages: never cached, never framed, no referrer.
func writeLinkSignedIn(w http.ResponseWriter, target string) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", authPageCSP)
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(linkSignedInPage(target)))
}

func writeLinkPage(w http.ResponseWriter, page string) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", authPageCSP)
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(http.StatusForbidden)
	_, _ = w.Write([]byte(page))
}
