// Gera o par de chaves VAPID do Web Push e imprime as variáveis prontas
// para colar nas Environment Variables do app godelivery-api na Shard.
//
// Uso (na pasta server/):  npm run vapid
//
// ATENÇÃO: a chave PRIVADA não vai para o repositório, chat ou print.
// Cole direto na Shard e feche o terminal. Trocar o par depois invalida
// as inscrições existentes (o app reinscreve quem já aceitou, em silêncio).
import webpush from 'web-push';

const keys = webpush.generateVAPIDKeys();
console.log('Cole estas 3 variáveis no app godelivery-api (Shard > Configurações > Variáveis de Ambiente):\n');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:contato@levaedelivery.com.br');
console.log('\nDepois reinicie o app da API. O front lê a chave pública de GET /capabilities.');
