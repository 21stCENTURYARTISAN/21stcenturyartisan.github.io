// Keeps the download reachable when FormSubmit is down (2026-12-07: FormSubmit
// answered every request with Cloudflare 521, so applicants never reached
// thanks.html and never got the installer).
//
// Flow, per form submit (runs after the page's own validation listener):
//  1. POST the form to FormSubmit's AJAX endpoint, 8 s timeout.
//  2. FormSubmit accepts           -> go to the form's _next page (as before).
//     FormSubmit answers but says no -> plain native submit, i.e. exactly the
//                                     old behaviour (its CAPTCHA/activation).
//     No answer (down / 521 / timeout / network) -> send the answers to the
//                                     owner through EmailJS (if an owner
//                                     template is configured), then go to
//                                     _next anyway. The download never waits
//                                     on a third-party form service.
//
// A Cloudflare 521 page carries no CORS header, so fetch() rejects: that is
// how "down" is told apart from "up but refused".
(function () {
  var TIMEOUT_MS = 8000;
  var EMAIL_TIMEOUT_MS = 6000;

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); },
                   function (e) { clearTimeout(t); reject(e); });
    });
  }

  function fieldsOf(form) {
    var out = [];
    new FormData(form).forEach(function (value, name) {
      if (name.charAt(0) === '_' || typeof value !== 'string') return;
      out.push([name, value]);
    });
    return out;
  }

  function sendOwnerFallback(form) {
    var cfg = window.GUR_EMAILJS || {};
    if (!cfg.ownerTemplateId || !cfg.serviceId || !cfg.publicKey)
      return Promise.resolve(false);
    var fields = fieldsOf(form);
    var get = function (n) {
      for (var i = 0; i < fields.length; i++) if (fields[i][0] === n) return fields[i][1];
      return '';
    };
    var subject = (form.elements['_subject'] && form.elements['_subject'].value) || 'GUR form';
    var answers = fields.map(function (f) { return f[0] + ': ' + f[1]; }).join('\n');
    return withTimeout(fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: cfg.serviceId,
        template_id: cfg.ownerTemplateId,
        user_id: cfg.publicKey,
        template_params: {
          subject: subject + ' (FormSubmit was down)',
          name: get('Name') || get('Full name'),
          reply_to: get('email'),
          answers: answers
        }
      })
    }), EMAIL_TIMEOUT_MS).then(function (r) { return r.ok; }, function () { return false; });
  }

  window.gurAttachFormFallback = function (form) {
    if (!form || !window.fetch || !window.FormData) return;
    form.addEventListener('submit', function (e) {
      if (e.defaultPrevented) return;          // the page's validation said no
      if (form.elements['_honey'] && form.elements['_honey'].value) return;  // bot: let FormSubmit drop it
      e.preventDefault();

      var button = form.querySelector('button[type="submit"]');
      var label = button ? button.textContent : '';
      if (button) { button.disabled = true; button.textContent = 'Sending...'; }

      var next = (form.elements['_next'] && form.elements['_next'].value) || 'thanks.html';
      var ajaxUrl = form.action.replace('formsubmit.co/', 'formsubmit.co/ajax/');
      var done = false;
      var go = function () { if (!done) { done = true; window.location.href = next; } };

      withTimeout(fetch(ajaxUrl, {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: new FormData(form)
      }), TIMEOUT_MS).then(function (res) {
        if (res.status >= 500) throw new Error('server ' + res.status);
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (res.ok && String(json.success) === 'true') { go(); return; }
          // Up, but refused (activation, captcha, rate limit): old behaviour.
          if (button) { button.disabled = false; button.textContent = label; }
          HTMLFormElement.prototype.submit.call(form);
        });
      }).catch(function () {
        // FormSubmit unreachable: keep the answers if we can, never block the download.
        sendOwnerFallback(form).then(go, go);
      });
    });
  };
}());
