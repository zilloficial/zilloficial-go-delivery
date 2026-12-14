# Versão nativa (Capacitor)

Em navegadores, a localização em segundo plano não é garantida: com a tela bloqueada ou o app em segundo plano, o GPS pode pausar. O PWA mantém a tela ligada (Wake Lock) enquanto o motoboy está online e avisa quando a localização fica desatualizada, mas para rastreio contínuo use o app nativo.

O código já está preparado:
- todo o envio de GPS passa por `src/hooks/useCourierTracking.ts` → RPC `courier_update_location`;
- nenhuma lógica depende do navegador além dessa camada.

Passos:
```bash
npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios
npx cap init "GO Delivery" br.com.godelivery.app --web-dir dist
npm i @capacitor-community/background-geolocation @capacitor/push-notifications
npm run build && npx cap add android && npx cap sync
```
No hook `useCourierTracking`, quando `Capacitor.isNativePlatform()`, troque `navigator.geolocation.watchPosition` por `BackgroundGeolocation.addWatcher({ backgroundMessage: 'Compartilhando localização durante entregas', requestPermissions: true, stale: false, distanceFilter: 15 }, cb)`. Mantenha a mesma chamada `courier_update_location`.
Para push nativo, registre o token FCM/APNs numa tabela própria (ou estenda `push_subscriptions`) e envie pela Edge Function.
