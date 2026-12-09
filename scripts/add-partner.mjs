// Elle çalıştırılır (GitHub Actions → "Partner ekle"): izin listesine yeni partneri ekler.
// Ortamdan: PARTNER_EMAIL, PARTNER_NAME, PARTNER_NICK (isteğe bağlı). Hiçbir şey silmez.
// Public repoda iş kayıtları herkese açık: e-posta loglara yazılmaz.
import { connect } from './fs-io.mjs';

const email = String(process.env.PARTNER_EMAIL ?? '').trim().toLowerCase();
const name = String(process.env.PARTNER_NAME ?? '').trim().slice(0, 80);
const nick = String(process.env.PARTNER_NICK ?? '').trim().slice(0, 40);
if (!/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/.test(email) || !name) {
  console.log('Geçerli bir e-posta ve isim gerekli. Hiçbir şey yapılmadı.');
  process.exit(1);
}
const db = connect();
const allowed = await db.collection('allowed').get();
const others = allowed.docs.filter((d) => d.id !== email);
if (others.length > 1) {
  console.log(`İzin listesinde zaten ${allowed.size} kişi var; takvim iki kişilik. Önce eski partneri kaldır.`);
  process.exit(1);
}
const existed = allowed.docs.some((d) => d.id === email);
await db.collection('allowed').doc(email).set({ name, ...(nick ? { nick } : {}) }, { merge: true });
console.log(`${existed ? 'Güncellendi' : 'Eklendi'}: "${name}". İzin listesinde artık ${others.length + 1} kişi var.`);
process.exit(0);
