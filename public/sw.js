// Avisos da secretária no celular (Web Push). Mostra a notificação e, ao tocar, abre o painel.
// Versão nova vale na hora (sem esperar o app ser fechado de tudo).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let d = { titulo: "Secretária", corpo: "", url: "/agenda" };
  try { d = { ...d, ...event.data.json() }; } catch {}
  event.waitUntil(self.registration.showNotification(d.titulo, { body: d.corpo, icon: "/icons/app-192.png", badge: "/icons/app-192.png", data: { url: d.url }, tag: "secretaria-" + Date.now() }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  // Link de fora (wa.me = conversa no WhatsApp): abre direto, sem mexer no painel aberto.
  if (new URL(url, self.location.origin).origin !== self.location.origin) {
    event.waitUntil(self.clients.openWindow(url));
    return;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((abertas) => {
      for (const c of abertas) if ("focus" in c) { c.navigate(url); return c.focus(); }
      return self.clients.openWindow(url);
    })
  );
});
