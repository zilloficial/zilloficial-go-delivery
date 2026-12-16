/* Watchdog de boot do GO Delivery.
 * Arquivo externo de propósito: a CSP do app é script-src 'self', então
 * script inline no index.html era BLOQUEADO e este watchdog nunca rodava
 * — atualizar e cair num chunk quebrado deixava a tela parada/branca.
 * Se em 10 s o React não montou (splash ainda na tela), recarrega uma
 * vez buscando a versão nova, com trava anti-loop. */
setTimeout(function () {
  if (!document.getElementById('go-boot')) return; // app montou
  var KEY = 'go:boot-reload-at';
  var last = 0;
  try { last = Number(sessionStorage.getItem(KEY)) || 0; } catch (e) { /* sem storage */ }
  if (Date.now() - last > 60000) {
    try { sessionStorage.setItem(KEY, String(Date.now())); } catch (e) { /* sem storage */ }
    var url = new URL(window.location.href);
    url.searchParams.set('go-reload', String(Date.now()));
    window.location.replace(url.toString());
  } else {
    var msg = document.getElementById('go-boot-msg');
    if (msg) msg.innerHTML = 'A conexão está lenta. <a href="" onclick="location.reload();return false" style="color:#FF5A00;font-weight:700">Tocar para tentar de novo</a>';
  }
}, 10000);
