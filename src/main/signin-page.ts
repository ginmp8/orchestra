// #1163 — what the connexion assistée runs IN the page (an isolated world of the top document): find the sign-in fields, fill them, submit.
// Source text on purpose: a bundled function's `toString()` is not guaranteed to be self-contained.

export type FieldKind = 'username' | 'password' | 'otp';

export interface PageProbe {
  href: string;
  /** `protocol//host` of the document, compared again by the fill. */
  origin: string;
  kinds: FieldKind[];
  /** A form that is not a sign-in (sign-up, password change, account action): never filled. */
  notSignIn: boolean;
}

export interface PageFill {
  /** The document is not on the checked origin any more: nothing was written. */
  moved?: boolean;
  filled: FieldKind[];
}

export const PAGE_AGENT = String.raw`function (cmd) {
  var origin = location.protocol + '//' + location.host;
  var inputs = [];
  (function walk(root) {
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      if (all[i].tagName === 'INPUT') inputs.push(all[i]);
      if (all[i].shadowRoot) walk(all[i].shadowRoot);
    }
  })(document);
  if (cmd.op === 'clear') {
    var write0 = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (var c = 0; c < inputs.length; c++) if (cmd.values.indexOf(inputs[c].value) >= 0) write0.call(inputs[c], '');
    return true;
  }
  function visible(el) {
    if (el.disabled || el.readOnly || el.type === 'hidden') return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }
  function hints(el) {
    var label = '';
    if (el.labels) for (var i = 0; i < el.labels.length; i++) label += ' ' + el.labels[i].textContent;
    return [el.name, el.id, el.getAttribute('autocomplete'), el.placeholder, el.getAttribute('aria-label'), label].join(' ').toLowerCase();
  }
  var TEXT = { text: 1, email: 1, tel: 1, number: 1, password: 1 };
  var fields = { username: null, password: null, otp: null };
  var passwords = [];
  var shown = inputs.filter(function (el) { return TEXT[el.type] && visible(el); });
  for (var i = 0; i < shown.length; i++) {
    var el = shown[i], h = hints(el), ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.indexOf('one-time-code') >= 0 || (/otp|totp|one[-_ ]?time|2fa|mfa|two[-_ ]?factor|verification[-_ ]?code|security[-_ ]?code|auth[a-z]*[-_ ]?code/.test(h) && !/cvv|cvc|card/.test(h))) {
      fields.otp = fields.otp || el;
    } else if (el.type === 'password') {
      passwords.push(el);
    }
  }
  // sign-up / change-password is judged form by form (no form = one group): the sign-in form beside it stays fillable
  var newForms = passwords.filter(function (el) {
    return (el.getAttribute('autocomplete') || '').toLowerCase().indexOf('new-password') >= 0 || passwords.filter(function (p) { return p.form === el.form; }).length > 1;
  }).map(function (el) { return el.form; });
  function isNew(el) { return newForms.indexOf(el.form) >= 0; }
  var WORDS = /sign ?in|log ?in|next|continue|verify|submit|connexion|connecter|suivant|continuer|valider|v[ée]rifier/i;
  var STEP = /sign ?in|log ?in|next|continue|connexion|connecter|suivant|continuer/i;
  var OTHER = /delete|remove|deactivate|close (my |your |the )?account|sign ?up|register|create (an |my |your )?account|subscribe|\bjoin\b|turn (on|off)|disable|enable|change|update|save|transfer|withdraw|\bpay\b|supprimer|d[ée]sactiver|inscri|cr[ée]er|modifier|enregistrer|mettre [àa] jour|transf[ée]rer|\bpayer\b/i;
  var SIGNIN = /sign ?in|log ?in|connexion|se connecter|me connecter|identifi/i;
  // another way in (a third party, a passkey), never « with email » or « with password »
  var SOCIAL = /(with|avec|via) (google|apple|facebook|meta|microsoft|github|gitlab|bitbucket|twitter|x\b|linkedin|amazon|slack|discord|yahoo|okta|sso\b|saml|a passkey|passkey|a security key|une cl[ée])/i;
  function label(b) { return (b.textContent || '') + ' ' + (b.value || '') + ' ' + (b.getAttribute('aria-label') || ''); }
  function loose() {
    return Array.prototype.filter.call(document.querySelectorAll('button, input[type=button], input[type=submit], [role=button]'), function (b) {
      return b.getClientRects().length > 0;
    });
  }
  // with no form, a field's button is the first matching one that FOLLOWS it (never a header's)
  function follow(el, match, any) {
    return loose().filter(function (b) { return (any || !b.disabled) && (el.compareDocumentPosition(b) & 4) && !SOCIAL.test(label(b)) && match.test(label(b)); })[0] || null;
  }
  // the button a submit from el presses; any also counts one still disabled (enabled once the field is typed in)
  function buttonFor(el, any) {
    if (!el.form) return follow(el, WORDS, any);
    var on = Array.prototype.filter.call(el.form.elements, function (b) {
      return ((b.tagName === 'BUTTON' && b.type === 'submit') || (b.tagName === 'INPUT' && (b.type === 'submit' || b.type === 'image'))) && (any || !b.disabled) && !SOCIAL.test(label(b));
    });
    return on.filter(function (b) { return WORDS.test(label(b)); })[0] || on[0] || null;
  }
  function said(el) {
    var b = el.form ? buttonFor(el, true) : follow(el, new RegExp(WORDS.source + '|' + OTHER.source, 'i'), true);
    return b ? label(b) : el.form ? '' : loose().map(label).join(' ');
  }
  function isOther(el) { var t = said(el); return OTHER.test(t) && !STEP.test(t); }
  function saysSignIn(el) { var b = buttonFor(el, true); return !!b && SIGNIN.test(label(b)); }
  var candidates = passwords.filter(function (el) { return !isNew(el) && !isOther(el); });
  // beside a sign-up / change-password form, or among several, only a form whose own button says sign-in
  fields.password = candidates.filter(saysSignIn)[0] || (!newForms.length && candidates.length === 1 ? candidates[0] : null);
  var other = !fields.password && passwords.length > 0;
  if (fields.otp && isOther(fields.otp)) { fields.otp = null; other = true; }
  // a username goes with its password's form; a form whose password was refused gets nothing
  var inForm = function (el) { return fields.password ? el.form === fields.password.form : !passwords.some(function (p) { return p.form === el.form; }); };
  var named = shown.filter(function (el) {
    if (el === fields.otp || isNew(el) || (el.type !== 'text' && el.type !== 'email' && el.type !== 'tel') || !inForm(el)) return false;
    var h = hints(el), ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/search|newsletter|subscribe/.test(h)) return false;
    if (!(ac.indexOf('username') >= 0 || ac === 'email' || el.type === 'email' || /user|e-?mail|log[-_ ]?in|identifier|identifiant|account|courriel/.test(h))) return false;
    if (fields.password) return true;
    if (isOther(el)) return false;
    // a lone e-mail field is a sign-in step only if it or its button says so (not "invite a colleague")
    return !!fields.otp || ac.indexOf('username') >= 0 || /user|log[-_ ]?in|sign[-_ ]?in|identifier|identifiant/.test(h) || STEP.test(said(el));
  });
  fields.username = named.filter(saysSignIn)[0] || named[0] || null;
  if (!fields.username && fields.password) {
    // the text field just above the password, in its form
    var before = shown.slice(0, shown.indexOf(fields.password)).filter(function (el) { return el !== fields.otp && el.type !== 'password' && !isNew(el) && inForm(el); });
    fields.username = before[before.length - 1] || null;
  }
  var kinds = ['username', 'password', 'otp'].filter(function (k) { return !!fields[k]; });
  if (cmd.op === 'probe') return { href: location.href, origin: origin, kinds: kinds, notSignIn: newForms.length > 0 || other };
  if (origin !== cmd.origin) return { moved: true, filled: [] };
  var write = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  var filled = [], last = null;
  kinds.forEach(function (k) {
    var value = cmd.values[k], el = fields[k];
    if (!value) return;
    el.focus();
    write.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    filled.push(k);
    last = el;
  });
  if (!last) return { filled: filled };
  var button = buttonFor(last, false);
  if (button) button.click();
  else if (last.form) last.form.requestSubmit();
  else last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  return { filled: filled };
}`;
