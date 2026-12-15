// Página offline (public/offline.html): arquivo externo para a CSP
// script-src 'self' não precisar de 'unsafe-inline'.
window.addEventListener('online', () => location.reload());
document.getElementById('retry')?.addEventListener('click', () => location.reload());
