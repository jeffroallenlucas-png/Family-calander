
/* Family Calendar background notifications */

importScripts('https://www.gstatic.com/firebasejs/12.6.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.6.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDrDxq3AdsMhAc-OEG-0UnNPnBAMrrGofg',
  authDomain: 'family-calendar-7fd0e.firebaseapp.com',
  projectId: 'family-calendar-7fd0e',
  storageBucket: 'family-calendar-7fd0e.firebasestorage.app',
  messagingSenderId: '628784102627',
  appId: '1:628784102627:web:62699d6e6ea1ba606b19d6'
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(payload => {
  // Data-only messages: show one notification.
  if (payload.notification) return;

  const data = payload.data || {};

  self.registration.showNotification(
    data.title || 'Family Calendar',
    {
      body: data.body || 'Your family calendar has an update.',
      icon: './icon-192.png',
      tag: data.tag || 'family-calendar-daily',
      data: { url: self.registration.scope }
    }
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();

  event.waitUntil(
    clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    }).then(async windows => {
      const existing = windows.find(
        w => w.url.startsWith(self.registration.scope)
      );

      if (existing) return existing.focus();

      return clients.openWindow(self.registration.scope);
    })
  );
});
