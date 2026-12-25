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
  var passwords = [], newPassword = false;
  var shown = inputs.filter(function (el) { return TEXT[el.type] && visible(el); });
  for (var i = 0; i < shown.length; i++) {
    var el = shown[i], h = hints(el), ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.indexOf('one-time-code') >= 0 || (/otp|totp|one[-_ ]?time|2fa|mfa|two[-_ ]?factor|verification[-_ ]?code|security[-_ ]?code|auth[a-z]*[-_ ]?code/.test(h) && !/cvv|cvc|card/.test(h))) {
      fields.otp = fields.otp || el;
    } else if (el.type === 'password') {
      if (ac.indexOf('new-password') >= 0) newPassword = true;
      passwords.push(el);
    }
  }
  if (passwords.length > 1) newPassword = true;
  if (passwords.length === 1 && !newPassword) fields.password = passwords[0];
  if (!newPassword) {
    var named = shown.filter(function (el) {
      if (el === fields.otp || (el.type !== 'text' && el.type !== 'email' && el.type !== 'tel')) return false;
      var h = hints(el), ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      if (/search|newsletter|subscribe/.test(h)) return false;
      return ac.indexOf('username') >= 0 || ac === 'email' || el.type === 'email' || /user|e-?mail|log[-_ ]?in|identifier|identifiant|account|courriel/.test(h);
    });
    var form = fields.password && fields.password.form;
    var inForm = function (el) { return !form || el.form === form; };
    fields.username = named.filter(inForm)[0] || null;
    if (!fields.username && fields.password) {
      // the text field just above the password, in its form
      var before = shown.slice(0, shown.indexOf(fields.password)).filter(function (el) { return el !== fields.otp && el.type !== 'password' && inForm(el); });
      fields.username = before[before.length - 1] || null;
    }
  }
  var WORDS = /sign ?in|log ?in|next|continue|verify|submit|connexion|connecter|suivant|continuer|valider|v[ée]rifier/i;
  var STEP = /sign ?in|log ?in|next|continue|connexion|connecter|suivant|continuer/i;
  var OTHER = /delete|remove|deactivate|close (my |your |the )?account|sign ?up|register|create (an |my |your )?account|subscribe|supprimer|d[ée]sactiver|inscri|cr[ée]er/i;
  function label(b) { return (b.textContent || '') + ' ' + (b.value || '') + ' ' + (b.getAttribute('aria-label') || ''); }
  function loose() {
    return Array.prototype.filter.call(document.querySelectorAll('button, input[type=button], input[type=submit], [role=button]'), function (b) {
      return b.getClientRects().length > 0;
    });
  }
  // the button a submit from el presses; any also counts one still disabled (enabled once the field is typed in)
  function buttonFor(el, any) {
    var all = !el.form ? loose().filter(function (b) { return WORDS.test(label(b)); }) : Array.prototype.filter.call(el.form.elements, function (b) {
      return (b.tagName === 'BUTTON' && b.type === 'submit') || (b.tagName === 'INPUT' && (b.type === 'submit' || b.type === 'image'));
    });
    var on = all.filter(function (b) { return any || !b.disabled; });
    return on.filter(function (b) { return WORDS.test(label(b)); })[0] || on[0] || null;
  }
  var anchor = fields.password || fields.username || fields.otp, other = false;
  if (anchor) {
    var primary = buttonFor(anchor, true);
    var said = primary ? label(primary) : anchor.form ? '' : loose().map(label).join(' ');
    other = OTHER.test(said) && !STEP.test(said);
    var u = fields.username;
    // a lone e-mail field is a sign-in step only if it or its button says so (not "invite a colleague")
    if (u && !fields.password && !fields.otp && (u.getAttribute('autocomplete') || '').toLowerCase().indexOf('username') < 0 && !/user|log[-_ ]?in|sign[-_ ]?in|identifier|identifiant/.test(hints(u)) && !STEP.test(said)) fields.username = null;
    if (other) fields.username = fields.password = fields.otp = null;
  }
  var kinds = ['username', 'password', 'otp'].filter(function (k) { return !!fields[k]; });
  if (cmd.op === 'probe') return { href: location.href, origin: origin, kinds: kinds, notSignIn: newPassword || other };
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
