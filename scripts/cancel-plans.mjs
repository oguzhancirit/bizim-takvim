// Elle çalıştırılır (GitHub Actions → "Planları iptal et"): verilen tarihlerdeki planları iptal eder.
// Uygulamadaki "Date'i iptal et" ile aynı: status 'cancelled' olur, takvimden kalkar; veri silinmez (yedekte de durur).
// Ortamdan: PLAN_DATES = "2026-12-10,2026-12-13". "--apply" yoksa sadece rapor.
// Public repoda iş kayıtları herkese açık: plan başlığı/yeri/etkinlik metni loglara yazılmaz.
import { FieldValue } from 'firebase-admin/firestore';
import { connect } from './fs-io.mjs';

const apply = process.argv.includes('--apply');
const dates = String(process.env.PLAN_DATES ?? '').split(/[,\s]+/).filter(Boolean);
if (!dates.length || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
  console.log('Tarihleri YYYY-MM-DD biçiminde, virgülle ayırarak ver. Hiçbir şey yapılmadı.');
  process.exit(1);
}
const db = connect();
const snap = await db.collection('plans').get();
const active = snap.docs.filter((d) => d.data().status !== 'cancelled');

console.log('Takvimdeki aktif planlar (tarih · durum · etkinlik sayısı):');
active
  .map((d) => d.data())
  .sort((a, b) => a.date.localeCompare(b.date))
  .forEach((p) => console.log(`   ${p.date} · ${p.status} · ${(p.activities ?? []).length} etkinlik`));

const targets = active.filter((d) => dates.includes(d.data().date));
console.log(`İptal edilecek: ${targets.length} plan (${dates.join(', ')})`);
if (!targets.length) process.exit(1);
if (!apply) {
  console.log('Sadece rapor. Uygulamak için "uygula" kutusunu işaretleyip tekrar çalıştır.');
  process.exit(0);
}
const batch = db.batch();
for (const d of targets) {
  batch.update(d.ref, {
    status: 'cancelled',
    statusBeforeCancel: d.data().status,
    cancelledBy: 'admin',
    cancelledAt: FieldValue.serverTimestamp(),
    updatedBy: 'admin',
    updatedAt: FieldValue.serverTimestamp(),
  });
}
await batch.commit();
console.log(`${targets.length} plan iptal edildi, takvimden kalktı.`);
process.exit(0);
