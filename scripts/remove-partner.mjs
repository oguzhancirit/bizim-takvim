// Elle çalıştırılır (GitHub Actions → "Partneri kaldır"). Tek seferlik.
// Kullanım: node scripts/remove-partner.mjs <isim>            → sadece rapor (hiçbir şey değiştirmez)
//           node scripts/remove-partner.mjs <isim> --apply    → uygular
//
// Uygularken sırasıyla:
//  1. Kişinin kayıtlı cihazlarına son bildirim(ler)i gönderir (varsayılan: "Bu uygulamaya erişim hakkınızı kaybettiniz.")
//  2. Verilerde (plan başlığı/yeri/etkinlikleri, bildirim gönderen adı, profil adı) bu ismi "X" yapar
//  3. Profil kaydından e-postasını, fotoğrafını ve bildirim jetonlarını kaldırır; bildirimlerdeki e-postasını siler
//  4. Google giriş kaydını kapatır (oturumlarını sonlandırır ve hesabı Firebase Authentication'dan siler)
//  5. `allowed` listesinden e-postasını kaldırır → artık giriş yapamaz
// Planlar, etkinlikler, dolu günler silinmez; uygulama "X" olarak göstermeye devam eder.
// Public repoda iş kayıtları herkese açık olduğu için loglarda isim/e-posta/uid yazılmaz.
import { getAuth } from 'firebase-admin/auth';
import { getMessaging } from 'firebase-admin/messaging';
import { connect } from './fs-io.mjs';

const args = process.argv.slice(2);
const name = String(process.env.PARTNER_NAME ?? args.find((a) => !a.startsWith('--')) ?? '').trim();
if (name.length < 2) {
  console.log('İsim ver: node scripts/remove-partner.mjs <isim> [--apply]');
  process.exit(1);
}
const apply = args.includes('--apply');
const NEW_NAME = 'X';
// Son mesajlar: PARTNER_MESSAGES ortam değişkeninde "|" ile ayrılmış, sırayla gönderilir
const MESSAGES = String(process.env.PARTNER_MESSAGES ?? '')
  .split('|')
  .map((m) => m.replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 180))
  .filter(Boolean);
if (!MESSAGES.length) MESSAGES.push('Bu uygulamaya erişim hakkınızı kaybettiniz.');

const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Kelime başında eşleşir; ekler korunur ("Buse'yle" → "X'yle")
const re = () => new RegExp(`(?<!\\p{L})${esc}`, 'giu');
const has = (s) => typeof s === 'string' && re().test(s);
const SKIP_KEYS = new Set(['email', 'toEmail', 'photoURL', 'tokens', 'by', 'createdBy', 'sentBy', 'updatedBy', 'removedBy', 'cancelledBy']);
/** Belgedeki metin alanlarında ismi değiştirir; değişen üst düzey alanları döndürür. */
function rename(data) {
  let n = 0;
  const walk = (v, key) => {
    if (SKIP_KEYS.has(key)) return v;
    if (typeof v === 'string') {
      return v.replace(re(), () => (n++, NEW_NAME));
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  const changed = {};
  for (const [k, v] of Object.entries(data)) {
    const before = n;
    const out = walk(v, k);
    if (n > before) changed[k] = out;
  }
  return { changed, count: n };
}

const db = connect();
const allowed = await db.collection('allowed').get();
const matches = allowed.docs.filter((d) => has(d.data().name) || has(d.data().nick));
if (matches.length !== 1) {
  console.log(`İzin listesinde bu isimle ${matches.length} kişi bulundu (tam 1 olmalı). Hiçbir şey yapılmadı.`);
  process.exit(1);
}
const target = matches[0];
const email = target.id;
const usersSnap = await db.collection('users').where('email', '==', email).get();
const userDoc = usersSnap.docs[0] ?? null;
const tokens = userDoc?.data().tokens ?? [];

const report = [];
const writes = []; // [ref, update]
console.log(`Hedef bulundu: izin listesinde 1 kayıt, profil kaydı ${userDoc ? 'var' : 'yok'}, ${tokens.length} cihaz.`);

// Profil kaydı: isim X, e-posta/fotoğraf/jetonlar kaldırılır
if (userDoc) {
  writes.push([userDoc.ref, { name: NEW_NAME, email: '', photoURL: '', tokens: [] }]);
  report.push('users: profil adı → X, e-posta/fotoğraf/cihazlar kaldırılacak');
}

// Diğer belgelerde isim → X
for (const col of ['allowed', 'users', 'plans', 'notifications']) {
  const snap = col === 'allowed' ? allowed : await db.collection(col).get();
  let docs = 0;
  let hits = 0;
  for (const d of snap.docs) {
    if (col === 'allowed' && d.id === email) continue; // zaten silinecek
    if (col === 'users' && userDoc && d.id === userDoc.id) continue; // yukarıda
    const { changed, count } = rename(d.data());
    const upd = { ...changed };
    if (col === 'notifications' && d.data().toEmail === email) upd.toEmail = '';
    if (Object.keys(upd).length) {
      writes.push([d.ref, upd]);
      docs++;
      hits += count;
    }
  }
  if (docs) report.push(`${col}: ${docs} belgede ${hits} isim geçişi → X${col === 'notifications' ? ' (ve alıcı e-postaları silinecek)' : ''}`);
}
report.push('allowed: e-postası izin listesinden kaldırılacak');
report.push('auth: Google giriş kaydı silinecek (oturumları sonlanacak)');
MESSAGES.forEach((m, i) => report.push(`push ${i + 1}/${MESSAGES.length}: ${tokens.length} cihaza gönderilecek: "${m}"`));
report.forEach((r) => console.log(' - ' + r));

if (!apply) {
  console.log('Sadece rapor. Uygulamak için "uygula" kutusunu işaretleyip tekrar çalıştır.');
  process.exit(0);
}

// 1. Son mesajlar (önce gönderilir; jetonlar sonra silinecek). Her biri ayrı bildirim olarak kalsın diye farklı etiketle.
if (tokens.length) {
  for (const [i, body] of MESSAGES.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 4000));
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      data: { title: 'Date Takvimi', body, url: '/', tag: `son-${i}` },
      webpush: { headers: { Urgency: 'high', TTL: '604800' } },
    });
    console.log(`Mesaj ${i + 1}: ${res.successCount} cihaza gönderildi, ${res.failureCount} hata`);
  }
} else {
  console.log('Son mesaj: kayıtlı cihazı yok, bildirim gönderilemedi.');
}

// 2-3. İsim → X, e-posta kaldırma
for (let i = 0; i < writes.length; i += 400) {
  const batch = db.batch();
  writes.slice(i, i + 400).forEach(([ref, upd]) => batch.update(ref, upd));
  await batch.commit();
}
console.log(`${writes.length} belge güncellendi.`);

// 4. Giriş kaydı
try {
  const u = await getAuth().getUserByEmail(email);
  await getAuth().revokeRefreshTokens(u.uid);
  await getAuth().deleteUser(u.uid);
  console.log('Giriş kaydı silindi.');
} catch (e) {
  console.log(`Giriş kaydı silinemedi (${e.code ?? 'hata'}); izin listesinden çıkarıldığı için yine de giremez.`);
}

// 5. İzin listesi (en son: hata olursa tekrar çalıştırılabilsin diye)
await target.ref.delete();
console.log('İzin listesinden kaldırıldı. Bitti.');
process.exit(0);
